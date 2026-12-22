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
  headerField?: string,
  baseUrl?: string
): Record<string, string> {
  if (!headerField || !headerField.trim()) return {};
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

export async function executeLegadoRequest(
  req: ParsedLegadoRequest,
  timeoutMs = 10000,
  externalSignal?: AbortSignal
): Promise<HttpFetchResult> {
  const start = Date.now();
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

  try {
    const response = await fetch(req.url, {
      method: req.method,
      headers: req.headers,
      body: req.method === 'POST' ? req.body : undefined,
      signal: controller.signal,
    });

    const contentType = response.headers.get('content-type') ?? '';
    const buf = await response.arrayBuffer();
    const text = decodeResponseBuffer(buf, contentType, req.charset);

    return {
      url: response.url || req.url,
      status: response.status,
      text,
      latencyMs: Date.now() - start,
      contentType,
    };
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}
