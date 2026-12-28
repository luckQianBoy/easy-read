import { type AudioPlayer, createAudioPlayer } from 'expo-audio';
import { Directory, File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';

import { ensureTtsAudioMode } from '@/engine/azureTts';
import { escapeSsmlXml, formatProsodyRate } from '@/engine/azureTtsConfig';
import {
  adjustEdgeClockSkewFromServerDate,
  buildEdgeTtsWsUrl,
  EDGE_CHROMIUM_MAJOR_VERSION,
  EDGE_TRUSTED_CLIENT_TOKEN,
  generateRandomHex,
} from '@/engine/edgeTtsDrm';
import { getDesktopApi } from '@/utils/desktopBridge';

export interface EdgeSynthRequest {
  text: string;
  voice: string;
  rate: number;
}

const EDGE_CACHE_DIR = 'easyread_edge_tts';
const MAX_CACHED_CLIPS = 120;
const EDGE_CONNECT_TIMEOUT_MS = 4_500;
const EDGE_TURN_TIMEOUT_MS = 8_000;
const EDGE_LOW_TURN_TIMEOUT_MS = 6_000;
const EDGE_MAX_ATTEMPTS = 4;
const EDGE_IDLE_WS_MAX_MS = 90_000;
// Preempt a stalled low-priority prefetch job quickly when high-priority playback needs the socket.
const EDGE_PREEMPT_GRACE_MS = 1_200;
const EDGE_PREEMPT_IMMEDIATE_AGE_MS = 2_500;
// Proactively rotate the shared WebSocket every 4 min (before Microsoft's 5-min Sec-MS-GEC
// window or cellular NAT timeout silently half-opens the socket during multi-chapter playback).
const EDGE_MAX_WS_LIFETIME_MS = 4 * 60_000;
const EDGE_CLOCK_SYNC_TTL_MS = 5 * 60_000;

const clipCache = new Map<string, string>();
const inFlightSynth = new Map<string, Promise<string>>();

interface RNWebSocketConstructor {
  new (
    url: string,
    protocols?: string | string[] | null,
    options?: { headers?: Record<string, string> }
  ): WebSocket;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function hashString(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193);
    h2 = Math.imul(h2 ^ ch, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(36)}_${(h2 >>> 0).toString(36)}`;
}

function makeClipKey(req: EdgeSynthRequest): string {
  return hashString(`${req.voice}|${req.rate.toFixed(2)}|${req.text}`);
}

export function toEdgeFullVoiceName(shortVoiceId: string): string {
  const clean = shortVoiceId.trim() || 'zh-CN-XiaoxiaoNeural';
  const lastDash = clean.lastIndexOf('-');
  if (lastDash <= 0) return clean;
  const locale = clean.slice(0, lastDash);
  const shortName = clean.slice(lastDash + 1);
  return `Microsoft Server Speech Text to Speech Voice (${locale}, ${shortName})`;
}

export function buildEdgeSsml(text: string, voice: string, rate: number): string {
  const fullVoice = toEdgeFullVoiceName(voice);
  const rateStr = formatProsodyRate(rate);
  const safeText = escapeSsmlXml(text);
  return (
    `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='zh-CN'>` +
    `<voice name='${fullVoice}'>` +
    `<prosody pitch='+0Hz' rate='${rateStr}' volume='+0%'>${safeText}</prosody>` +
    `</voice></speak>`
  );
}

function decodeAscii(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += String.fromCharCode(bytes[i]);
  }
  return out;
}

function concatUint8Arrays(chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.length;
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.length;
  }
  return merged;
}

function evictOldClipsIfNeeded() {
  while (clipCache.size > MAX_CACHED_CLIPS) {
    const oldest = clipCache.entries().next().value as [string, string] | undefined;
    if (!oldest) break;
    const [key, uri] = oldest;
    clipCache.delete(key);
    if (Platform.OS === 'web') {
      try {
        URL.revokeObjectURL(uri);
      } catch {
        // Ignore blob cleanup errors
      }
      continue;
    }
    try {
      const f = new File(uri);
      if (f.exists) f.delete();
    } catch {
      // Ignore cleanup errors
    }
  }
}

let lastClockSyncAt = 0;
let clockSyncInFlight: Promise<boolean> | null = null;

async function syncEdgeClockFromServer(force = false): Promise<boolean> {
  if (!force && lastClockSyncAt > 0 && Date.now() - lastClockSyncAt < EDGE_CLOCK_SYNC_TTL_MS) {
    return true;
  }
  if (clockSyncInFlight) return clockSyncInFlight;
  clockSyncInFlight = (async () => {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3_500);
      try {
        const res = await fetch(
          `https://speech.platform.bing.com/consumer/speech/synthesize/readaloud/voices/list?trustedclienttoken=${EDGE_TRUSTED_CLIENT_TOKEN}`,
          {
            method: 'HEAD',
            credentials: 'omit',
            headers: {
              'User-Agent': `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${EDGE_CHROMIUM_MAJOR_VERSION}.0.0.0 Safari/537.36 Edg/${EDGE_CHROMIUM_MAJOR_VERSION}.0.0.0`,
            },
            signal: controller.signal,
          }
        );
        lastClockSyncAt = Date.now();
        return adjustEdgeClockSkewFromServerDate(res.headers.get('date'));
      } finally {
        clearTimeout(timer);
      }
    } catch {
      return false;
    } finally {
      clockSyncInFlight = null;
    }
  })();
  return clockSyncInFlight;
}

