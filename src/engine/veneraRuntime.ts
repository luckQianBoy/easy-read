import type {
  DiscoverBookItem,
  DiscoverCapabilities,
  DiscoverCategoryGroup,
  DiscoverEntry,
  DiscoverFeedResult,
  DiscoverOptionGroup,
  DiscoverSection,
} from '@/engine/discoverTypes';
import { DEFAULT_USER_AGENT } from '@/engine/jsRunner';
import type { SearchBookCandidate, TocEntry } from '@/engine/legadoTypes';
import { normalizeTocChapters } from '@/engine/tocNormalizer';
import {
  attachJmScrambleTag,
  extractJmScrambleRowsFromModifyScript,
} from '@/utils/jmScramble';
import {
  createUuid,
  decodeUtf8,
  randomDouble,
  randomInt,
  VeneraConvert,
} from '@/engine/veneraCrypto';
import { VeneraHtmlDocument, VeneraHtmlElement, VeneraHtmlNode } from '@/engine/veneraDom';
import type { BookSourceRecord } from '@/types/models';

export const VENERA_CN_INDEX_URL =
  'https://cdn.jsdelivr.net/gh/handahao666-boop/venera_comic_source@main/index.json';

export const VENERA_OFFICIAL_INDEX_URL =
  'https://cdn.jsdelivr.net/gh/venera-app/venera-configs@main/index.json';

export const VENERA_COMIC_URL_PREFIX = 'venera://comic/';
export const VENERA_EP_URL_PREFIX = 'venera://ep/';

export interface VeneraCookieItem {
  name: string;
  value: string;
  domain: string;
}

export interface VeneraStoredSourceEnvelope {
  __easyreadFormat: 'venera';
  key: string;
  name: string;
  version: string;
  url: string;
  code: string;
  settings?: Record<string, unknown>;
  data?: Record<string, unknown>;
  cookies?: Record<string, VeneraCookieItem[]>;
  isLogged?: boolean;
}

export interface VeneraIndexEntry {
  name: string;
  fileName: string;
  key: string;
  version: string;
  downloadUrls: string[];
}

export interface VeneraSettingOption {
  value: string;
  text: string;
}

export interface VeneraSettingField {
  key: string;
  title: string;
  type: 'select' | 'switch' | 'input';
  options?: VeneraSettingOption[];
  value: unknown;
  defaultValue: unknown;
}

export interface VeneraSourceCapabilities {
  key: string;
  name: string;
  version: string;
  hasLogin: boolean;
  isLogged: boolean;
  username?: string;
  settings: VeneraSettingField[];
}

interface RawVeneraComic {
  id?: string | number;
  title?: string;
  subtitle?: string;
  subTitle?: string;
  cover?: string;
  tags?: string[];
  description?: string;
}

interface RawVeneraComicDetails {
  title?: string;
  subtitle?: string;
  subTitle?: string;
  cover?: string;
  description?: string;
  tags?: Map<string, string[]> | Record<string, string[]>;
  chapters?:
    | Map<string, string | Map<string, string> | Record<string, string>>
    | Record<string, string | Record<string, string>>
    | null;
  updateTime?: string;
  uploader?: string;
}

interface RawVeneraImageLoadConfig {
  url?: string;
  headers?: Record<string, string>;
  modifyImage?: string | null;
}

interface RawVeneraInstance {
  name?: string;
  key?: string;
  version?: string;
  url?: string;
  settings?: Record<
    string,
    {
      title?: string;
      type?: string;
      options?: ({ value: string; text?: string } | string)[];
      default?: unknown;
    }
  >;
  account?: {
    login?: (account: string, pwd: string) => Promise<unknown>;
    reLogin?: () => Promise<unknown>;
    logout?: () => unknown;
  };
  search?: {
    load?: (
      keyword: string,
      options: string[],
      page: number
    ) => Promise<{ comics?: RawVeneraComic[]; maxPage?: number }>;
    optionList?: { options?: string[]; default?: string }[];
  };
  explore?: {
    title?: string;
    type?: string;
    load?: (page?: number) => Promise<unknown>;
  }[];
  category?: {
    title?: string;
    parts?: {
      name?: string;
      type?: string;
      categories?: string[];
      itemType?: string;
      categoryParams?: string[];
      loader?: () => Promise<unknown>;
    }[];
    enableRankingPage?: boolean;
  };
  categoryComics?: {
    load?: (
      category: string,
      param: string | null,
      options: string[],
      page: number
    ) => Promise<{ comics?: RawVeneraComic[]; maxPage?: number }>;
    optionList?: {
      options?: string[];
      notShowWhen?: string[];
      showWhen?: string[];
    }[];
    ranking?: {
      options?: string[];
      load?: (
        option: string,
        page: number
      ) => Promise<{ comics?: RawVeneraComic[]; maxPage?: number }>;
    };
  };
  comic?: {
    loadInfo?: (id: string) => Promise<RawVeneraComicDetails>;
    loadEp?: (comicId: string, epId: string | null) => Promise<{ images?: string[] } | string[]>;
    onImageLoad?: (
      url: string,
      comicId: string,
      epId: string | null
    ) => Promise<RawVeneraImageLoadConfig | null | undefined> | RawVeneraImageLoadConfig | null | undefined;
    onThumbnailLoad?: (
      url: string
    ) => Promise<RawVeneraImageLoadConfig | null | undefined> | RawVeneraImageLoadConfig | null | undefined;
  };
  init?: () => unknown;
}

type PersistCallback = (sourceId: string, rawJson: string) => void | Promise<void>;
let globalPersistCallback: PersistCallback | null = null;

/**
 * Registers a persistence hook (wired from library store / SQLite) so whenever a
 * Venera script calls `saveData`, `deleteData`, or `Network.setCookies` at runtime
 * (e.g., token refresh via `reLogin()`), the updated envelope is saved immediately.
 */
export function registerVeneraPersistCallback(cb: PersistCallback | null): void {
  globalPersistCallback = cb;
}

export function parseVeneraSourceEnvelope(
  record: Pick<BookSourceRecord, 'rawJson'> | null | undefined
): VeneraStoredSourceEnvelope | null {
  if (!record?.rawJson) return null;
  try {
    const parsed = JSON.parse(record.rawJson) as Partial<VeneraStoredSourceEnvelope>;
    if (parsed && parsed.__easyreadFormat === 'venera' && typeof parsed.code === 'string') {
      return parsed as VeneraStoredSourceEnvelope;
    }
  } catch {
    // Not a Venera JSON envelope
  }
  return null;
}

export function isVeneraSourceRecord(
  record: Pick<BookSourceRecord, 'rawJson'> | null | undefined
): boolean {
  return parseVeneraSourceEnvelope(record) !== null;
}

export function isVeneraJsSourceCode(text: string): boolean {
  return /\bclass\s+[A-Za-z_$][\w$]*\s+extends\s+ComicSource\b/.test(text);
}

/**
 * Normalizes a GitHub repository URL, GitHub blob URL, raw URL, or jsDelivr URL
 * into ordered candidate URLs (jsDelivr CDN first for reliability in China, raw GitHub fallback).
 */
