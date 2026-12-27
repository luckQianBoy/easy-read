import { DEFAULT_USER_AGENT, runSimpleLegadoJs } from '@/engine/jsRunner';
import { decodeGbkBytes } from '@/utils/gbkDecoder';

export interface ParsedLegadoRequest {
  url: string;
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  body?: string;
  charset?: string;
}

export interface HttpFetchResult {
  url: string;
  status: number;
  text: string;
  latencyMs: number;
  contentType: string;
}

/**
 * Strips Legado author comments / Chinese tags appended to bookSourceUrl
 * (e.g. `https://cn.ttkan.co/##@遇知`, `https://www.jinyongwang.net#♤yc`, `https://m.kanman.com已校验`).
 */
export function cleanBaseUrl(rawBaseUrl: string): string {
  return rawBaseUrl
    .replace(/#.*$/, '')
    .replace(/[^\x20-\x7E]+.*$/, '')
    .trim();
}

/**
 * Resolves a relative or protocol-relative href against a base URL safely.
 */
export function resolveUrl(baseUrl: string, targetUrl: string): string {
  const cleanBase = cleanBaseUrl(baseUrl);
  const cleanedTarget = targetUrl.trim();
  if (!cleanedTarget) return '';
  if (/^https?:\/\//i.test(cleanedTarget)) return cleanedTarget;
  if (cleanedTarget.startsWith('//')) {
    const proto = cleanBase.startsWith('http://') ? 'http:' : 'https:';
    return `${proto}${cleanedTarget}`;
  }
  try {
    return new URL(cleanedTarget, cleanBase).toString();
  } catch {
    const trimmedBase = cleanBase.replace(/\/+$/, '');
    const trimmedPath = cleanedTarget.startsWith('/') ? cleanedTarget : `/${cleanedTarget}`;
    return `${trimmedBase}${trimmedPath}`;
  }
}

/**
 * Case-insensitively merges HTTP header maps so lowercase `referer` / `user-agent`
 * overrides default `Referer` / `User-Agent` without sending duplicate keys.
 */
export function mergeHeadersCaseInsensitive(
  base: Record<string, string>,
  override: Record<string, string>
): Record<string, string> {
  const result: Record<string, string> = { ...base };
  const lowerToKey = new Map<string, string>();
  for (const k of Object.keys(result)) {
    lowerToKey.set(k.toLowerCase(), k);
  }
  for (const [k, v] of Object.entries(override)) {
    const trimmedKey = k.trim();
    if (!trimmedKey || v == null) continue;
    // Skip Legado internal non-HTTP keys like empty `proxy`
    if (trimmedKey.toLowerCase() === 'proxy') continue;
    const existing = lowerToKey.get(trimmedKey.toLowerCase());
    if (existing && existing !== trimmedKey) {
      delete result[existing];
    }
    result[trimmedKey] = String(v);
    lowerToKey.set(trimmedKey.toLowerCase(), trimmedKey);
  }
  return result;
}

export function parseSourceHeaders(
  headerField?: string | Record<string, unknown>,
  baseUrl?: string
): Record<string, string> {
  if (!headerField) return {};
  if (typeof headerField === 'object' && !Array.isArray(headerField)) {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(headerField)) {
      if (v != null && k.toLowerCase() !== 'proxy') out[k] = String(v);
    }
    return out;
  }
  if (typeof headerField !== 'string' || !headerField.trim()) return {};
  let raw = headerField.trim();
  const cleanBase = baseUrl ? cleanBaseUrl(baseUrl) : '';

  // Support Legado `@js:` and `<js>...</js>` header generators (e.g. 拷贝漫画 platform/version/referer)
  let jsSnippet: string | null = null;
  if (raw.startsWith('@js:')) {
    jsSnippet = raw.slice(4).trim();
  } else {
    const tagMatch = /^<js>([\s\S]*?)<\/js>$/i.exec(raw);
    if (tagMatch) {
      jsSnippet = tagMatch[1].trim();
    }
  }

  if (jsSnippet) {
    const evaluated = runSimpleLegadoJs(jsSnippet, {
      result: '',
      src: '',
      baseUrl: cleanBase,
      vars: {},
    });
    if (evaluated && typeof evaluated === 'object' && !Array.isArray(evaluated)) {
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(evaluated as Record<string, unknown>)) {
        if (v != null && k.toLowerCase() !== 'proxy') out[k] = String(v);
      }
      return out;
    }
    if (typeof evaluated === 'string' && evaluated.trim()) {
      raw = evaluated.trim();
    } else {
      return {};
    }
  }

  const parsed = parseLooseJsonOptions(raw);
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (v != null && k.toLowerCase() !== 'proxy') out[k] = String(v);
    }
    return out;
  }
  return {};
}