/**
 * Proactively warms up DNS/TLS, proxy tunnel, and Sec-MS-GEC server clock skew before
 * the user taps "Start Listening" so the very first sentence plays smoothly in the chosen voice.
 */
export function warmEdgeTtsSession(): void {
  if (Platform.OS === 'web') return;
  void syncEdgeClockFromServer(false);
}

// --- Persistent WebSocket + Priority Queue (active sentence jumps ahead of background prefetch) ---
interface ActiveTurn {
  chunks: Uint8Array[];
  resolve: (bytes: Uint8Array) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface QueuedJob {
  clipKey: string;
  req: EdgeSynthRequest;
  priority: 'high' | 'low';
  cancelled: boolean;
  skipRetries?: boolean;
  resolve: (uri: string) => void;
  reject: (err: Error) => void;
}

let sharedWs: WebSocket | null = null;
let sharedWsReady = false;
let sharedWsOpenedAt = 0;
let lastWsActivityAt = 0;
let activeTurn: ActiveTurn | null = null;
const pendingJobs: QueuedJob[] = [];
let drainingQueue = false;
let activeJob: QueuedJob | null = null;
let activeJobStartedAt = 0;
let preemptTimer: ReturnType<typeof setTimeout> | null = null;

function clearPreemptTimer() {
  if (preemptTimer) {
    clearTimeout(preemptTimer);
    preemptTimer = null;
  }
}

function scheduleLowPriorityPreemption() {
  const current = activeJob;
  if (!current || current.priority !== 'low') return;
  current.skipRetries = true;
  const elapsed = Date.now() - activeJobStartedAt;
  if (elapsed >= EDGE_PREEMPT_IMMEDIATE_AGE_MS) {
    clearPreemptTimer();
    teardownSharedWs('让出高优先级播放通道');
    return;
  }
  if (preemptTimer) return;
  const waitMs = Math.max(200, Math.min(EDGE_PREEMPT_GRACE_MS, EDGE_PREEMPT_IMMEDIATE_AGE_MS - elapsed));
  preemptTimer = setTimeout(() => {
    preemptTimer = null;
    if (activeJob === current && current.priority === 'low') {
      teardownSharedWs('让出高优先级播放通道');
    }
  }, waitMs);
}

function teardownSharedWs(reason?: string) {
  clearPreemptTimer();
  const ws = sharedWs;
  sharedWs = null;
  sharedWsReady = false;
  sharedWsOpenedAt = 0;
  if (ws) {
    ws.onopen = null;
    ws.onmessage = null;
    ws.onerror = null;
    ws.onclose = null;
    try {
      ws.close();
    } catch {
      // Ignore close errors
    }
  }
  if (activeTurn) {
    const turn = activeTurn;
    activeTurn = null;
    clearTimeout(turn.timer);
    if (turn.chunks.length > 0 && !reason) {
      turn.resolve(concatUint8Arrays(turn.chunks));
    } else {
      turn.reject(new Error(reason || '微软 Edge 语音连接已断开'));
    }
  }
}

function openSharedWs(): Promise<WebSocket> {
  const now = Date.now();
  if (
    sharedWs &&
    sharedWsReady &&
    sharedWs.readyState === WebSocket.OPEN &&
    now - lastWsActivityAt <= EDGE_IDLE_WS_MAX_MS &&
    now - sharedWsOpenedAt <= EDGE_MAX_WS_LIFETIME_MS
  ) {
    return Promise.resolve(sharedWs);
  }
  teardownSharedWs();

  return new Promise<WebSocket>((resolve, reject) => {
    const connId = generateRandomHex(16, false);
    const muid = generateRandomHex(16, true);
    const wsUrl = buildEdgeTtsWsUrl(connId);

    const RNWS = WebSocket as unknown as RNWebSocketConstructor;
    const ws = new RNWS(wsUrl, undefined, {
      headers: {
        Pragma: 'no-cache',
        'Cache-Control': 'no-cache',
        Origin: 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold',
        'User-Agent': `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${EDGE_CHROMIUM_MAJOR_VERSION}.0.0.0 Safari/537.36 Edg/${EDGE_CHROMIUM_MAJOR_VERSION}.0.0.0`,
        'Accept-Language': 'en-US,en;q=0.9',
        Cookie: `muid=${muid};`,
      },
    });
    ws.binaryType = 'arraybuffer';
    sharedWs = ws;

    let openSettled = false;
    const openTimer = setTimeout(() => {
      if (openSettled) return;
      openSettled = true;
      teardownSharedWs();
      reject(new Error('Edge 语音节点响应慢（已超时重连）'));
    }, EDGE_CONNECT_TIMEOUT_MS);

    ws.onopen = () => {
      if (sharedWs !== ws) return;
      const nowStr = new Date().toUTCString();
      const configMsg =
        `X-Timestamp:${nowStr}\r\n` +
        `Content-Type:application/json; charset=utf-8\r\n` +
        `Path:speech.config\r\n\r\n` +
        JSON.stringify({
          context: {
            synthesis: {
              audio: {
                metadataoptions: {
                  sentenceBoundaryEnabled: 'false',
                  wordBoundaryEnabled: 'false',
                },
                outputFormat: 'audio-24khz-48kbitrate-mono-mp3',
              },
            },
          },
        });
      try {
        ws.send(configMsg);
      } catch {
        clearTimeout(openTimer);
        openSettled = true;
        teardownSharedWs();
        reject(new Error('Edge 语音初始化失败'));
        return;
      }
      clearTimeout(openTimer);
      openSettled = true;
      sharedWsReady = true;
      const openedNow = Date.now();
      sharedWsOpenedAt = openedNow;
      lastWsActivityAt = openedNow;
      resolve(ws);
    };

    ws.onmessage = (ev) => {
      if (sharedWs !== ws) return;
      lastWsActivityAt = Date.now();
      const turn = activeTurn;
      if (!turn) return;

      if (typeof ev.data === 'string') {
        if (ev.data.includes('Path:turn.end')) {
          activeTurn = null;
          clearTimeout(turn.timer);
          const merged = concatUint8Arrays(turn.chunks);
          if (merged.byteLength < 128) {
            turn.reject(new Error('Edge 语音未返回有效音频数据'));
          } else {
            turn.resolve(merged);
          }
        }
        return;
      }

      let bytes: Uint8Array | null = null;
      if (ev.data instanceof ArrayBuffer) {
        bytes = new Uint8Array(ev.data);
      } else if (ArrayBuffer.isView(ev.data)) {
        bytes = new Uint8Array(ev.data.buffer, ev.data.byteOffset, ev.data.byteLength);
      }
      if (!bytes || bytes.byteLength < 2) return;

      const headerLen = (bytes[0] << 8) | bytes[1];
      if (2 + headerLen >= bytes.byteLength) return;
      const headerStr = decodeAscii(bytes.subarray(2, 2 + headerLen));
      if (headerStr.includes('Path:audio')) {
        turn.chunks.push(bytes.slice(2 + headerLen));
      }
    };

    ws.onerror = () => {
      // Wait for onclose right after so we receive the real native reason
    };

    ws.onclose = (ev) => {
      const detail = ev.reason ? `${ev.reason} (code ${ev.code})` : `code ${ev.code}`;
      if (!openSettled) {
        clearTimeout(openTimer);
        openSettled = true;
        if (sharedWs === ws) {
          sharedWs = null;
          sharedWsReady = false;
        }
        reject(new Error(`无法连接微软 Edge 语音服务：${detail}`));
        return;
      }
      if (sharedWs === ws) {
        teardownSharedWs(`Edge 语音连接断开：${detail}`);
      }
    };
  });
}

async function runSingleTurn(
  req: EdgeSynthRequest,
  timeoutMs = EDGE_TURN_TIMEOUT_MS
): Promise<Uint8Array> {
  const ws = await openSharedWs();
  return new Promise<Uint8Array>((resolve, reject) => {
    const reqId = generateRandomHex(16, false);
    const nowStr = new Date().toUTCString();
    const ssml = buildEdgeSsml(req.text, req.voice, req.rate);
    const ssmlMsg =
      `X-RequestId:${reqId}\r\n` +
      `Content-Type:application/ssml+xml\r\n` +
      `X-Timestamp:${nowStr}Z\r\n` +
      `Path:ssml\r\n\r\n` +
      ssml;

    const timer = setTimeout(() => {
      teardownSharedWs('Edge 语音合成超时');
    }, timeoutMs);

    activeTurn = { chunks: [], resolve, reject, timer };
    try {
      ws.send(ssmlMsg);
    } catch {
      teardownSharedWs('Edge 语音发送请求失败');
    }
  });
}

async function fetchEdgeMp3Bytes(job: QueuedJob): Promise<Uint8Array> {
  if (Platform.OS === 'web') {
    const desktop = getDesktopApi();
    if (!desktop) {
      throw new Error('浏览器环境限制自定义 WebSocket 请求头，请在手机端或桌面客户端使用 Edge 语音');
    }
    const maxAttempts = job.priority === 'high' ? 3 : 1;
    let lastErr: Error = new Error('无法连接微软 Edge 语音服务');
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (job.skipRetries && attempt > 1) break;
      const connId = generateRandomHex(16, false);
      const muid = generateRandomHex(16, true);
      const reqId = generateRandomHex(16, false);
      const wsUrl = buildEdgeTtsWsUrl(connId);
      const ssml = buildEdgeSsml(job.req.text, job.req.voice, job.req.rate);
      const res = await desktop.synthEdgeTts({
        wsUrl,
        reqId,
        ssml,
        timeoutMs: job.priority === 'high' ? EDGE_TURN_TIMEOUT_MS : EDGE_LOW_TURN_TIMEOUT_MS,
        headers: {
          Pragma: 'no-cache',
          'Cache-Control': 'no-cache',
          Origin: 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold',
          'User-Agent': `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${EDGE_CHROMIUM_MAJOR_VERSION}.0.0.0 Safari/537.36 Edg/${EDGE_CHROMIUM_MAJOR_VERSION}.0.0.0`,
          'Accept-Language': 'en-US,en;q=0.9',
          Cookie: `muid=${muid};`,
        },
      });
      if (res.ok && res.bytes && res.bytes.byteLength >= 128) {
        return new Uint8Array(res.bytes);
      }
      lastErr = new Error(res.error || 'Edge 语音合成失败');
      if (attempt === 1) {
        await syncEdgeClockFromServer(true);
      }
      if (attempt < maxAttempts && !job.skipRetries) {
        await sleep(300);
      }
    }
    throw lastErr;
  }