export function buildVeneraFetchCandidates(rawUrl: string): {
  urls: string[];
  isLikelyIndex: boolean;
  repoHint?: string;
} {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');

  // 1. Plain GitHub repo root: https://github.com/owner/repo
  const repoRootMatch = /^https?:\/\/github\.com\/([^/]+)\/([^/#?]+)$/i.exec(trimmed);
  if (repoRootMatch) {
    const [, owner, rawRepo] = repoRootMatch;
    const repo = rawRepo.replace(/\.git$/i, '');
    return {
      urls: [
        `https://cdn.jsdelivr.net/gh/${owner}/${repo}@main/index.json`,
        `https://raw.githubusercontent.com/${owner}/${repo}/main/index.json`,
        `https://cdn.jsdelivr.net/gh/${owner}/${repo}@master/index.json`,
        `https://raw.githubusercontent.com/${owner}/${repo}/master/index.json`,
      ],
      isLikelyIndex: true,
      repoHint: `${owner}/${repo}`,
    };
  }

  // 2. GitHub blob URL: https://github.com/owner/repo/blob/branch/path
  const blobMatch = /^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/blob\/([^/]+)\/(.+)$/i.exec(
    trimmed
  );
  if (blobMatch) {
    const [, owner, repo, branch, filePath] = blobMatch;
    return {
      urls: [
        `https://cdn.jsdelivr.net/gh/${owner}/${repo}@${branch}/${filePath}`,
        `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${filePath}`,
      ],
      isLikelyIndex: /index\.json$/i.test(filePath),
      repoHint: `${owner}/${repo}`,
    };
  }

  // 3. raw.githubusercontent.com URL -> pair with jsDelivr mirror
  const rawMatch =
    /^https?:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/(?:refs\/heads\/)?([^/]+)\/(.+)$/i.exec(
      trimmed
    );
  if (rawMatch) {
    const [, owner, repo, branch, filePath] = rawMatch;
    return {
      urls: [
        `https://cdn.jsdelivr.net/gh/${owner}/${repo}@${branch}/${filePath}`,
        trimmed,
      ],
      isLikelyIndex: /index\.json$/i.test(filePath),
      repoHint: `${owner}/${repo}`,
    };
  }

  // 4. jsDelivr URL -> pair with raw.githubusercontent.com fallback
  const jsdMatch = /^https?:\/\/cdn\.jsdelivr\.net\/gh\/([^/]+)\/([^@]+)@([^/]+)\/(.+)$/i.exec(
    trimmed
  );
  if (jsdMatch) {
    const [, owner, repo, branch, filePath] = jsdMatch;
    return {
      urls: [
        trimmed,
        `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${filePath}`,
      ],
      isLikelyIndex: /index\.json$/i.test(filePath),
      repoHint: `${owner}/${repo}`,
    };
  }

  return {
    urls: [trimmed],
    isLikelyIndex: /index\.json$/i.test(trimmed),
  };
}

/**
 * Fetches a text resource across candidate mirror URLs with fast per-mirror timeout.
 */
export async function fetchTextWithMirrors(
  urls: string[],
  timeoutMs = 9000
): Promise<{ text: string; resolvedUrl: string }> {
  let lastError: Error = new Error('网络请求失败');
  for (const url of urls) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': DEFAULT_USER_AGENT },
        signal: controller.signal,
      });
      if (!res.ok) {
        lastError = new Error(`请求失败（HTTP ${res.status}）`);
        continue;
      }
      const text = await res.text();
      if (text.trim().length > 0) {
        return { text, resolvedUrl: url };
      }
      lastError = new Error('返回内容为空');
    } catch (err) {
      lastError =
        err instanceof Error && err.name === 'AbortError'
          ? new Error('请求超时，请检查网络')
          : err instanceof Error
            ? err
            : new Error('无法连接远程地址');
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError;
}

/**
 * Parses a Venera repository `index.json` array (`[{ name, fileName, key, version }]`)
 * and resolves per-entry download mirror URLs relative to `indexUrl`.
 */
export function parseVeneraIndexJson(jsonText: string, indexUrl: string): VeneraIndexEntry[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed) || parsed.length === 0) return null;

  const baseDir = indexUrl.replace(/[^/]+(\?.*)?$/, '');
  const entries: VeneraIndexEntry[] = [];

  for (const item of parsed) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const name = typeof obj.name === 'string' ? obj.name.trim() : '';
    const fileName = typeof obj.fileName === 'string' ? obj.fileName.trim() : '';
    const key = typeof obj.key === 'string' ? obj.key.trim() : '';
    const version = typeof obj.version === 'string' ? obj.version.trim() : '1.0.0';
    if (!name || !fileName || !/\.js$/i.test(fileName)) continue;

    const primaryUrl = /^https?:\/\//i.test(fileName) ? fileName : `${baseDir}${fileName}`;
    const { urls } = buildVeneraFetchCandidates(primaryUrl);
    entries.push({
      name,
      fileName,
      key: key || fileName.replace(/\.js$/i, ''),
      version,
      downloadUrls: urls,
    });
  }

  return entries.length > 0 ? entries : null;
}

function stableVeneraSourceId(key: string): string {
  const clean = key.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_');
  return `venera_${clean || 'source'}`;
}

function getHostnameSafe(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return 'default';
  }
}

function formatCookiesForHost(
  cookieStore: Record<string, VeneraCookieItem[]>,
  host: string
): string {
  const pairs: string[] = [];
  const seen = new Set<string>();
  for (const [storedHost, list] of Object.entries(cookieStore)) {
    const cleanStored = storedHost.replace(/^\./, '').toLowerCase();
    if (host === cleanStored || host.endsWith(`.${cleanStored}`) || cleanStored === 'default') {
      for (const c of list) {
        if (!c?.name || seen.has(c.name)) continue;
        seen.add(c.name);
        pairs.push(`${c.name}=${c.value}`);
      }
    }
  }
  return pairs.join('; ');
}

function parseSetCookieHeader(setCookieRaw: string, fallbackDomain: string): VeneraCookieItem[] {
  const out: VeneraCookieItem[] = [];
  // Split multiple Set-Cookie headers while preserving Expires date commas
  const parts = setCookieRaw.split(/,(?=\s*[A-Za-z0-9_.-]+=)/);
  for (const part of parts) {
    const segments = part.split(';').map((s) => s.trim());
    const first = segments[0];
    if (!first) continue;
    const eqIdx = first.indexOf('=');
    if (eqIdx <= 0) continue;
    const name = first.slice(0, eqIdx).trim();
    const value = first.slice(eqIdx + 1).trim();
    let domain = fallbackDomain;
    for (const attr of segments.slice(1)) {
      const m = /^domain=(.+)$/i.exec(attr);
      if (m) domain = m[1].trim().replace(/^\./, '').toLowerCase();
    }
    if (name) {
      out.push({ name, value, domain });
    }
  }
  return out;
}

/**
 * Percent-encodes raw non-ASCII characters (e.g. Chinese keywords in `baozi.js`'s
 * `${baseUrl}/search?q=${keyword}`) and spaces so iOS NSURLSession never throws
 * `unsupported URL`, while preserving valid URL syntax and existing `%XX` escapes.
 */
export function normalizeVeneraRequestUrl(rawUrl: string): string {
  const trimmed = String(rawUrl ?? '').trim();
  if (!trimmed || !/^https?:\/\//i.test(trimmed)) return '';
  return trimmed.replace(/[^\x21-\x7E]/g, (ch) => encodeURIComponent(ch));
}

function sanitizeHeadersForFetch(headers?: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers || typeof headers !== 'object') return out;
  for (const [k, v] of Object.entries(headers)) {
    if (v == null) continue;
    const lower = k.toLowerCase().trim();
    // Skip Flutter/Venera-internal pseudo-headers (e.g. picacg `http_client`, baozi/manhuaren `cache-time`)
    if (
      !lower ||
      lower === 'http_client' ||
      lower === 'cache-time' ||
      lower === 'content-length' ||
      lower === 'host'
    ) {
      continue;
    }
    out[k] = String(v);
  }
  return out;
}

function serializeRequestBody(
  data: unknown,
  headers: Record<string, string>
): string | ArrayBuffer | Uint8Array | undefined {
  if (data == null) return undefined;
  if (typeof data === 'string' || data instanceof ArrayBuffer || data instanceof Uint8Array) {
    return data;
  }
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  if (typeof data === 'object') {
    const contentType = Object.entries(headers).find(
      ([k]) => k.toLowerCase() === 'content-type'
    )?.[1];
    if (contentType && /x-www-form-urlencoded/i.test(contentType)) {
      const params = new URLSearchParams();
      for (const [k, v] of Object.entries(data as Record<string, unknown>)) {
        if (v != null) params.append(k, String(v));
      }
      return params.toString();
    }
    return JSON.stringify(data);
  }
  return String(data);
}

interface RuntimeContextHandle {
  instance: RawVeneraInstance;
  envelope: VeneraStoredSourceEnvelope;
  getSerializedEnvelope: () => string;
  getLastNetworkError: () => string | null;
}

/**
 * Evaluates a Venera `class X extends ComicSource` JS file inside an isolated
 * function scope with full Venera runtime globals (`ComicSource`, `Network`,
 * `HtmlDocument`, `Convert`, `Comic`, `ComicDetails`, `Cookie`, `UI`, `APP`, etc.).
 */