/**
 * Splits a Legado URL expression such as:
 *   `/search.php,{"method":"POST","body":"key={{key}}&page={{page}}"}`
 * into URL template and optional JSON config without breaking `{{...}}` placeholders.
 */
function splitUrlAndOptions(rawSpec: string): { urlPart: string; optionsPart: string | null } {
  const trimmed = rawSpec.trim();
  let braceDepth = 0;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === '{') braceDepth++;
    else if (ch === '}') braceDepth = Math.max(0, braceDepth - 1);
    else if (ch === ',' && braceDepth === 0) {
      const rest = trimmed.slice(i + 1).trim();
      if (rest.startsWith('{') && rest.endsWith('}')) {
        return { urlPart: trimmed.slice(0, i).trim(), optionsPart: rest };
      }
    }
  }
  return { urlPart: trimmed, optionsPart: null };
}

function interpolateTemplate(
  template: string,
  vars: { key?: string; page?: number },
  encodeKey: boolean
): string {
  const keyVal = vars.key ?? '';
  const encodedKey = encodeKey ? encodeURIComponent(keyVal) : keyVal;
  const pageNum = vars.page ?? 1;
  const pageVal = String(pageNum);

  // Strip Legado cookie helper prefix like `{{cookie.removeCookie(source.key)}}`
  let result = template.replace(/\{\{\s*cookie\.[^}]+\}\}/g, '');

  // Handle Legado conditional page segment `<page1Part,otherPagePart>` (e.g. `<,page/{{page}}/>`)
  result = result.replace(/<([^<>]*),([^<>]*)>/g, (_, p1: string, pOther: string) =>
    pageNum <= 1 ? p1 : pOther
  );

  result = result
    .replace(/\{\{\s*key\s*\}\}/g, encodedKey)
    .replace(/\{\{\s*page\s*\}\}/g, pageVal);

  // Evaluate simple arithmetic Legado page expressions such as `{{page-1}}`, `{{(page-1)*20}}`, `{{page+1}}`
  result = result.replace(/\{\{([^}]+)\}\}/g, (whole, inner: string) => {
    const expr = inner.trim();
    if (!/\bpage\b/.test(expr)) return whole;
    if (!/^[\d\s+\-*/%()page.]+$/.test(expr)) return whole;
    try {
      const val = runSimpleLegadoJs(expr.replace(/\bpage\b/g, pageVal), {
        result: '',
        src: '',
        baseUrl: '',
        vars: {},
      });
      if (typeof val === 'number' && Number.isFinite(val)) {
        return String(Math.trunc(val));
      }
    } catch {
      // Leave untouched on eval failure
    }
    return whole;
  });

  return result;
}

function parseLooseJsonOptions(optionsPart: string): Record<string, unknown> | null {
  const trimmed = optionsPart.trim();
  if (!trimmed) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    // Support single-quoted Legado option blocks like `{'webView': true}` or `'User-Agent': "..."`
    try {
      const normalized = trimmed
        .replace(/'([^'\\]*(?:\\.[^'\\]*)*)'/g, '"$1"')
        .replace(/,\s*}/g, '}');
      const parsed: unknown = JSON.parse(normalized);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Fallback: evaluate plain JS object literal (e.g. mixed quotes / unquoted keys)
      if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
        const evaluated = runSimpleLegadoJs(trimmed, {
          result: '',
          src: '',
          baseUrl: '',
          vars: {},
        });
        if (evaluated && typeof evaluated === 'object' && !Array.isArray(evaluated)) {
          return evaluated as Record<string, unknown>;
        }
      }
    }
    return null;
  }
}

/**
 * Builds an executable HTTP request from a Legado `searchUrl` or normal page URL.
 */