  let lastErr: Error = new Error('无法连接微软 Edge 语音服务');
  const retryDelaysMs = [200, 550, 950];
  for (let attempt = 1; attempt <= EDGE_MAX_ATTEMPTS; attempt++) {
    if (job.skipRetries && attempt > 1) break;
    try {
      const turnTimeout =
        job.priority === 'high' ? EDGE_TURN_TIMEOUT_MS : EDGE_LOW_TURN_TIMEOUT_MS;
      return await runSingleTurn(job.req, turnTimeout);
    } catch (err) {
      lastErr = err instanceof Error ? err : new Error('Edge 语音合成失败');
      teardownSharedWs();
      // Low-priority prefetch jobs fail fast (1 attempt) so they never stall playback with
      // clock-sync / retry loops; high-priority playback jobs get full recovery retries.
      const maxAttempts = job.priority === 'high' ? EDGE_MAX_ATTEMPTS : 1;
      if (job.skipRetries || attempt >= maxAttempts) break;
      // On iOS, 403 clock-skew / cold TLS resets surface as `code 1006` / `OSStatus` without "403".
      // Always warm HTTPS + sync server clock on first failure before retrying!
      if (attempt === 1) {
        await syncEdgeClockFromServer(true);
      }
      if (!job.skipRetries) {
        await sleep(retryDelaysMs[attempt - 1] ?? 950);
      }
    }
  }
  throw lastErr;
}