function createVeneraInstance(
  envelope: VeneraStoredSourceEnvelope,
  sourceId: string,
  options: { timeoutMs?: number; signal?: AbortSignal; persist?: boolean; skipInit?: boolean } = {}
): RuntimeContextHandle {
  const workingEnvelope: VeneraStoredSourceEnvelope = {
    ...envelope,
    settings: { ...(envelope.settings ?? {}) },
    data: { ...(envelope.data ?? {}) },
    cookies: { ...(envelope.cookies ?? {}) },
  };
  let lastNetworkError: string | null = null;

  const persistNow = () => {
    if (options.persist === false) return;
    if (globalPersistCallback && sourceId) {
      void globalPersistCallback(sourceId, JSON.stringify(workingEnvelope));
    }
  };

  class Cookie {
    name: string;
    value: string;
    domain: string;
    constructor({ name, value, domain }: VeneraCookieItem) {
      this.name = String(name ?? '');
      this.value = String(value ?? '');
      this.domain = String(domain ?? '');
    }
  }

  class Comic {
    id: string;
    title: string;
    subtitle?: string;
    subTitle?: string;
    cover?: string;
    tags?: string[];
    description?: string;
    maxPage?: number;
    language?: string;
    favoriteId?: string;
    stars?: number;

    constructor(init: Record<string, unknown> = {}) {
      this.id = init.id != null ? String(init.id) : '';
      this.title = init.title != null ? String(init.title) : '';
      this.subtitle = (init.subtitle ?? init.subTitle) as string | undefined;
      this.subTitle = this.subtitle;
      this.cover = init.cover != null ? String(init.cover) : undefined;
      this.tags = Array.isArray(init.tags) ? init.tags.map(String) : undefined;
      this.description = init.description != null ? String(init.description) : undefined;
      this.maxPage = typeof init.maxPage === 'number' ? init.maxPage : undefined;
      this.language = init.language != null ? String(init.language) : undefined;
      this.favoriteId = init.favoriteId != null ? String(init.favoriteId) : undefined;
      this.stars = typeof init.stars === 'number' ? init.stars : undefined;
    }
  }

  class ComicDetails {
    title?: string;
    subtitle?: string;
    cover?: string;
    description?: string;
    tags?: unknown;
    chapters?: unknown;
    isFavorite?: boolean;
    subId?: string;
    thumbnails?: string[];
    recommend?: unknown[];
    commentCount?: number;
    likesCount?: number;
    isLiked?: boolean;
    uploader?: string;
    updateTime?: string;
    uploadTime?: string;
    url?: string;
    stars?: number;
    maxPage?: number;
    comments?: unknown[];

    constructor(init: Record<string, unknown> = {}) {
      Object.assign(this, init);
      this.subtitle = (init.subtitle ?? init.subTitle) as string | undefined;
    }
  }

  class Comment {
    constructor(init: Record<string, unknown> = {}) {
      Object.assign(this, init);
    }
  }

  class ImageLoadingConfig {
    constructor(init: Record<string, unknown> = {}) {
      Object.assign(this, init);
    }
  }

  const performHttp = async (
    method: string,
    rawUrl: string,
    rawHeaders?: Record<string, unknown>,
    data?: unknown,
    asBytes = false
  ): Promise<{ status: number; headers: Record<string, string>; body: string | ArrayBuffer }> => {
    const emptyBody = asBytes ? new ArrayBuffer(0) : '';
    const url = normalizeVeneraRequestUrl(rawUrl);
    if (!url) {
      lastNetworkError = `无效请求地址：${String(rawUrl ?? '')}`;
      return { status: 0, headers: {}, body: emptyBody };
    }

    const cleanHeaders = sanitizeHeadersForFetch(rawHeaders);
    const hasUa = Object.keys(cleanHeaders).some((k) => k.toLowerCase() === 'user-agent');
    if (!hasUa) {
      cleanHeaders['User-Agent'] = DEFAULT_USER_AGENT;
    }

    const host = getHostnameSafe(url);
    const hasCookieHeader = Object.keys(cleanHeaders).some((k) => k.toLowerCase() === 'cookie');
    if (!hasCookieHeader && workingEnvelope.cookies) {
      const cookieStr = formatCookiesForHost(workingEnvelope.cookies, host);
      if (cookieStr) {
        cleanHeaders.Cookie = cookieStr;
      }
    }

    const upperMethod = (method || 'GET').toUpperCase();
    const body =
      upperMethod === 'GET' || upperMethod === 'HEAD'
        ? undefined
        : serializeRequestBody(data, cleanHeaders);

    const controller = new AbortController();
    const timeout = options.timeoutMs ?? 12_000;
    const timer = setTimeout(() => controller.abort(), timeout);
    const onExternalAbort = () => controller.abort();
    options.signal?.addEventListener('abort', onExternalAbort, { once: true });

    try {
      const res = await fetch(url, {
        method: upperMethod,
        headers: cleanHeaders,
        body: body as BodyInit | undefined,
        signal: controller.signal,
      });

      const resHeaders: Record<string, string> = {};
      res.headers.forEach((val, key) => {
        resHeaders[key.toLowerCase()] = val;
      });

      const setCookie = res.headers.get('set-cookie');
      if (setCookie) {
        const parsedCookies = parseSetCookieHeader(setCookie, host);
        if (parsedCookies.length > 0) {
          const nextCookies = { ...(workingEnvelope.cookies ?? {}) };
          for (const c of parsedCookies) {
            const d = c.domain || host;
            const list = [...(nextCookies[d] ?? []).filter((item) => item.name !== c.name), c];
            nextCookies[d] = list;
          }
          workingEnvelope.cookies = nextCookies;
          persistNow();
        }
      }

      if (asBytes) {
        const buf = await res.arrayBuffer();
        return { status: res.status, headers: resHeaders, body: buf };
      }

      const text = await res.text();
      return { status: res.status, headers: resHeaders, body: text };
    } catch (err) {
      // Never leak unhandled promise rejections from fire-and-forget init/background fetches
      // (e.g. copy_manga.js `refreshSearchApi()` / `refreshAppApi()`, zaimanhua `signTask()`).
      // Scripts check `if (res.status !== 200)` for foreground requests and handle status 0 cleanly.
      const msg =
        err instanceof Error && err.name === 'AbortError'
          ? '请求超时，请检查网络或在「配置」中切换域名线路'
          : err instanceof Error
            ? err.message
            : String(err ?? '网络请求失败');
      lastNetworkError = msg;
      return { status: 0, headers: {}, body: emptyBody };
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onExternalAbort);
    }
  };

  const Network = {
    fetchBytes: (
      method: string,
      url: string,
      headers?: Record<string, unknown>,
      data?: unknown
    ) => performHttp(method, url, headers, data, true),
    sendRequest: (
      method: string,
      url: string,
      headers?: Record<string, unknown>,
      data?: unknown
    ) => performHttp(method, url, headers, data, false),
    get: (url: string, headers?: Record<string, unknown>) =>
      performHttp('GET', url, headers, undefined, false),
    post: (url: string, headers?: Record<string, unknown>, data?: unknown) =>
      performHttp('POST', url, headers, data, false),
    put: (url: string, headers?: Record<string, unknown>, data?: unknown) =>
      performHttp('PUT', url, headers, data, false),
    patch: (url: string, headers?: Record<string, unknown>, data?: unknown) =>
      performHttp('PATCH', url, headers, data, false),
    delete: (url: string, headers?: Record<string, unknown>) =>
      performHttp('DELETE', url, headers, undefined, false),
    setCookies: (url: string, cookies: VeneraCookieItem[]) => {
      const host = getHostnameSafe(url);
      const nextCookies = { ...(workingEnvelope.cookies ?? {}) };
      for (const c of cookies ?? []) {
        if (!c?.name) continue;
        const domain = (c.domain || host).replace(/^\./, '').toLowerCase();
        const existing = (nextCookies[domain] ?? []).filter((item) => item.name !== c.name);
        existing.push({ name: c.name, value: String(c.value ?? ''), domain });
        nextCookies[domain] = existing;
      }
      workingEnvelope.cookies = nextCookies;
      persistNow();
    },
    getCookies: (url: string): VeneraCookieItem[] => {
      const host = getHostnameSafe(url);
      const out: VeneraCookieItem[] = [];
      for (const [d, list] of Object.entries(workingEnvelope.cookies ?? {})) {
        const cleanD = d.replace(/^\./, '').toLowerCase();
        if (host === cleanD || host.endsWith(`.${cleanD}`)) {
          out.push(...list);
        }
      }
      return out;
    },
    deleteCookies: (url: string) => {
      const host = getHostnameSafe(url);
      const nextCookies = { ...(workingEnvelope.cookies ?? {}) };
      for (const d of Object.keys(nextCookies)) {
        const cleanD = d.replace(/^\./, '').toLowerCase();
        if (host === cleanD || host.endsWith(`.${cleanD}`)) {
          delete nextCookies[d];
        }
      }
      workingEnvelope.cookies = nextCookies;
      persistNow();
    },
  };

  const veneraFetch = async (
    url: string,
    init?: { method?: string; headers?: Record<string, unknown>; body?: unknown }
  ) => {
    const res = await performHttp(
      init?.method ?? 'GET',
      url,
      init?.headers,
      init?.body,
      true
    );
    const buf = res.body as ArrayBuffer;
    return {
      ok: res.status >= 200 && res.status < 300,
      status: res.status,
      statusText: '',
      headers: res.headers,
      arrayBuffer: async () => buf,
      text: async () => decodeUtf8(buf),
      json: async () => JSON.parse(decodeUtf8(buf)),
    };
  };

  const APP = {
    version: '1.6.0',
    locale: 'zh_CN',
    platform: 'ios',
  };

  const UI = {
    showMessage: () => undefined,
    showDialog: async () => undefined,
    launchUrl: () => undefined,
    showLoading: () => 0,
    cancelLoading: () => undefined,
    showInputDialog: async () => null,
    showSelectDialog: async () => null,
  };

  class ComicSource {
    name = '';
    key = '';
    version = '';
    minAppVersion = '';
    url = '';
    settings?: RawVeneraInstance['settings'];
    translation: Record<string, Record<string, string>> = {};

    static sources: Record<string, unknown> = {};

    loadData(dataKey: string): unknown {
      const val = workingEnvelope.data?.[dataKey];
      return val !== undefined ? val : null;
    }

    loadSetting(settingKey: string): unknown {
      if (workingEnvelope.settings && settingKey in workingEnvelope.settings) {
        return workingEnvelope.settings[settingKey];
      }
      const def = this.settings?.[settingKey];
      if (!def) return undefined;
      if (def.default !== undefined) return def.default;
      if (Array.isArray(def.options) && def.options.length > 0) {
        const first = def.options[0];
        return typeof first === 'string' ? first : first?.value;
      }
      return undefined;
    }

    saveData(dataKey: string, value: unknown): void {
      workingEnvelope.data = { ...(workingEnvelope.data ?? {}), [dataKey]: value };
      persistNow();
    }

    deleteData(dataKey: string): void {
      if (workingEnvelope.data && dataKey in workingEnvelope.data) {
        const next = { ...workingEnvelope.data };
        delete next[dataKey];
        workingEnvelope.data = next;
        persistNow();
      }
    }

    get isLogged(): boolean {
      return Boolean(
        workingEnvelope.isLogged ||
          workingEnvelope.data?.token ||
          workingEnvelope.data?.account
      );
    }

    translate(key: string): string {
      return (
        this.translation?.[APP.locale]?.[key] ??
        this.translation?.['zh_Hans']?.[key] ??
        this.translation?.['zh_CN']?.[key] ??
        key
      );
    }

    init(): void {
      // Optional override in subclass
    }
  }

  const classMatch = /\bclass\s+([A-Za-z_$][\w$]*)\s+extends\s+ComicSource\b/.exec(
    workingEnvelope.code
  );
  if (!classMatch) {
    throw new Error('未在脚本中找到继承自 ComicSource 的 Venera 漫画源类');
  }
  const className = classMatch[1];

  const noopConsole = {
    log: () => undefined,
    warn: () => undefined,
    error: () => undefined,
  };

  const computeFn = async (fnCode: string, ...args: unknown[]) => {
    const fn = new Function(`'use strict';\nreturn (${fnCode});`)() as (...a: unknown[]) => unknown;
    return fn(...args);
  };

  const factory = new Function(
    'ComicSource',
    'Comic',
    'ComicDetails',
    'Comment',
    'ImageLoadingConfig',
    'Cookie',
    'HtmlDocument',
    'HtmlElement',
    'HtmlNode',
    'Convert',
    'Network',
    'fetch',
    'UI',
    'APP',
    'createUuid',
    'randomInt',
    'randomDouble',
    'log',
    'console',
    'setClipboard',
    'getClipboard',
    'compute',
    'appVersion',
    `'use strict';\n${workingEnvelope.code}\nreturn new ${className}();`
  );

  const instance = factory(
    ComicSource,
    Comic,
    ComicDetails,
    Comment,
    ImageLoadingConfig,
    Cookie,
    VeneraHtmlDocument,
    VeneraHtmlElement,
    VeneraHtmlNode,
    VeneraConvert,
    Network,
    veneraFetch,
    UI,
    APP,
    createUuid,
    randomInt,
    randomDouble,
    () => undefined,
    noopConsole,
    async () => undefined,
    async () => '',
    computeFn,
    '1.6.0'
  ) as RawVeneraInstance;

  if (!options.skipInit) {
    try {
      const initRet = instance.init?.();
      if (initRet && typeof (initRet as Promise<unknown>).catch === 'function') {
        void (initRet as Promise<unknown>).catch(() => undefined);
      }
    } catch {
      // Some sources run optional init checks that shouldn't block instantiation
    }
  }

  return {
    instance,
    envelope: workingEnvelope,
    getSerializedEnvelope: () => JSON.stringify(workingEnvelope),
    getLastNetworkError: () => lastNetworkError,
  };
}