export function buildLegadoRequest(
  baseUrl: string,
  urlSpec: string,
  sourceHeaderField?: string,
  vars: { key?: string; page?: number } = {}
): ParsedLegadoRequest {
  const { urlPart, optionsPart } = splitUrlAndOptions(urlSpec);
  const resolvedUrl = resolveUrl(
    baseUrl,
    interpolateTemplate(urlPart, vars, true)
  );

  let headers: Record<string, string> = mergeHeadersCaseInsensitive(
    {
      'User-Agent': DEFAULT_USER_AGENT,
      Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
    },
    parseSourceHeaders(sourceHeaderField, cleanBaseUrl(baseUrl))
  );

  let method: 'GET' | 'POST' = 'GET';
  let body: string | undefined;
  let charset: string | undefined;

  if (optionsPart) {
    const opt = parseLooseJsonOptions(optionsPart) as {
      method?: string;
      body?: string | Record<string, unknown>;
      headers?: Record<string, string>;
      charset?: string;
    } | null;
    if (opt) {
      if (opt.method && opt.method.toUpperCase() === 'POST') {
        method = 'POST';
      }
      if (opt.charset) {
        charset = opt.charset.toLowerCase();
      }
      if (opt.headers && typeof opt.headers === 'object') {
        headers = mergeHeadersCaseInsensitive(headers, opt.headers);
      }
      if (opt.body !== undefined) {
        if (typeof opt.body === 'string') {
          const isJsonBody = opt.body.trim().startsWith('{') || opt.body.trim().startsWith('[');
          body = interpolateTemplate(opt.body, vars, !isJsonBody);
          if (!headers['Content-Type'] && !headers['content-type']) {
            headers['Content-Type'] = isJsonBody
              ? 'application/json; charset=utf-8'
              : 'application/x-www-form-urlencoded; charset=utf-8';
          }
        } else {
          body = interpolateTemplate(JSON.stringify(opt.body), vars, false);
          if (!headers['Content-Type'] && !headers['content-type']) {
            headers['Content-Type'] = 'application/json; charset=utf-8';
          }
        }
      }
    }
  }

  return { url: resolvedUrl, method, headers, body, charset };
}

function detectCharset(contentType: string, fallbackCharset?: string): string {
  const match = /charset=([a-zA-Z0-9_-]+)/i.exec(contentType);
  if (match?.[1]) return match[1].toLowerCase();
  if (fallbackCharset) return fallbackCharset.toLowerCase();
  return '';
}

function detectHtmlMetaCharset(bytes: Uint8Array): string {
  const probeLen = Math.min(bytes.length, 2048);
  let head = '';
  for (let i = 0; i < probeLen; i++) {
    const b = bytes[i];
    head += b < 0x80 ? String.fromCharCode(b) : ' ';
  }
  const m1 = /<meta[^>]+charset=["']?\s*([a-zA-Z0-9_-]+)/i.exec(head);
  if (m1?.[1]) return m1[1].toLowerCase();
  const m2 = /content=["'][^"']*charset=\s*([a-zA-Z0-9_-]+)/i.exec(head);
  if (m2?.[1]) return m2[1].toLowerCase();
  return '';
}

function countReplacementChars(text: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 0xfffd) count++;
  }
  return count;
}

function decodeUtf8Buffer(bytes: Uint8Array): string {
  if (typeof TextDecoder !== 'undefined') {
    try {
      return new TextDecoder('utf-8').decode(bytes);
    } catch {
      // Fallback below
    }
  }
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += String.fromCharCode(bytes[i]);
  }
  return out;
}

/**
 * Decodes an HTTP response buffer into UTF-16 JS string, reliably supporting GBK/GB2312/GB18030
 * on React Native Hermes (which lacks ICU GBK TextDecoder) via header, HTML `<meta charset>`,
 * and automatic UTF-8 `\uFFFD` mojibake fallback detection.
 */
export function decodeResponseBuffer(
  buffer: ArrayBuffer | Uint8Array,
  contentType = '',
  fallbackCharset?: string
): string {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const explicitCharset = detectCharset(contentType, fallbackCharset);
  const metaCharset = explicitCharset ? '' : detectHtmlMetaCharset(bytes);
  const effectiveCharset = explicitCharset || metaCharset;

  if (effectiveCharset.includes('gb')) {
    return decodeGbkBytes(bytes);
  }

  const utf8Text = decodeUtf8Buffer(bytes);
  // If no explicit UTF-8 header was declared (or even if mislabeled) and UTF-8 decoding
  // produced multiple replacement chars ``, try GBK and prefer whichever has fewer ``.
  const utf8Bad = countReplacementChars(utf8Text);
  if (utf8Bad >= 3) {
    const gbkText = decodeGbkBytes(bytes);
    const gbkBad = countReplacementChars(gbkText);
    if (gbkBad < utf8Bad) {
      return gbkText;
    }
  }
  return utf8Text;
}