async function persistMp3Clip(clipKey: string, mp3Bytes: Uint8Array): Promise<string> {
  if (Platform.OS === 'web') {
    const safeBytes = new Uint8Array(mp3Bytes);
    const blob = new Blob([safeBytes], { type: 'audio/mpeg' });
    const url = URL.createObjectURL(blob);
    clipCache.set(clipKey, url);
    evictOldClipsIfNeeded();
    return url;
  }
  const dir = new Directory(Paths.cache, EDGE_CACHE_DIR);
  if (!dir.exists) {
    dir.create({ intermediates: true, idempotent: true });
  }
  const file = new File(dir, `edge_${clipKey}.mp3`);
  await file.write(mp3Bytes);
  clipCache.set(clipKey, file.uri);
  evictOldClipsIfNeeded();
  return file.uri;
}

async function drainPriorityQueue() {
  if (drainingQueue) return;
  drainingQueue = true;
  try {
    while (pendingJobs.length > 0) {
      // Always pick the earliest high-priority job before any low-priority prefetch job
      const highIdx = pendingJobs.findIndex((j) => !j.cancelled && j.priority === 'high');
      const pickIdx = highIdx >= 0 ? highIdx : 0;
      const job = pendingJobs.splice(pickIdx, 1)[0];
      if (!job || job.cancelled) continue;
      activeJob = job;
      activeJobStartedAt = Date.now();

      try {
        const cached = checkCachedClipUri(job.clipKey);
        if (cached) {
          job.resolve(cached);
          continue;
        }
        const mp3Bytes = await fetchEdgeMp3Bytes(job);
        const uri = await persistMp3Clip(job.clipKey, mp3Bytes);
        job.resolve(uri);
      } catch (err) {
        job.reject(err instanceof Error ? err : new Error('Edge 语音合成失败'));
      } finally {
        clearPreemptTimer();
        activeJob = null;
        activeJobStartedAt = 0;
        inFlightSynth.delete(job.clipKey);
      }
    }
  } finally {
    drainingQueue = false;
  }
}