/**
 * Parses a Venera `.js` comic source script and converts it into a BookSourceRecord
 * ready to be stored in SQLite `book_sources`.
 */
export function buildVeneraBookSourceRecord(
  code: string,
  options: {
    groupName: string;
    sourceUrl?: string;
    fallbackName?: string;
    fallbackKey?: string;
    fallbackVersion?: string;
    existingRawJson?: string;
  }
): BookSourceRecord {
  const existingEnv = options.existingRawJson
    ? parseVeneraSourceEnvelope({ rawJson: options.existingRawJson })
    : null;

  const tempEnvelope: VeneraStoredSourceEnvelope = {
    __easyreadFormat: 'venera',
    key: options.fallbackKey || 'venera_comic',
    name: options.fallbackName || 'Venera 漫画源',
    version: options.fallbackVersion || '1.0.0',
    url: options.sourceUrl || '',
    code,
    settings: existingEnv?.settings,
    data: existingEnv?.data,
    cookies: existingEnv?.cookies,
    isLogged: existingEnv?.isLogged,
  };

  const { instance } = createVeneraInstance(tempEnvelope, '', { persist: false, skipInit: true });
  const key = (instance.key || options.fallbackKey || 'venera_comic').trim();
  const name = (instance.name || options.fallbackName || key).trim();
  const version = (instance.version || options.fallbackVersion || '1.0.0').trim();
  const url = (options.sourceUrl || instance.url || `venera://${key}`).trim();

  const finalEnvelope: VeneraStoredSourceEnvelope = {
    ...tempEnvelope,
    key,
    name,
    version,
    url,
  };

  const hasLogin = typeof instance.account?.login === 'function';
  const summaryParts = ['Venera JS', `v${version}`];
  if (hasLogin) summaryParts.push('支持登录');

  return {
    id: stableVeneraSourceId(key),
    name,
    url,
    groupName: options.groupName.trim() || 'Venera 漫画源',
    bookType: 'comic',
    enabled: true,
    latencyMs: null,
    ruleSummary: summaryParts.join(' · '),
    rawJson: JSON.stringify(finalEnvelope),
    updatedAt: Date.now(),
  };
}

function resolveDefaultSearchOptions(instance: RawVeneraInstance): string[] {
  const list = instance.search?.optionList;
  if (!Array.isArray(list) || list.length === 0) return [];
  return list.map((opt) => {
    if (typeof opt?.default === 'string') return opt.default;
    const first = Array.isArray(opt?.options) ? opt.options[0] : '';
    if (typeof first !== 'string') return '';
    const dashIdx = first.indexOf('-');
    return dashIdx >= 0 ? first.slice(0, dashIdx) : first;
  });
}

export function encodeVeneraComicUrl(comicId: string): string {
  return `${VENERA_COMIC_URL_PREFIX}${encodeURIComponent(comicId)}`;
}

export function decodeVeneraComicUrl(bookUrl: string): string {
  if (bookUrl.startsWith(VENERA_COMIC_URL_PREFIX)) {
    return decodeURIComponent(bookUrl.slice(VENERA_COMIC_URL_PREFIX.length));
  }
  return bookUrl;
}

export function encodeVeneraEpUrl(comicId: string, epId: string | null): string {
  return `${VENERA_EP_URL_PREFIX}${encodeURIComponent(comicId)}/${epId ? encodeURIComponent(epId) : ''}`;
}