const DEFAULT_MAX_LEGADO_RESPONSE_BYTES = 1_500_000;
const BINARY_CONTENT_TYPE_RE =
  /^(?:image|video|audio)\/|application\/(?:octet-stream|zip|pdf|x-rar|x-7z|vnd\.android|gzip)/i;
const VALID_HTTP_HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

function readBlobAsTextNative(blob: Blob, encoding: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      resolve(typeof reader.result === 'string' ? reader.result : '');
    };
    reader.onerror = () => {
      reject(reader.error ?? new Error(`FileReader readAsText(${encoding}) failed`));
    };
    reader.readAsText(blob, encoding);
  });
}

function closeReactNativeBlob(blob: unknown): void {
  try {
    const closable = blob as { close?: () => void } | null | undefined;
    if (closable && typeof closable.close === 'function') {
      closable.close();
    }
  } catch {
    // Ignore already-closed blob errors
  }
}

/**
 * Sanitizes HTTP headers so Android's OkHttp never throws a native IllegalArgumentException
 * on non-ASCII characters (e.g. Chinese characters in Referer/Cookie) or CR/LF control chars.
 */
export function sanitizeHttpHeadersForFetch(
  headers: Record<string, string> | undefined
): Record<string, string> {
  if (!headers) return {};
  const clean: Record<string, string> = {};
  for (const [rawKey, rawVal] of Object.entries(headers)) {
    const key = String(rawKey || '').trim();
    if (!key || !VALID_HTTP_HEADER_NAME_RE.test(key)) continue;
    const stripped = String(rawVal ?? '').replace(/[\r\n\x00-\x08\x0b-\x1f\x7f]/g, '');
    if (!stripped) continue;

    // Encode non-ASCII chars cleanly for Referer/Origin URLs; strip non-ASCII for other headers
    const low = key.toLowerCase();
    let safeVal = stripped;
    if (/[^\x20-\x7e\t]/.test(stripped)) {
      if (low === 'referer' || low === 'origin') {
        try {
          safeVal = encodeURI(stripped);
        } catch {
          safeVal = stripped.replace(/[^\x20-\x7e\t]/g, '');
        }
      } else {
        safeVal = stripped.replace(/[^\x20-\x7e\t]/g, '');
      }
    }
    if (safeVal) {
      clean[key] = safeVal;
    }
  }
  return clean;
}