function checkCachedClipUri(clipKey: string): string | null {
  const cachedUri = clipCache.get(clipKey);
  if (!cachedUri) return null;
  if (Platform.OS === 'web') {
    clipCache.delete(clipKey);
    clipCache.set(clipKey, cachedUri);
    return cachedUri;
  }
  try {
    const f = new File(cachedUri);
    if (f.exists) {
      clipCache.delete(clipKey);
      clipCache.set(clipKey, cachedUri);
      return cachedUri;
    }
  } catch {
    // Missing temp file
  }
  clipCache.delete(clipKey);
  return null;
}

function clearQueuedEdgeJobs(includePlayback: boolean): void {
  for (let i = pendingJobs.length - 1; i >= 0; i--) {
    const job = pendingJobs[i];
    if (includePlayback || job.priority === 'low') {
      job.cancelled = true;
      pendingJobs.splice(i, 1);
      inFlightSynth.delete(job.clipKey);
      job.reject(new Error('Edge synthesis cancelled'));
    }
  }
}

export function clearEdgePrefetchQueue(): void {
  clearQueuedEdgeJobs(false);
}

export function clearEdgePlaybackQueue(): void {
  if (activeJob) {
    activeJob.skipRetries = true;
    // If an in-flight prefetch or slow turn is holding the socket, tear it down immediately
    // so the user's new playback position doesn't wait behind a stale request.
    if (activeJob.priority === 'low' || Date.now() - activeJobStartedAt >= 1_500) {
      teardownSharedWs('切换听书位置');
    }
  }
  clearQueuedEdgeJobs(true);
}