export function decodeVeneraEpUrl(epUrl: string): { comicId: string; epId: string | null } {
  if (!epUrl.startsWith(VENERA_EP_URL_PREFIX)) {
    return { comicId: epUrl, epId: null };
  }
  const rest = epUrl.slice(VENERA_EP_URL_PREFIX.length);
  const slashIdx = rest.indexOf('/');
  if (slashIdx < 0) {
    return { comicId: decodeURIComponent(rest), epId: null };
  }
  const comicId = decodeURIComponent(rest.slice(0, slashIdx));
  const rawEp = rest.slice(slashIdx + 1);
  return { comicId, epId: rawEp ? decodeURIComponent(rawEp) : null };
}

function flattenVeneraChapters(comicId: string, chapters: RawVeneraComicDetails['chapters']): TocEntry[] {
  const entries: TocEntry[] = [];
  if (!chapters) {
    return [{ title: '全一话', url: encodeVeneraEpUrl(comicId, null) }];
  }

  const pushEntry = (epId: string, title: string, groupPrefix = '') => {
    const cleanTitle = `${groupPrefix}${String(title ?? '').trim() || epId}`.trim();
    entries.push({
      title: cleanTitle,
      url: encodeVeneraEpUrl(comicId, epId),
    });
  };

  const rawEntries: [string, unknown][] =
    chapters instanceof Map ? Array.from(chapters.entries()) : Object.entries(chapters);

  if (rawEntries.length === 0) {
    return [{ title: '全一话', url: encodeVeneraEpUrl(comicId, null) }];
  }

  // Detect multi-group structure (`Map<groupName, Map<epId, epTitle>>`)
  const isGrouped = rawEntries.some(
    ([, val]) => val instanceof Map || (val !== null && typeof val === 'object')
  );

  if (isGrouped) {
    const showGroupPrefix = rawEntries.length > 1;
    for (const [groupName, sub] of rawEntries) {
      if (!sub) continue;
      const subEntries: [string, unknown][] =
        sub instanceof Map
          ? Array.from(sub.entries())
          : typeof sub === 'object'
            ? Object.entries(sub as Record<string, unknown>)
            : [];
      const prefix = showGroupPrefix ? `[${groupName}] ` : '';
      for (const [epId, epTitle] of subEntries) {
        pushEntry(String(epId), String(epTitle ?? ''), prefix);
      }
    }
  } else {
    for (const [epId, epTitle] of rawEntries) {
      pushEntry(String(epId), String(epTitle ?? ''));
    }
  }

  return entries.length > 0
    ? normalizeTocChapters(entries)
    : [{ title: '全一话', url: encodeVeneraEpUrl(comicId, null) }];
}

function extractTagsSummary(tags: RawVeneraComicDetails['tags']): string {
  if (!tags) return '';
  const all: string[] = [];
  const entries = tags instanceof Map ? Array.from(tags.entries()) : Object.entries(tags);
  for (const [, vals] of entries) {
    if (Array.isArray(vals)) {
      for (const v of vals) {
        if (all.length >= 4) break;
        if (v) all.push(String(v));
      }
    }
  }
  return all.join(' · ');
}