export function sanitizeRequestUrlForFetch(rawUrl: string): string {
  const trimmed = String(rawUrl || '').trim().replace(/[\r\n\t\x00-\x1f\x7f]/g, '');
  if (!/^https?:\/\//i.test(trimmed)) return '';
  return trimmed
    .replace(/ /g, '%20')
    .replace(/\{/g, '%7B')
    .replace(/\}/g, '%7D');
}

function isReactNativeRuntime(): boolean {
  return (
    typeof XMLHttpRequest !== 'undefined' &&
    typeof FileReader !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    navigator.product === 'ReactNative'
  );
}

/**
 * Executes an HTTP request directly via React Native's XMLHttpRequest on Android/iOS,
 * bypassing `whatwg-fetch`'s `setTimeout(() => resolve(new Response(...)))` path.
 *
 * Why this matters on Android:
 * 1. `whatwg-fetch` constructs `new Response(body, options)` inside `setTimeout(..., 0)`.
 *    If any of hundreds of third-party novel sources returns a non-standard HTTP status
 *    (e.g. 0, 1xx, 600, 601, 666, 999 from WAFs/CDNs), `new Response()` throws an
 *    UNCAUGHT `RangeError` outside our Promise/try-catch, triggering an instant native crash!
 * 2. Setting `xhr.timeout = timeoutMs` wires directly into OkHttp `callTimeout`.
 * 3. Setting `xhr.withCredentials = false` sets `CookieJar.NO_COOKIES`, avoiding concurrent
 *    WebView `CookieManager.flush()` storms across hundreds of untrusted domains.
 * 4. Avoiding `onreadystatechange`/`onprogress` keeps `useIncrementalUpdates = false`.
 */
function executeViaReactNativeXhr(
  safeUrl: string,
  req: ParsedLegadoRequest,
  safeHeaders: Record<string, string>,
  timeoutMs: number,
  externalSignal: AbortSignal | undefined,
  maxResponseBytes: number,
  start: number
): Promise<HttpFetchResult> {
  return new Promise<HttpFetchResult>((resolve, reject) => {
    if (externalSignal?.aborted) {
      reject(new Error('请求已取消'));
      return;
    }

    const xhr = new XMLHttpRequest();
    let settled = false;
    let backupTimer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (backupTimer != null) {
        clearTimeout(backupTimer);
        backupTimer = null;
      }
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
      xhr.onload = null;
      xhr.onerror = null;
      xhr.ontimeout = null;
      xhr.onabort = null;
    };

    const settleResolve = (result: HttpFetchResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    const settleReject = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const abortSafely = () => {
      try {
        xhr.abort();
      } catch {
        // Ignore abort errors
      }
    };

    const onExternalAbort = () => {
      abortSafely();
      settleReject(new Error('请求已取消'));
    };

    if (externalSignal) {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }

    // Native OkHttp callTimeout plus a JS safety fallback slightly after it
    const effectiveTimeout = Math.max(1000, Math.round(timeoutMs));
    backupTimer = setTimeout(() => {
      abortSafely();
      settleReject(new Error('请求超时'));
    }, effectiveTimeout + 1500);

    xhr.onload = () => {
      void (async () => {
        let responseBlob: Blob | null = null;
        try {
          const status = typeof xhr.status === 'number' && Number.isFinite(xhr.status) ? xhr.status : 0;
          const responseUrl =
            typeof xhr.responseURL === 'string' && xhr.responseURL ? xhr.responseURL : safeUrl;
          let contentType = '';
          let declaredLength = 0;
          try {
            contentType = xhr.getResponseHeader('content-type') ?? '';
            declaredLength = Number(xhr.getResponseHeader('content-length') ?? '0');
          } catch {
            // Ignore malformed response headers
          }

          try {
            const rawResp = xhr.response as unknown;
            if (rawResp && typeof rawResp === 'object') {
              responseBlob = rawResp as Blob;
            }
          } catch {
            responseBlob = null;
          }

          // Skip body decoding completely for non-2xx/3xx status codes (including 0, 403, 600+, 999)
          if (status < 200 || status >= 400 || BINARY_CONTENT_TYPE_RE.test(contentType)) {
            settleResolve({
              url: responseUrl,
              status,
              text: '',
              latencyMs: Date.now() - start,
              contentType,
            });
            return;
          }

          if (
            (Number.isFinite(declaredLength) && declaredLength > maxResponseBytes) ||
            (responseBlob && responseBlob.size > maxResponseBytes)
          ) {
            settleReject(new Error('响应体积过大，已自动跳过'));
            return;
          }

          if (!responseBlob || responseBlob.size === 0) {
            settleResolve({
              url: responseUrl,
              status,
              text: '',
              latencyMs: Date.now() - start,
              contentType,
            });
            return;
          }

          const explicitCharset = detectCharset(contentType, req.charset);
          let text = '';
          if (explicitCharset.includes('gb')) {
            try {
              text = await readBlobAsTextNative(responseBlob, 'GB18030');
            } catch {
              text = await readBlobAsTextNative(responseBlob, 'UTF-8');
            }
          } else {
            text = await readBlobAsTextNative(responseBlob, 'UTF-8');
            const badUtf8 = countReplacementChars(text);
            const declaresGbkMeta =
              badUtf8 >= 3 || /<meta[^>]+charset=["']?\s*gb/i.test(text.slice(0, 2048));
            if (declaresGbkMeta) {
              try {
                const gbkText = await readBlobAsTextNative(responseBlob, 'GB18030');
                if (countReplacementChars(gbkText) <= badUtf8) {
                  text = gbkText;
                }
              } catch {
                // Keep UTF-8 text when GB18030 codec is unavailable
              }
            }
          }

          settleResolve({
            url: responseUrl,
            status,
            text,
            latencyMs: Date.now() - start,
            contentType,
          });
        } catch (err) {
          settleReject(err instanceof Error ? err : new Error('响应解析失败'));
        } finally {
          closeReactNativeBlob(responseBlob);
        }
      })();
    };

    xhr.onerror = () => {
      settleReject(new Error('网络请求失败'));
    };

    xhr.ontimeout = () => {
      settleReject(new Error('请求超时'));
    };

    xhr.onabort = () => {
      settleReject(new Error('请求已取消'));
    };

    try {
      xhr.open(req.method, safeUrl, true);
      xhr.timeout = effectiveTimeout;
      xhr.withCredentials = false;
      xhr.responseType = 'blob';
      for (const [k, v] of Object.entries(safeHeaders)) {
        try {
          xhr.setRequestHeader(k, v);
        } catch {
          // Ignore disallowed header
        }
      }
      xhr.send(req.method === 'POST' && req.body != null ? req.body : null);
    } catch (err) {
      settleReject(err instanceof Error ? err : new Error('发送请求失败'));
    }
  });
}

export async function executeLegadoRequest(
  req: ParsedLegadoRequest,
  timeoutMs = 10000,
  externalSignal?: AbortSignal,
  maxResponseBytes = DEFAULT_MAX_LEGADO_RESPONSE_BYTES
): Promise<HttpFetchResult> {
  const start = Date.now();
  const safeUrl = sanitizeRequestUrlForFetch(req.url);
  if (!safeUrl) {
    throw new Error('无效的请求地址');
  }
  const safeHeaders = sanitizeHttpHeadersForFetch(req.headers);

  if (isReactNativeRuntime()) {
    return executeViaReactNativeXhr(
      safeUrl,
      req,
      safeHeaders,
      timeoutMs,
      externalSignal,
      maxResponseBytes,
      start
    );
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      clearTimeout(timer);
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  let responseBlob: Blob | null = null;
  try {
    const response = await fetch(safeUrl, {
      method: req.method,
      headers: safeHeaders,
      body: req.method === 'POST' ? req.body : undefined,
      credentials: 'omit',
      signal: controller.signal,
    });

    const contentType = response.headers.get('content-type') ?? '';
    const declaredLength = Number(response.headers.get('content-length') ?? '0');

    // On React Native (Android/iOS), every fetch() allocates a native Blob in BlobModule.mBlobs.
    // Always grab and explicitly close() it in finally — and decode via native FileReader.readAsText
    // instead of response.arrayBuffer() (which Base64-amplifies memory and leaks native Blobs!).
    if (typeof response.blob === 'function' && typeof FileReader !== 'undefined') {
      responseBlob = await response.blob();
      const isRnClosableBlob = typeof (responseBlob as { close?: unknown }).close === 'function';

      if (BINARY_CONTENT_TYPE_RE.test(contentType)) {
        return {
          url: response.url || safeUrl,
          status: response.status,
          text: '',
          latencyMs: Date.now() - start,
          contentType,
        };
      }

      if (
        (Number.isFinite(declaredLength) && declaredLength > maxResponseBytes) ||
        responseBlob.size > maxResponseBytes
      ) {
        throw new Error('响应体积过大，已自动跳过');
      }

      if (isRnClosableBlob) {
        const explicitCharset = detectCharset(contentType, req.charset);
        let text = '';
        if (explicitCharset.includes('gb')) {
          try {
            text = await readBlobAsTextNative(responseBlob, 'GB18030');
          } catch {
            text = await readBlobAsTextNative(responseBlob, 'UTF-8');
          }
        } else {
          text = await readBlobAsTextNative(responseBlob, 'UTF-8');
          const badUtf8 = countReplacementChars(text);
          const declaresGbkMeta =
            badUtf8 >= 3 ||
            /<meta[^>]+charset=["']?\s*gb/i.test(text.slice(0, 2048));
          if (declaresGbkMeta) {
            try {
              const gbkText = await readBlobAsTextNative(responseBlob, 'GB18030');
              if (countReplacementChars(gbkText) <= badUtf8) {
                text = gbkText;
              }
            } catch {
              // Keep UTF-8 text when GB18030 codec is unavailable
            }
          }
        }

        return {
          url: response.url || safeUrl,
          status: response.status,
          text,
          latencyMs: Date.now() - start,
          contentType,
        };
      }

      const buf = await responseBlob.arrayBuffer();
      const text = decodeResponseBuffer(buf, contentType, req.charset);
      return {
        url: response.url || safeUrl,
        status: response.status,
        text,
        latencyMs: Date.now() - start,
        contentType,
      };
    }

    if (BINARY_CONTENT_TYPE_RE.test(contentType)) {
      return {
        url: response.url || safeUrl,
        status: response.status,
        text: '',
        latencyMs: Date.now() - start,
        contentType,
      };
    }

    if (Number.isFinite(declaredLength) && declaredLength > maxResponseBytes) {
      controller.abort();
      throw new Error('响应体积过大，已自动跳过');
    }

    const buf = await response.arrayBuffer();
    if (buf.byteLength > maxResponseBytes) {
      throw new Error('响应体积过大，已自动跳过');
    }
    const text = decodeResponseBuffer(buf, contentType, req.charset);

    return {
      url: response.url || safeUrl,
      status: response.status,
      text,
      latencyMs: Date.now() - start,
      contentType,
    };
  } finally {
    closeReactNativeBlob(responseBlob);
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}
