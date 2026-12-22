import { createAudioPlayer, setAudioModeAsync, setIsAudioActiveAsync } from 'expo-audio';
import { Directory, File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';

import { buildAzureSsml, buildAzureTtsEndpoint } from '@/engine/azureTtsConfig';

export interface AzureSynthRequest {
  text: string;
  key: string;
  region: string;
  voice: string;
  style: string;
  rate: number;
}

const TTS_CACHE_DIR = 'easyread_tts_audio';
const MAX_CACHED_CLIPS = 28;
const SYNTH_TIMEOUT_MS = 12_000;

const clipCache = new Map<string, string>();
const inFlightSynth = new Map<string, Promise<string>>();
let audioModeConfigured = false;
let audioSessionActive = false;
let audioSessionEpoch = 0;
let audioSessionOpChain: Promise<void> = Promise.resolve();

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

function makeClipKey(req: AzureSynthRequest): string {
  return hashString(
    `${req.region.trim().toLowerCase()}|${req.voice}|${req.style}|${req.rate.toFixed(1)}|${req.text}`
  );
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
    } else {
      try {
        const f = new File(uri);
        if (f.exists) f.delete();
      } catch {
        // Ignore temp file delete errors
      }
    }
  }
}

export function ensureTtsAudioMode(): Promise<void> {
  const myEpoch = ++audioSessionEpoch;
  const run = async () => {
    if (myEpoch !== audioSessionEpoch) return;
    try {
      if (!audioModeConfigured) {
        await setAudioModeAsync({
          playsInSilentMode: true,
          shouldPlayInBackground: true,
          interruptionMode: 'doNotMix',
          allowsRecording: false,
          shouldRouteThroughEarpiece: false,
        });
        audioModeConfigured = true;
      }
      if (!audioSessionActive) {
        await setIsAudioActiveAsync(true);
        audioSessionActive = true;
      }
    } catch {
      // Non-fatal on web or unsupported environments
    }
  };
  audioSessionOpChain = audioSessionOpChain.then(run, run);
  return audioSessionOpChain;
}

export function releaseTtsAudioSession(): Promise<void> {
  const myEpoch = ++audioSessionEpoch;
  const run = async () => {
    if (myEpoch !== audioSessionEpoch || !audioSessionActive) return;
    audioSessionActive = false;
    try {
      await setIsAudioActiveAsync(false);
    } catch {
      // Ignore deactivation errors
    }
  };
  audioSessionOpChain = audioSessionOpChain.then(run, run);
  return audioSessionOpChain;
}

/**
 * Synthesizes a single sentence via Microsoft Azure AI Speech REST API (SSML)
 * and persists the returned MP3 to a short-lived local cache file for instant playback.
 */
