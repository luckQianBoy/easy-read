import { Platform } from 'react-native';

export interface DesktopFetchRequest {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
}

export interface DesktopFetchResponse {
  ok: boolean;
  status?: number;
  statusText?: string;
  url?: string;
  headers?: Record<string, string>;
  bodyBytes?: Uint8Array;
  error?: string;
}

export interface DesktopEdgeTtsResult {
  ok: boolean;
  bytes?: Uint8Array;
  error?: string;
}

export interface DesktopChooseDirResult {
  canceled: boolean;
  ok: boolean;
  dataDir: string;
  migrated?: boolean;
  error?: string;
}

export interface DesktopBossKeyResult {
  ok: boolean;
  conflict?: boolean;
  accelerator?: string;
  error?: string;
}

export type DesktopStealthDisguise = 'excel' | 'word' | 'vscode';

export interface DesktopStealthSyncPayload {
  mode: 'text' | 'tts';
  paragraphs: string[];
  chapterKey: string;
  scrollAnchor?: 'top' | 'bottom';
  ttsText: string;
  ttsPlaying: boolean;
  fontSize: number;
  lineHeight: number;
  ink: 'dark' | 'light';
  leaveMode: 'keep' | 'fade' | 'ghost' | 'hide';
  disguise: DesktopStealthDisguise;
}

export interface DesktopStealthAction {
  action: 'exit' | 'prev-chapter' | 'prev-chapter-bottom' | 'next-chapter' | 'toggle-tts';
  payload?: unknown;
}

export interface EasyReadDesktopApi {
  isElectron: boolean;
  platform: string;
  registerImageHeaders: (entries: { url: string; headers: Record<string, string> }[]) => void;
  fetch: (req: DesktopFetchRequest) => Promise<DesktopFetchResponse>;
  dbLoad: () => Promise<string | null>;
  dbSave: (jsonText: string) => Promise<boolean>;
  chapterWrite: (bookId: string, key: string, content: string) => Promise<boolean>;
  chapterRead: (bookId: string, key: string) => Promise<string>;
  chapterDeleteBook: (bookId: string) => Promise<boolean>;
  chapterClearAll: () => Promise<boolean>;
  chapterSize: (bookIds?: string[]) => Promise<number>;
  synthEdgeTts: (params: {
    wsUrl: string;
    headers: Record<string, string>;
    ssml: string;
    reqId: string;
    timeoutMs?: number;
  }) => Promise<DesktopEdgeTtsResult>;
  getDataDir: () => Promise<string>;
  openDataDir: () => Promise<string>;
  chooseDataDir: () => Promise<DesktopChooseDirResult>;
  setBossKey: (accelerator: string) => Promise<DesktopBossKeyResult>;
  getShortcuts: () => Promise<Record<string, string> | null>;
  saveShortcuts: (shortcuts: Record<string, string>) => Promise<boolean>;
  setTitle: (title: string) => void;
  setStealthMode: (
    enabled: boolean,
    mode?: 'text' | 'tts',
    payload?: DesktopStealthSyncPayload
  ) => Promise<boolean>;
  syncStealthState?: (payload: DesktopStealthSyncPayload) => void;
  onStealthAction?: (callback: (data: DesktopStealthAction) => void) => () => void;
}

declare global {
  interface Window {
    easyReadDesktop?: EasyReadDesktopApi;
  }
}

export function getDesktopApi(): EasyReadDesktopApi | null {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return null;
  const api = window.easyReadDesktop;
  return api && api.isElectron ? api : null;
}

export function registerDesktopImageHeaders(
  url: string | null | undefined,
  headers?: Record<string, string>
): void {
  const api = getDesktopApi();
  if (!api || !url || !headers || !/^https?:\/\//i.test(url)) return;
  try {
    api.registerImageHeaders([{ url, headers }]);
  } catch {
    // Non-fatal
  }
}

let fetchPatched = false;

/**
 * Installs a transparent fetch interceptor when running inside Electron desktop so all
 * external Legado/Venera/subscription/cover HTTP calls bypass CORS and preserve custom
 * Referer, User-Agent, and Cookie headers automatically.
 */
export function installDesktopFetchBridge(): void {
  const api = getDesktopApi();
  if (!api || fetchPatched || typeof globalThis.fetch !== 'function') return;
  fetchPatched = true;

  const nativeFetch = globalThis.fetch.bind(globalThis);

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const rawUrl =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;

    // Keep local static assets & blob/data URLs on Chromium's native fetch
    if (
      !/^https?:\/\//i.test(rawUrl) ||
      rawUrl.startsWith('http://127.0.0.1:') ||
      rawUrl.startsWith('http://localhost:')
    ) {
      return nativeFetch(input, init);
    }

    if (init?.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    const headerMap: Record<string, string> = {};
    const mergeHeaderInit = (src?: HeadersInit) => {
      if (!src) return;
      if (src instanceof Headers) {
        src.forEach((v, k) => {
          headerMap[k] = v;
        });
      } else if (Array.isArray(src)) {
        for (const [k, v] of src) headerMap[k] = v;
      } else {
        for (const [k, v] of Object.entries(src)) {
          if (v != null) headerMap[k] = String(v);
        }
      }
    };

    if (typeof input !== 'string' && !(input instanceof URL)) {
      mergeHeaderInit(input.headers);
    }
    mergeHeaderInit(init?.headers);

    const method =
      init?.method ??
      (typeof input !== 'string' && !(input instanceof URL) ? input.method : 'GET');
    const body = typeof init?.body === 'string' ? init.body : undefined;

    const result = await api.fetch({
      url: rawUrl,
      method,
      headers: headerMap,
      body,
      timeoutMs: 18000,
    });

    if (init?.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    if (!result.ok) {
      throw new TypeError(result.error || 'Desktop fetch failed');
    }

    const status = result.status ?? 200;
    const rawBytes = result.bodyBytes
      ? new Uint8Array(result.bodyBytes)
      : new Uint8Array(0);
    const respHeaders = new Headers(result.headers ?? {});
    const isNullBodyStatus = status === 204 || status === 205 || status === 304;
    const resp = new Response(isNullBodyStatus ? null : rawBytes, {
      status,
      statusText: result.statusText ?? '',
      headers: respHeaders,
    });
    if (result.url) {
      try {
        Object.defineProperty(resp, 'url', { value: result.url });
      } catch {
        // Ignore non-configurable url property
      }
    }
    return resp;
  }) as typeof fetch;
}