export async function searchWithVeneraSource(
  record: BookSourceRecord,
  keyword: string,
  page = 1,
  options: { timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<{ items: SearchBookCandidate[]; latencyMs: number; status: number }> {
  const envelope = parseVeneraSourceEnvelope(record);
  if (!envelope) return { items: [], latencyMs: 0, status: 0 };

  const start = Date.now();
  const handle = createVeneraInstance(envelope, record.id, {
    timeoutMs: options.timeoutMs ?? 8000,
    signal: options.signal,
  });
  const { instance } = handle;

  if (typeof instance.search?.load !== 'function') {
    return { items: [], latencyMs: Date.now() - start, status: 0 };
  }

  const defaultOpts = resolveDefaultSearchOptions(instance);
  let res: { comics?: RawVeneraComic[]; maxPage?: number };
  try {
    res = await instance.search.load(keyword, defaultOpts, page);
  } catch (err) {
    const netErr = handle.getLastNetworkError();
    const rawMsg = err instanceof Error ? err.message : String(err ?? '');
    if (netErr && /status\s*(?:code)?:?\s*0\b/i.test(rawMsg)) {
      throw new Error(`网络请求失败（${netErr}）`);
    }
    throw err instanceof Error ? err : new Error(rawMsg || '搜索失败');
  }
  const comics = Array.isArray(res?.comics) ? res.comics : [];
  const latencyMs = Math.max(1, Date.now() - start);

  const items: SearchBookCandidate[] = [];
  for (const c of comics) {
    const id = c?.id != null ? String(c.id).trim() : '';
    const title = typeof c?.title === 'string' ? c.title.trim() : '';
    if (!id || !title) continue;

    let coverUrl: string | null = typeof c.cover === 'string' && c.cover.trim() ? c.cover.trim() : null;
    if (coverUrl && typeof instance.comic?.onThumbnailLoad === 'function') {
      try {
        const cfg = await instance.comic.onThumbnailLoad(coverUrl);
        if (cfg?.url) coverUrl = cfg.url;
      } catch {
        // Keep original cover URL
      }
    }

    const author =
      (typeof c.subtitle === 'string' && c.subtitle.trim()) ||
      (typeof c.subTitle === 'string' && c.subTitle.trim()) ||
      '未知作者';
    const kind = Array.isArray(c.tags) ? c.tags.slice(0, 3).join(' · ') : '';

    items.push({
      sourceId: record.id,
      sourceName: record.name,
      bookType: 'comic',
      title,
      author,
      bookUrl: encodeVeneraComicUrl(id),
      coverUrl,
      intro: typeof c.description === 'string' ? c.description.trim() : '',
      latestChapter: '',
      kind,
      latencyMs,
    });
  }

  return { items, latencyMs, status: 200 };
}

export async function fetchVeneraBookInfoAndToc(
  record: BookSourceRecord,
  bookUrl: string
): Promise<{
  tocUrl: string;
  intro?: string;
  coverUrl?: string | null;
  latestChapter?: string;
  chapters: TocEntry[];
}> {
  const envelope = parseVeneraSourceEnvelope(record);
  if (!envelope) throw new Error('无效的 Venera 漫画源数据');

  const handle = createVeneraInstance(envelope, record.id, { timeoutMs: 14_000 });
  const { instance } = handle;
  if (typeof instance.comic?.loadInfo !== 'function') {
    throw new Error(`漫画源「${record.name}」未实现详情/目录接口`);
  }

  const comicId = decodeVeneraComicUrl(bookUrl);
  let details: RawVeneraComicDetails;
  try {
    details = await instance.comic.loadInfo(comicId);
  } catch (err) {
    const netErr = handle.getLastNetworkError();
    const rawMsg = err instanceof Error ? err.message : String(err ?? '');
    if (netErr && /status\s*(?:code)?:?\s*0\b/i.test(rawMsg)) {
      throw new Error(`无法连接漫画源（${netErr}）`);
    }
    throw err instanceof Error ? err : new Error(rawMsg || '加载目录失败');
  }
  const chapters = flattenVeneraChapters(comicId, details?.chapters);

  let coverUrl: string | null =
    typeof details?.cover === 'string' && details.cover.trim() ? details.cover.trim() : null;
  if (coverUrl && typeof instance.comic?.onThumbnailLoad === 'function') {
    try {
      const cfg = await instance.comic.onThumbnailLoad(coverUrl);
      if (cfg?.url) coverUrl = cfg.url;
    } catch {
      // Ignore thumbnail hook error
    }
  }

  const tagsSummary = extractTagsSummary(details?.tags);
  const desc = typeof details?.description === 'string' ? details.description.trim() : '';
  const intro = [tagsSummary, desc].filter(Boolean).join('\n');

  return {
    tocUrl: bookUrl,
    intro: intro || undefined,
    coverUrl,
    latestChapter: chapters[chapters.length - 1]?.title,
    chapters,
  };
}

export async function fetchVeneraChapterImages(
  record: BookSourceRecord,
  chapterUrl: string
): Promise<{ images: string[]; headers?: Record<string, string> }> {
  const envelope = parseVeneraSourceEnvelope(record);
  if (!envelope) throw new Error('无效的 Venera 漫画源数据');

  const handle = createVeneraInstance(envelope, record.id, { timeoutMs: 14_000 });
  const { instance } = handle;
  if (typeof instance.comic?.loadEp !== 'function') {
    throw new Error(`漫画源「${record.name}」未实现章节图片加载接口`);
  }

  const { comicId, epId } = decodeVeneraEpUrl(chapterUrl);
  let res: { images?: string[] } | string[];
  try {
    res = await instance.comic.loadEp(comicId, epId);
  } catch (err) {
    const netErr = handle.getLastNetworkError();
    const rawMsg = err instanceof Error ? err.message : String(err ?? '');
    if (netErr && /status\s*(?:code)?:?\s*0\b/i.test(rawMsg)) {
      throw new Error(`无法加载章节图片（${netErr}）`);
    }
    throw err instanceof Error ? err : new Error(rawMsg || '加载章节图片失败');
  }
  const rawImages = Array.isArray(res) ? res : Array.isArray(res?.images) ? res.images : [];
  if (rawImages.length === 0) {
    throw new Error('该章节未解析出漫画图片（部分源可能需要先在「书源」页登录账号）');
  }

  const resolvedImages: string[] = [];
  let sharedHeaders: Record<string, string> | undefined;
  const onImageLoad = instance.comic?.onImageLoad;

  for (let i = 0; i < rawImages.length; i++) {
    const rawUrl = String(rawImages[i] ?? '').trim();
    if (!rawUrl) continue;
    let finalUrl = rawUrl;
    if (typeof onImageLoad === 'function') {
      try {
        const cfg = await onImageLoad(rawUrl, comicId, epId);
        if (cfg?.url && typeof cfg.url === 'string') {
          finalUrl = cfg.url.trim();
        }
        if (i === 0 && cfg?.headers && typeof cfg.headers === 'object') {
          sharedHeaders = sanitizeHeadersForFetch(cfg.headers);
        }
        if (typeof cfg?.modifyImage === 'string') {
          const rows = extractJmScrambleRowsFromModifyScript(cfg.modifyImage);
          if (rows > 1) {
            finalUrl = attachJmScrambleTag(finalUrl, rows);
          }
        }
      } catch {
        // Keep original image URL if hook fails
      }
    }
    if (/^https?:\/\//i.test(finalUrl)) {
      resolvedImages.push(finalUrl);
    }
  }

  if (resolvedImages.length === 0) {
    throw new Error('未解析出有效的漫画图片链接');
  }

  return { images: resolvedImages, headers: sharedHeaders };
}

export async function checkVeneraSourceConnectivity(
  record: BookSourceRecord,
  timeoutMs = 8000
): Promise<{ sourceId: string; reachable: boolean; latencyMs: number; status: number }> {
  const start = Date.now();
  try {
    const res = await searchWithVeneraSource(record, '海贼王', 1, { timeoutMs });
    return {
      sourceId: record.id,
      reachable: true,
      latencyMs: Math.max(1, res.latencyMs || Date.now() - start),
      status: 200,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err ?? '');
    // If a login-required source (e.g. Picacg) responds with 401/login error, the endpoint IS reachable!
    if (/401|login|登录|token|unauthorized/i.test(msg)) {
      return {
        sourceId: record.id,
        reachable: true,
        latencyMs: Math.max(1, Date.now() - start),
        status: 401,
      };
    }
    return { sourceId: record.id, reachable: false, latencyMs: -1, status: 0 };
  }
}

export function inspectVeneraSourceCapabilities(
  record: BookSourceRecord
): VeneraSourceCapabilities | null {
  const envelope = parseVeneraSourceEnvelope(record);
  if (!envelope) return null;

  const { instance } = createVeneraInstance(envelope, record.id, { persist: false, skipInit: true });
  const settings: VeneraSettingField[] = [];

  if (instance.settings && typeof instance.settings === 'object') {
    for (const [key, def] of Object.entries(instance.settings)) {
      if (!def || typeof def !== 'object') continue;
      const rawType = (def.type ?? '').toLowerCase();
      if (rawType !== 'select' && rawType !== 'switch' && rawType !== 'input') continue;

      const options: VeneraSettingOption[] | undefined = Array.isArray(def.options)
        ? def.options.map((opt) =>
            typeof opt === 'string'
              ? { value: opt, text: opt }
              : { value: String(opt.value ?? ''), text: String(opt.text ?? opt.value ?? '') }
          )
        : undefined;

      const defaultValue =
        def.default !== undefined
          ? def.default
          : rawType === 'switch'
            ? false
            : options?.[0]?.value ?? '';

      const currentValue =
        envelope.settings && key in envelope.settings ? envelope.settings[key] : defaultValue;

      settings.push({
        key,
        title: typeof def.title === 'string' && def.title.trim() ? def.title.trim() : key,
        type: rawType,
        options,
        value: currentValue,
        defaultValue,
      });
    }
  }

  const savedAccount = envelope.data?.account;
  const username =
    Array.isArray(savedAccount) && typeof savedAccount[0] === 'string'
      ? savedAccount[0]
      : undefined;

  return {
    key: envelope.key,
    name: envelope.name,
    version: envelope.version,
    hasLogin: typeof instance.account?.login === 'function',
    isLogged: Boolean(envelope.isLogged || envelope.data?.token || username),
    username,
    settings,
  };
}

export async function loginVeneraSource(
  record: BookSourceRecord,
  account: string,
  password: string
): Promise<string> {
  const envelope = parseVeneraSourceEnvelope(record);
  if (!envelope) throw new Error('该书源不是 Venera 漫画源');

  const handle = createVeneraInstance(envelope, record.id, {
    timeoutMs: 15_000,
    persist: false,
    skipInit: true,
  });
  if (typeof handle.instance.account?.login !== 'function') {
    throw new Error('该漫画源不需要账号登录');
  }

  try {
    await handle.instance.account.login(account.trim(), password);
  } catch (err) {
    const netErr = handle.getLastNetworkError();
    const rawMsg = err instanceof Error ? err.message : String(err ?? '');
    if (netErr && /status\s*(?:code)?:?\s*0\b/i.test(rawMsg)) {
      throw new Error(`登录请求无法到达服务器（${netErr}）`);
    }
    throw err instanceof Error ? err : new Error(rawMsg || '登录失败');
  }
  // Persist credentials for Venera's `reLogin()` flow (e.g. Picacg token expiry auto-refresh)
  handle.envelope.data = {
    ...(handle.envelope.data ?? {}),
    account: [account.trim(), password],
  };
  handle.envelope.isLogged = true;
  return handle.getSerializedEnvelope();
}

export async function logoutVeneraSource(record: BookSourceRecord): Promise<string> {
  const envelope = parseVeneraSourceEnvelope(record);
  if (!envelope) throw new Error('该书源不是 Venera 漫画源');

  const handle = createVeneraInstance(envelope, record.id, { persist: false, skipInit: true });
  try {
    handle.instance.account?.logout?.();
  } catch {
    // Ignore optional logout hook errors
  }
  const nextData = { ...(handle.envelope.data ?? {}) };
  delete nextData.account;
  delete nextData.token;
  handle.envelope.data = nextData;
  handle.envelope.cookies = {};
  handle.envelope.isLogged = false;
  return handle.getSerializedEnvelope();
}

export function updateVeneraSourceSettings(
  record: BookSourceRecord,
  nextSettings: Record<string, unknown>
): string {
  const envelope = parseVeneraSourceEnvelope(record);
  if (!envelope) throw new Error('该书源不是 Venera 漫画源');

  const updated: VeneraStoredSourceEnvelope = {
    ...envelope,
    settings: {
      ...(envelope.settings ?? {}),
      ...nextSettings,
    },
  };
  return JSON.stringify(updated);
}

const VENERA_RANK_TITLE_RE = /(?:排行|榜单|榜$|榜\b|人气|热门|热销|推荐|收藏|TOP|Top|Rank|Hot)/i;

function parseVeneraOptionChoice(raw: string): { value: string; label: string } {
  const str = String(raw ?? '').trim();
  const dashIdx = str.indexOf('-');
  if (dashIdx > 0 && dashIdx < str.length - 1) {
    return {
      value: str.slice(0, dashIdx).trim(),
      label: str.slice(dashIdx + 1).trim(),
    };
  }
  return { value: str, label: str };
}

async function normalizeVeneraComicList(
  record: BookSourceRecord,
  instance: RawVeneraInstance,
  rawComics: unknown,
  latencyMs: number
): Promise<DiscoverBookItem[]> {
  if (!Array.isArray(rawComics)) return [];
  const items: DiscoverBookItem[] = [];
  const seen = new Set<string>();

  for (const raw of rawComics) {
    const c = raw as RawVeneraComic;
    const id = c?.id != null ? String(c.id).trim() : '';
    const title = typeof c?.title === 'string' ? c.title.trim() : '';
    if (!id || !title) continue;
    if (seen.has(id)) continue;
    seen.add(id);

    let coverUrl: string | null =
      typeof c.cover === 'string' && c.cover.trim() ? c.cover.trim() : null;
    if (coverUrl && typeof instance.comic?.onThumbnailLoad === 'function') {
      try {
        const cfg = await instance.comic.onThumbnailLoad(coverUrl);
        if (cfg?.url) coverUrl = cfg.url;
      } catch {
        // Keep original cover URL
      }
    }

    const author =
      (typeof c.subtitle === 'string' && c.subtitle.trim()) ||
      (typeof c.subTitle === 'string' && c.subTitle.trim()) ||
      '未知作者';
    const kind = Array.isArray(c.tags) ? c.tags.slice(0, 3).join(' · ') : '';

    items.push({
      sourceId: record.id,
      sourceName: record.name,
      bookType: 'comic',
      title,
      author,
      bookUrl: encodeVeneraComicUrl(id),
      coverUrl,
      intro: typeof c.description === 'string' ? c.description.trim() : '',
      latestChapter: '',
      kind,
      latencyMs,
    });
  }

  return items;
}

export function inspectVeneraDiscoverCapabilities(
  record: BookSourceRecord
): DiscoverCapabilities | null {
  const envelope = parseVeneraSourceEnvelope(record);
  if (!envelope) return null;

  let instance: RawVeneraInstance;
  try {
    const handle = createVeneraInstance(envelope, record.id, { persist: false, skipInit: true });
    instance = handle.instance;
  } catch {
    return null;
  }

  const featuredEntries: DiscoverEntry[] = [];
  const rankEntries: DiscoverEntry[] = [];
  const categoryGroups: DiscoverCategoryGroup[] = [];
  const categoryOptions: DiscoverOptionGroup[] = [];

  if (Array.isArray(instance.explore)) {
    instance.explore.forEach((exp, idx) => {
      if (!exp || typeof exp.load !== 'function') return;
      const title = (typeof exp.title === 'string' && exp.title.trim()) || `精选 ${idx + 1}`;
      const entry: DiscoverEntry = {
        id: `venera:explore:${record.id}:${idx}`,
        title,
        kind: 'venera_explore',
        veneraExploreIndex: idx,
      };
      featuredEntries.push(entry);
      if (VENERA_RANK_TITLE_RE.test(title)) {
        rankEntries.push(entry);
      }
    });
  }

  if (
    instance.categoryComics?.ranking &&
    typeof instance.categoryComics.ranking.load === 'function'
  ) {
    const opts = Array.isArray(instance.categoryComics.ranking.options)
      ? instance.categoryComics.ranking.options
      : ['default-人气榜'];
    opts.forEach((rawOpt, idx) => {
      const choice = parseVeneraOptionChoice(rawOpt);
      rankEntries.push({
        id: `venera:ranking:${record.id}:${idx}:${choice.value}`,
        title: choice.label || `排行 ${idx + 1}`,
        kind: 'venera_ranking',
        veneraRankingOption: choice.value,
      });
    });
  }

  let hasDynamicCategories = false;
  if (
    instance.category &&
    Array.isArray(instance.category.parts) &&
    typeof instance.categoryComics?.load === 'function'
  ) {
    instance.category.parts.forEach((part, pIdx) => {
      if (!part) return;
      // Only include category-browsable parts (skip search-only tags if itemType === 'search')
      if (part.itemType === 'search') return;
      if (part.type === 'dynamic' && typeof part.loader === 'function') {
        hasDynamicCategories = true;
      }
      if (!Array.isArray(part.categories) || part.categories.length === 0) return;
      const partName = (typeof part.name === 'string' && part.name.trim()) || `分类 ${pIdx + 1}`;
      const params = Array.isArray(part.categoryParams) ? part.categoryParams : [];
      const entries: DiscoverEntry[] = part.categories
        .map((cat, cIdx) => {
          const catName = String(cat ?? '').trim();
          if (!catName) return null;
          const param = params[cIdx] != null ? String(params[cIdx]) : null;
          return {
            id: `venera:cat:${record.id}:${pIdx}:${cIdx}:${catName}`,
            title: catName,
            kind: 'venera_category' as const,
            veneraCategory: catName,
            veneraParam: param,
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null);

      if (entries.length > 0) {
        categoryGroups.push({ title: partName, entries });
      }
    });
  }

  if (Array.isArray(instance.categoryComics?.optionList)) {
    instance.categoryComics.optionList.forEach((optGroup, gIdx) => {
      if (!optGroup || !Array.isArray(optGroup.options) || optGroup.options.length === 0) return;
      const choices = optGroup.options
        .map(parseVeneraOptionChoice)
        .filter((c) => c.label.length > 0);
      if (choices.length > 0) {
        categoryOptions.push({
          id: `opt:${gIdx}`,
          options: choices,
          defaultValue: choices[0].value,
          ...(Array.isArray(optGroup.showWhen) ? { showWhen: optGroup.showWhen } : {}),
          ...(Array.isArray(optGroup.notShowWhen) ? { notShowWhen: optGroup.notShowWhen } : {}),
        });
      }
    });
  }

  // Fallback for rank tab: if source has explore pages but none matched ranking keywords, surface explore pages
  const effectiveRanks = rankEntries.length > 0 ? rankEntries : featuredEntries;
  const hasAny =
    featuredEntries.length > 0 ||
    effectiveRanks.length > 0 ||
    categoryGroups.length > 0 ||
    hasDynamicCategories;
  if (!hasAny) return null;

  const catCount = categoryGroups.reduce((sum, g) => sum + g.entries.length, 0);
  const summaryParts: string[] = [];
  if (featuredEntries.length > 0) summaryParts.push(`${featuredEntries.length} 精选`);
  if (rankEntries.length > 0) summaryParts.push(`${rankEntries.length} 榜单`);
  if (catCount > 0) summaryParts.push(`${catCount} 分类`);
  else if (hasDynamicCategories) summaryParts.push('动态分类');

  return {
    sourceId: record.id,
    sourceName: record.name,
    bookType: 'comic',
    engine: 'venera',
    featuredEntries,
    rankEntries: effectiveRanks,
    categoryGroups,
    categoryOptions,
    summary: summaryParts.join(' · ') || '支持发现浏览',
    hasDynamicCategories,
    hasAny: true,
  };
}

/**
 * Live-fetches dynamic category parts (`part.type === 'dynamic'` with async `part.loader()`)
 * from a Venera comic source so every source's real site categories can be browsed directly.
 */
export async function fetchVeneraDynamicCategories(
  record: BookSourceRecord,
  options: { timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<DiscoverCategoryGroup[]> {
  const envelope = parseVeneraSourceEnvelope(record);
  if (!envelope) return [];

  const handle = createVeneraInstance(envelope, record.id, {
    timeoutMs: options.timeoutMs ?? 8000,
    signal: options.signal,
    persist: false,
  });

  const parts = handle.instance.category?.parts;
  if (!Array.isArray(parts) || typeof handle.instance.categoryComics?.load !== 'function') {
    return [];
  }

  const groups: DiscoverCategoryGroup[] = [];
  for (let pIdx = 0; pIdx < parts.length; pIdx++) {
    const part = parts[pIdx];
    if (!part || part.itemType === 'search') continue;
    if (part.type !== 'dynamic' || typeof part.loader !== 'function') continue;
    if (options.signal?.aborted) break;

    const partName = (typeof part.name === 'string' && part.name.trim()) || `动态分类 ${pIdx + 1}`;
    try {
      const rawRes = await part.loader();
      const entries: DiscoverEntry[] = [];

      const pushEntry = (title: string, param: string | null, idx: number) => {
        const cleanTitle = title.trim();
        if (!cleanTitle) return;
        entries.push({
          id: `venera:dcat:${record.id}:${pIdx}:${idx}:${cleanTitle}`,
          title: cleanTitle,
          kind: 'venera_category',
          veneraCategory: cleanTitle,
          veneraParam: param,
        });
      };

      if (Array.isArray(rawRes)) {
        rawRes.forEach((item, idx) => {
          if (typeof item === 'string') {
            pushEntry(item, null, idx);
          } else if (item && typeof item === 'object') {
            const obj = item as Record<string, unknown>;
            const label = String(obj.label ?? obj.title ?? obj.name ?? '').trim();
            const rawParam = obj.param ?? obj.target ?? obj.value ?? obj.id;
            const param =
              rawParam != null && typeof rawParam !== 'object' ? String(rawParam) : null;
            pushEntry(label, param, idx);
          }
        });
      } else if (rawRes && typeof rawRes === 'object') {
        const obj = rawRes as Record<string, unknown>;
        const cats = Array.isArray(obj.categories) ? obj.categories : [];
        const params = Array.isArray(obj.categoryParams) ? obj.categoryParams : [];
        cats.forEach((cat, idx) => {
          const param = params[idx] != null ? String(params[idx]) : null;
          pushEntry(String(cat ?? ''), param, idx);
        });
      }

      if (entries.length > 0) {
        groups.push({ title: partName, entries });
      }
    } catch {
      // Skip individual failing dynamic loader so static groups still work
    }
  }

  return groups;
}

export async function fetchVeneraExplorePage(
  record: BookSourceRecord,
  exploreIndex: number,
  page = 1,
  options: { timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<DiscoverFeedResult> {
  const envelope = parseVeneraSourceEnvelope(record);
  if (!envelope) throw new Error('无效的 Venera 漫画源');

  const start = Date.now();
  const handle = createVeneraInstance(envelope, record.id, {
    timeoutMs: options.timeoutMs ?? 12_000,
    signal: options.signal,
  });
  const { instance } = handle;
  const exp = Array.isArray(instance.explore) ? instance.explore[exploreIndex] : null;
  if (!exp || typeof exp.load !== 'function') {
    throw new Error(`漫画源「${record.name}」未提供该精选页面`);
  }

  let rawResult: unknown;
  try {
    rawResult = await exp.load(page);
  } catch (err) {
    const netErr = handle.getLastNetworkError();
    const rawMsg = err instanceof Error ? err.message : String(err ?? '');
    if (netErr && /status\s*(?:code)?:?\s*0\b/i.test(rawMsg)) {
      throw new Error(`网络请求失败（${netErr}）`);
    }
    throw err instanceof Error ? err : new Error(rawMsg || '加载精选失败');
  }

  const latencyMs = Math.max(1, Date.now() - start);
  const sections: DiscoverSection[] = [];
  let flatItems: DiscoverBookItem[] = [];
  let hasMore = false;
  let maxPage: number | undefined;

  // Shape 1: multiPageComicList -> { comics: [...], maxPage }
  if (
    rawResult &&
    typeof rawResult === 'object' &&
    !Array.isArray(rawResult) &&
    !(rawResult instanceof Map) &&
    Array.isArray((rawResult as { comics?: unknown }).comics)
  ) {
    const obj = rawResult as { comics: unknown[]; maxPage?: number };
    flatItems = await normalizeVeneraComicList(record, instance, obj.comics, latencyMs);
    maxPage = typeof obj.maxPage === 'number' && obj.maxPage > 0 ? obj.maxPage : undefined;
    hasMore = maxPage != null ? page < maxPage : flatItems.length >= 8;
    return { items: flatItems, hasMore, maxPage, latencyMs };
  }

  // Shape 2: multiPartPage -> [{ title, comics: [...] }, ...]
  if (Array.isArray(rawResult)) {
    for (let i = 0; i < rawResult.length; i++) {
      const part = rawResult[i] as { title?: string; comics?: unknown[] } | null;
      if (!part || !Array.isArray(part.comics)) continue;
      const partItems = await normalizeVeneraComicList(record, instance, part.comics, latencyMs);
      if (partItems.length > 0) {
        sections.push({
          id: `sec:${exploreIndex}:${i}`,
          title: (typeof part.title === 'string' && part.title.trim()) || `推荐 ${i + 1}`,
          items: partItems,
        });
        flatItems.push(...partItems);
      }
    }
    return { sections, items: flatItems, hasMore: false, latencyMs };
  }

  // Shape 3: singlePageWithMultiPart -> Map<string, Comic[]> or Record<string, Comic[]>
  const entries: [string, unknown][] =
    rawResult instanceof Map
      ? Array.from(rawResult.entries()).map(([k, v]) => [String(k), v])
      : rawResult && typeof rawResult === 'object'
        ? Object.entries(rawResult as Record<string, unknown>)
        : [];

  for (let i = 0; i < entries.length; i++) {
    const [secTitle, val] = entries[i];
    if (!Array.isArray(val)) continue;
    const partItems = await normalizeVeneraComicList(record, instance, val, latencyMs);
    if (partItems.length > 0) {
      sections.push({
        id: `sec:${exploreIndex}:${i}:${secTitle}`,
        title: secTitle.trim() || `推荐 ${i + 1}`,
        items: partItems,
      });
      flatItems.push(...partItems);
    }
  }

  return { sections: sections.length > 0 ? sections : undefined, items: flatItems, hasMore, latencyMs };
}

export async function fetchVeneraCategoryComics(
  record: BookSourceRecord,
  category: string,
  param: string | null,
  filterOptions: string[],
  page = 1,
  options: { timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<DiscoverFeedResult> {
  const envelope = parseVeneraSourceEnvelope(record);
  if (!envelope) throw new Error('无效的 Venera 漫画源');

  const start = Date.now();
  const handle = createVeneraInstance(envelope, record.id, {
    timeoutMs: options.timeoutMs ?? 12_000,
    signal: options.signal,
  });
  const { instance } = handle;
  if (typeof instance.categoryComics?.load !== 'function') {
    throw new Error(`漫画源「${record.name}」未提供分类浏览接口`);
  }

  const defaultOpts = Array.isArray(instance.categoryComics.optionList)
    ? instance.categoryComics.optionList.map((g) => {
        const first = g?.options?.[0];
        return first ? parseVeneraOptionChoice(first).value : '';
      })
    : [];
  const effectiveOpts =
    filterOptions.length > 0 ? filterOptions : defaultOpts;

  let res: { comics?: RawVeneraComic[]; maxPage?: number };
  try {
    res = await instance.categoryComics.load(category, param, effectiveOpts, page);
  } catch (err) {
    const netErr = handle.getLastNetworkError();
    const rawMsg = err instanceof Error ? err.message : String(err ?? '');
    if (netErr && /status\s*(?:code)?:?\s*0\b/i.test(rawMsg)) {
      throw new Error(`网络请求失败（${netErr}）`);
    }
    throw err instanceof Error ? err : new Error(rawMsg || '加载分类失败');
  }

  const latencyMs = Math.max(1, Date.now() - start);
  const items = await normalizeVeneraComicList(record, instance, res?.comics, latencyMs);
  const maxPage = typeof res?.maxPage === 'number' && res.maxPage > 0 ? res.maxPage : undefined;
  const hasMore = maxPage != null ? page < maxPage : items.length >= 8;
  return { items, hasMore, maxPage, latencyMs };
}

export async function fetchVeneraRankingPage(
  record: BookSourceRecord,
  rankingOption: string,
  page = 1,
  options: { timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<DiscoverFeedResult> {
  const envelope = parseVeneraSourceEnvelope(record);
  if (!envelope) throw new Error('无效的 Venera 漫画源');

  const start = Date.now();
  const handle = createVeneraInstance(envelope, record.id, {
    timeoutMs: options.timeoutMs ?? 12_000,
    signal: options.signal,
  });
  const { instance } = handle;
  if (typeof instance.categoryComics?.ranking?.load !== 'function') {
    throw new Error(`漫画源「${record.name}」未提供独立排行榜接口`);
  }

  let res: { comics?: RawVeneraComic[]; maxPage?: number };
  try {
    res = await instance.categoryComics.ranking.load(rankingOption, page);
  } catch (err) {
    const netErr = handle.getLastNetworkError();
    const rawMsg = err instanceof Error ? err.message : String(err ?? '');
    if (netErr && /status\s*(?:code)?:?\s*0\b/i.test(rawMsg)) {
      throw new Error(`网络请求失败（${netErr}）`);
    }
    throw err instanceof Error ? err : new Error(rawMsg || '加载排行榜失败');
  }

  const latencyMs = Math.max(1, Date.now() - start);
  const items = await normalizeVeneraComicList(record, instance, res?.comics, latencyMs);
  const maxPage = typeof res?.maxPage === 'number' && res.maxPage > 0 ? res.maxPage : undefined;
  const hasMore = maxPage != null ? page < maxPage : items.length >= 8;
  return { items, hasMore, maxPage, latencyMs };
}