/**
 * Synthesizes a sentence using Microsoft Edge's free neural Read-Aloud TTS endpoint
 * over a priority-queued persistent WebSocket with fast retry & local MP3 caching.
 */
export function synthesizeEdgeSentenceToFile(
  req: EdgeSynthRequest,
  priority: 'high' | 'low' = 'high'
): Promise<string> {
  const clipKey = makeClipKey(req);
  const cachedUri = checkCachedClipUri(clipKey);
  if (cachedUri) {
    return Promise.resolve(cachedUri);
  }

  const pending = inFlightSynth.get(clipKey);
  if (pending) {
    // Promote an already-queued prefetch job to high priority if playback needs it now!
    if (priority === 'high') {
      const queued = pendingJobs.find((j) => j.clipKey === clipKey && !j.cancelled);
      if (queued) {
        queued.priority = 'high';
        scheduleLowPriorityPreemption();
      }
      if (activeJob?.clipKey === clipKey) {
        activeJob.priority = 'high';
        activeJob.skipRetries = false;
        clearPreemptTimer();
      }
    }
    return pending;
  }

  // On Electron desktop, each IPC synth opens an independent Node WebSocket, so let
  // high-priority active playback bypass any in-flight low-priority prefetch immediately.
  if (Platform.OS === 'web' && priority === 'high' && getDesktopApi()) {
    const job: QueuedJob = {
      clipKey,
      req,
      priority: 'high',
      cancelled: false,
      resolve: () => {},
      reject: () => {},
    };
    const promise = (async () => {
      try {
        const mp3Bytes = await fetchEdgeMp3Bytes(job);
        return await persistMp3Clip(clipKey, mp3Bytes);
      } finally {
        inFlightSynth.delete(clipKey);
      }
    })();
    inFlightSynth.set(clipKey, promise);
    return promise;
  }

  const promise = new Promise<string>((resolve, reject) => {
    const job: QueuedJob = {
      clipKey,
      req,
      priority,
      cancelled: false,
      resolve,
      reject,
    };
    if (priority === 'high') {
      pendingJobs.unshift(job);
      scheduleLowPriorityPreemption();
    } else {
      pendingJobs.push(job);
    }
    void drainPriorityQueue();
  });

  inFlightSynth.set(clipKey, promise);
  return promise;
}

export function prefetchEdgeSentences(requests: EdgeSynthRequest[]): void {
  for (const req of requests) {
    if (!req.text.trim()) continue;
    void synthesizeEdgeSentenceToFile(req, 'low').catch(() => {
      // Ignore background prefetch errors
    });
  }
}

// --- Cancellable audition playback ---
let activeAuditionCleanup: (() => void) | null = null;
let auditionGen = 0;

export function stopEdgeAudition(): void {
  auditionGen += 1;
  clearEdgePrefetchQueue();
  const cleanup = activeAuditionCleanup;
  activeAuditionCleanup = null;
  cleanup?.();
}

export async function playAuditionAudioUri(uri: string, token: number): Promise<void> {
  if (token !== auditionGen) return;
  await ensureTtsAudioMode();
  if (token !== auditionGen) return;

  await new Promise<void>((resolve) => {
    let player: AudioPlayer | null = createAudioPlayer({ uri });
    let finished = false;

    const cleanup = () => {
      if (finished) return;
      finished = true;
      clearTimeout(guard);
      sub.remove();
      if (activeAuditionCleanup === cleanup) {
        activeAuditionCleanup = null;
      }
      try {
        player?.pause();
        player?.remove();
      } catch {
        // Ignore cleanup errors
      }
      player = null;
      resolve();
    };

    activeAuditionCleanup = cleanup;
    const guard = setTimeout(cleanup, 15_000);
    const sub = player.addListener('playbackStatusUpdate', (status) => {
      if (status.didJustFinish) {
        cleanup();
      }
    });
    player.play();
  });
}

export async function playEdgeSampleAudition(config: {
  voice: string;
  rate: number;
  text: string;
}): Promise<void> {
  stopEdgeAudition();
  const token = auditionGen;
  const uri = await synthesizeEdgeSentenceToFile(config, 'high');
  if (token !== auditionGen) return;
  await playAuditionAudioUri(uri, token);
}