export async function synthesizeAzureSentenceToFile(req: AzureSynthRequest): Promise<string> {
  const key = req.key.trim();
  const region = req.region.trim().toLowerCase();
  if (!key || !region) {
    throw new Error('请先在设置页填写 Azure 语音密钥（Key）与区域（Region）');
  }

  const clipKey = makeClipKey(req);
  const cachedUri = clipCache.get(clipKey);
  if (cachedUri) {
    if (Platform.OS === 'web') {
      return cachedUri;
    }
    try {
      const f = new File(cachedUri);
      if (f.exists) {
        // Refresh LRU order
        clipCache.delete(clipKey);
        clipCache.set(clipKey, cachedUri);
        return cachedUri;
      }
    } catch {
      // Cache file missing; re-synthesize below
    }
    clipCache.delete(clipKey);
  }

  const pending = inFlightSynth.get(clipKey);
  if (pending) {
    return pending;
  }

  const run = async (): Promise<string> => {
    const endpoint = buildAzureTtsEndpoint(region);
    const ssml = buildAzureSsml({
      text: req.text,
      voice: req.voice,
      style: req.style,
      rate: req.rate,
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), SYNTH_TIMEOUT_MS);

    let res: Response;
    try {
      res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Ocp-Apim-Subscription-Key': key,
          'Content-Type': 'application/ssml+xml',
          'X-Microsoft-OutputFormat': 'audio-24khz-48kbitrate-mono-mp3',
          'User-Agent': 'EasyRead',
        },
        body: ssml,
        signal: controller.signal,
      });
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') {
        throw new Error('Azure 语音合成超时，请检查网络或切换区域');
      }
      throw new Error('无法连接 Azure 语音服务，请检查网络连接');
    } finally {
      clearTimeout(timer);
    }

    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        throw new Error(`Azure 密钥无效或区域不匹配（HTTP ${res.status}）`);
      }
      if (res.status === 429) {
        throw new Error('Azure 本月免费额度已用完或请求过快（HTTP 429）');
      }
      throw new Error(`Azure 语音合成失败（HTTP ${res.status}）`);
    }

    const buf = await res.arrayBuffer();
    if (buf.byteLength < 128) {
      throw new Error('Azure 返回了空音频数据');
    }

    let uri: string;
    if (Platform.OS === 'web') {
      const blob = new Blob([buf], { type: 'audio/mpeg' });
      uri = URL.createObjectURL(blob);
    } else {
      const dir = new Directory(Paths.cache, TTS_CACHE_DIR);
      if (!dir.exists) {
        dir.create({ intermediates: true, idempotent: true });
      }
      const file = new File(dir, `tts_${clipKey}.mp3`);
      await file.write(new Uint8Array(buf));
      uri = file.uri;
    }

    clipCache.set(clipKey, uri);
    evictOldClipsIfNeeded();
    return uri;
  };

  const promise = run().finally(() => {
    inFlightSynth.delete(clipKey);
  });
  inFlightSynth.set(clipKey, promise);
  return promise;
}

/**
 * Warms the next 1-2 upcoming sentences in background so sentence transitions are seamless.
 */
export function prefetchAzureSentences(requests: AzureSynthRequest[]): void {
  for (const req of requests) {
    if (!req.text.trim() || !req.key.trim() || !req.region.trim()) continue;
    void synthesizeAzureSentenceToFile(req).catch(() => {
      // Silently ignore background prefetch errors
    });
  }
}

let activeAzureAuditionCleanup: (() => void) | null = null;
let azureAuditionGen = 0;

export function stopAzureAudition(): void {
  azureAuditionGen += 1;
  const cleanup = activeAzureAuditionCleanup;
  activeAzureAuditionCleanup = null;
  cleanup?.();
}

/**
 * One-tap audition helper used on the Settings page to verify Azure Key, Region, Voice & Style.
 */
export async function playAzureSampleAudition(config: {
  key: string;
  region: string;
  voice: string;
  style: string;
  rate: number;
}): Promise<void> {
  stopAzureAudition();
  const token = azureAuditionGen;
  await ensureTtsAudioMode();
  const uri = await synthesizeAzureSentenceToFile({
    ...config,
    text: '微风拂过书页，欢迎使用闪耀之书情感语音听书，祝你阅读愉快。',
  });
  if (token !== azureAuditionGen) return;

  await new Promise<void>((resolve) => {
    const player = createAudioPlayer({ uri });
    let finished = false;
    const cleanup = () => {
      if (finished) return;
      finished = true;
      clearTimeout(guard);
      sub.remove();
      if (activeAzureAuditionCleanup === cleanup) {
        activeAzureAuditionCleanup = null;
      }
      try {
        player.pause();
        player.remove();
      } catch {
        // Ignore cleanup errors
      }
      resolve();
    };
    activeAzureAuditionCleanup = cleanup;
    const guard = setTimeout(cleanup, 15_000);
    const sub = player.addListener('playbackStatusUpdate', (status) => {
      if (status.didJustFinish) {
        cleanup();
      }
    });
    player.play();
  });
}
