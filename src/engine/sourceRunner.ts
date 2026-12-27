import {
  buildLegadoRequest,
  executeLegadoRequest,
  type HttpFetchResult,
  type ParsedLegadoRequest,
  resolveUrl,
} from '@/engine/httpClient';
import type {
  AggregatedSearchBook,
  LegadoBookSource,
  SearchBookCandidate,
  SourceDebugLog,
  TocEntry,
} from '@/engine/legadoTypes';
import {
  createEvalContext,
  evaluateListRule,
  evaluateStringRule,
  htmlToReadableText,
} from '@/engine/ruleParser';
import { normalizeTocChapters } from '@/engine/tocNormalizer';
import {
  fetchVeneraBookInfoAndToc,
  fetchVeneraChapterImages,
  isVeneraSourceRecord,
  searchWithVeneraSource,
} from '@/engine/veneraRuntime';
import type { BookSourceRecord } from '@/types/models';

export type RequestFetcher = (
  req: ParsedLegadoRequest,
  timeoutMs?: number,
  signal?: AbortSignal,
  maxResponseBytes?: number
) => Promise<HttpFetchResult>;

export function parseRawLegadoSource(record: BookSourceRecord): LegadoBookSource | null {
  try {
    const parsed = JSON.parse(record.rawJson) as LegadoBookSource;
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed;
  } catch {
    return null;
  }
}

function normalizeSearchToken(text: string): string {
  return text.replace(/[\s\u3000《》【】()（）·:：\-_.,，。！？!?'"]/g, '').toLowerCase();
}

function normalizeBookKey(title: string, author: string): string {
  const cleanTitle = normalizeSearchToken(title);
  const cleanAuthor = normalizeSearchToken(
    author.replace(/^(作者[:：]?|著[:：]?)/i, '')
  );
  return `${cleanTitle}::${cleanAuthor}`;
}

/**
 * Computes relevance score between a search result and user keyword.
 * Returns 0 for unrelated results (e.g. homepage hot lists returned when a site search fails).
 */
export function scoreSearchRelevance(
  title: string,
  author: string,
  keyword: string
): number {
  const q = normalizeSearchToken(keyword);
  if (!q) return 1;

  const normTitle = normalizeSearchToken(title);
  const normAuthor = normalizeSearchToken(author.replace(/^(作者[:：]?|著[:：]?)/i, ''));

  if (!normTitle) return 0;

  // Tier 4: exact title match
  if (normTitle === q) return 1000;
  // Tier 3: title prefix match or exact author match
  if (normTitle.startsWith(q)) return 750;
  if (normAuthor && normAuthor === q) return 700;
  // Tier 2: substring match in title or author
  if (normTitle.includes(q)) return 500;
  if (normAuthor && normAuthor.includes(q)) return 420;

  // Multi-word space-separated query: all tokens must match title or author
  const rawTokens = keyword
    .trim()
    .split(/\s+/)
    .map(normalizeSearchToken)
    .filter(Boolean);
  if (rawTokens.length > 1) {
    const combined = `${normTitle} ${normAuthor}`;
    if (rawTokens.every((t) => combined.includes(t))) {
      return 380;
    }
  }

  // Short queries (1-2 chars) require strict substring match to avoid noisy homepage spam
  if (q.length <= 2) return 0;

  // For longer queries (>= 3 chars), require at least 65% unique character overlap in title or author
  const qChars = Array.from(new Set(Array.from(q)));
  let titleHits = 0;
  let authorHits = 0;
  for (const ch of qChars) {
    if (normTitle.includes(ch)) titleHits++;
    if (normAuthor.includes(ch)) authorHits++;
  }
  const bestRatio = Math.max(titleHits, authorHits) / qChars.length;
  if (bestRatio >= 0.65) {
    return Math.round(150 + bestRatio * 100);
  }

  return 0;
}

function cleanAuthorName(raw: string): string {
  return raw.replace(/^(作者[:：\s]*)/i, '').trim() || '未知作者';
}

const PLACEHOLDER_COVER_RE =
  /(?:^|[/_-])(?:no[-_]?cover|no[-_]?pic|no[-_]?img|default[-_]?cover|blank|spacer|loading)\.(?:jpg|jpeg|png|gif|webp)(?:\?|$)/i;

function sanitizeCoverUrl(baseUrl: string, rawCover: string): string | null {
  const cleaned = rawCover
    .trim()
    .replace(/,\s*\{[\s\S]*$/, '')
    .replace(/^["'\s]+|["'\s]+$/g, '')
    .trim();
  if (!cleaned || cleaned.startsWith('data:')) return null;
  const resolved = resolveUrl(baseUrl, cleaned);
  if (!/^https?:\/\//i.test(resolved)) return null;
  if (PLACEHOLDER_COVER_RE.test(resolved)) return null;
  return resolved;
}

export async function searchWithSource(
  record: BookSourceRecord,
  keyword: string,
  page = 1,
  fetcher: RequestFetcher = executeLegadoRequest,
  options: { timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<{ items: SearchBookCandidate[]; latencyMs: number; status: number }> {
  if (isVeneraSourceRecord(record)) {
    return searchWithVeneraSource(record, keyword, page, {
      timeoutMs: Math.max(options.timeoutMs ?? 4500, 8000),
      signal: options.signal,
    });
  }

  const raw = parseRawLegadoSource(record);
  if (!raw || !raw.searchUrl || !raw.ruleSearch?.bookList) {
    return { items: [], latencyMs: 0, status: 0 };
  }

  const req = buildLegadoRequest(raw.bookSourceUrl, raw.searchUrl, raw.header, {
    key: keyword,
    page,
  });
  // Cap search-page downloads at 650 KB so bloated 1.6MB+ search-engine proxy HTML
  // (e.g. Baidu mobile wrappers) cannot spike Android Hermes memory during bulk scans.
  const res = await fetcher(req, options.timeoutMs ?? 4500, options.signal, 650_000);
  if (res.status < 200 || res.status >= 400 || !res.text) {
    return { items: [], latencyMs: res.latencyMs, status: res.status };
  }

  const ctx = createEvalContext(res.text, res.url || raw.bookSourceUrl);
  const nodes = evaluateListRule(ctx, raw.ruleSearch.bookList);
  const items: SearchBookCandidate[] = [];
  const maxNodes = Math.min(nodes.length, 80);

  for (let i = 0; i < maxNodes; i++) {
    const itemCtx = nodes[i];
    const title = evaluateStringRule(itemCtx, raw.ruleSearch.name);
    const rawBookUrl = evaluateStringRule(itemCtx, raw.ruleSearch.bookUrl);
    if (!title || !rawBookUrl) continue;

    const author = cleanAuthorName(evaluateStringRule(itemCtx, raw.ruleSearch.author));
    // Drop unrelated homepage/recommendation noise immediately
    if (scoreSearchRelevance(title, author, keyword) <= 0) continue;

    const cleanBookUrl = rawBookUrl.replace(/,\s*\{[\s\S]*\}\s*$/, '').trim();
    const bookUrl = resolveUrl(res.url || raw.bookSourceUrl, cleanBookUrl);
    const resolvedBase = res.url || raw.bookSourceUrl;
    const primaryCover = evaluateStringRule(itemCtx, raw.ruleSearch.coverUrl);
    let coverUrl = primaryCover ? sanitizeCoverUrl(resolvedBase, primaryCover) : null;
    if (!coverUrl && itemCtx.kind === 'html') {
      for (const fallbackRule of [
        'img@data-original',
        'img@data-src',
        'img@data-echo',
        'img@_src',
        'img@src',
      ]) {
        const candidate = evaluateStringRule(itemCtx, fallbackRule);
        const sanitized = candidate ? sanitizeCoverUrl(resolvedBase, candidate) : null;
        if (sanitized) {
          coverUrl = sanitized;
          break;
        }
      }
    }
    const intro = htmlToReadableText(evaluateStringRule(itemCtx, raw.ruleSearch.intro));
    const latestChapter = evaluateStringRule(itemCtx, raw.ruleSearch.lastChapter);
    const kind = evaluateStringRule(itemCtx, raw.ruleSearch.kind);

    items.push({
      sourceId: record.id,
      sourceName: record.name,
      bookType: record.bookType,
      title: title.trim(),
      author,
      bookUrl,
      coverUrl,
      intro,
      latestChapter,
      kind,
      latencyMs: res.latencyMs,
    });
  }

  return { items, latencyMs: res.latencyMs, status: res.status };
}

function mergeCandidatesIntoMap(
  map: Map<string, AggregatedSearchBook>,
  incoming: SearchBookCandidate[]
): boolean {
  let changed = false;
  for (const item of incoming) {
    const key = normalizeBookKey(item.title, item.author);
    const existing = map.get(key);
    if (!existing) {
      if (map.size >= 300) continue;
      map.set(key, {
        key,
        title: item.title,
        author: item.author,
        bookType: item.bookType,
        coverUrl: item.coverUrl,
        intro: item.intro,
        latestChapter: item.latestChapter,
        kind: item.kind,
        candidates: [item],
      });
      changed = true;
    } else {
      const dup = existing.candidates.some(
        (c) => c.sourceId === item.sourceId && c.bookUrl === item.bookUrl
      );
      if (!dup) {
        existing.candidates.push(item);
        existing.candidates.sort((a, b) => a.latencyMs - b.latencyMs);
        changed = true;
      }
      if (
        item.coverUrl &&
        (!existing.coverUrl ||
          (existing.coverUrl.startsWith('http://') && item.coverUrl.startsWith('https://')))
      ) {
        existing.coverUrl = item.coverUrl;
      }
      if (!existing.intro && item.intro) existing.intro = item.intro;
      if (!existing.latestChapter && item.latestChapter) existing.latestChapter = item.latestChapter;
      if (!existing.kind && item.kind) existing.kind = item.kind;
    }
  }
  return changed;
}

function sortAggregatedList(
  map: Map<string, AggregatedSearchBook>,
  keyword: string
): AggregatedSearchBook[] {
  const list = Array.from(map.values()).map((g) => ({
    ...g,
    candidates: [...g.candidates],
  }));
  return list.sort((a, b) => {
    if (keyword.trim()) {
      const scoreDiff =
        scoreSearchRelevance(b.title, b.author, keyword) -
        scoreSearchRelevance(a.title, a.author, keyword);
      if (scoreDiff !== 0) return scoreDiff;
    }
    if (b.candidates.length !== a.candidates.length) {
      return b.candidates.length - a.candidates.length;
    }
    return (a.candidates[0]?.latencyMs ?? 9999) - (b.candidates[0]?.latencyMs ?? 9999);
  });
}

export function aggregateSearchResults(
  candidates: SearchBookCandidate[],
  keyword = ''
): AggregatedSearchBook[] {
  const map = new Map<string, AggregatedSearchBook>();
  mergeCandidatesIntoMap(map, candidates);
  return sortAggregatedList(map, keyword);
}

export async function searchAllSources(
  sources: BookSourceRecord[],
  keyword: string,
  options: {
    concurrency?: number;
    timeoutMs?: number;
    signal?: AbortSignal;
    onProgress?: (completed: number, total: number, aggregated: AggregatedSearchBook[]) => void;
    fetcher?: RequestFetcher;
  } = {}
): Promise<AggregatedSearchBook[]> {
  const trimmed = keyword.trim();
  if (!trimmed) return [];

  // Filter out disabled, previously unreachable (-1), or non-searchable sources upfront,
  // then schedule fastest-latency sources first so top results appear within ~1 second!
  const runnableSources = sources
    .filter((s) => {
      if (!s.enabled || s.latencyMs === -1) return false;
      if (isVeneraSourceRecord(s)) return true;
      const raw = parseRawLegadoSource(s);
      if (!raw || !/^https?:\/\//i.test(raw.bookSourceUrl || '')) return false;
      const su = typeof raw.searchUrl === 'string' ? raw.searchUrl.trim() : '';
      if (
        !su ||
        su === '-' ||
        su.startsWith('@js:') ||
        su.startsWith('<js>') ||
        /\{\{[^}]*(?:java\.ajax|source\.getKey|source\.getVariable|url\s*=)/i.test(su)
      ) {
        return false;
      }
      return Boolean(raw.ruleSearch?.bookList);
    })
    .sort((a, b) => {
      const la = a.latencyMs != null && a.latencyMs > 0 ? a.latencyMs : 50000;
      const lb = b.latencyMs != null && b.latencyMs > 0 ? b.latencyMs : 50000;
      return la - lb;
    });

  const total = runnableSources.length;
  if (total === 0) return [];

  const concurrency = Math.max(1, Math.min(16, options.concurrency ?? 14));
  const timeoutMs = options.timeoutMs ?? 4500;
  const fetcher = options.fetcher ?? executeLegadoRequest;
  const aggregatedMap = new Map<string, AggregatedSearchBook>();
  let cursor = 0;
  let completed = 0;
  let lastEmitAt = 0;
  let hasUnflushedHits = false;

  const emitProgress = (force: boolean) => {
    if (!options.onProgress) return;
    const now = Date.now();
    if (!force && now - lastEmitAt < 180) return;
    lastEmitAt = now;
    hasUnflushedHits = false;
    options.onProgress(completed, total, sortAggregatedList(aggregatedMap, trimmed));
  };

  async function worker() {
    while (cursor < total) {
      if (options.signal?.aborted) break;
      const idx = cursor++;
      const src = runnableSources[idx];
      try {
        const res = await searchWithSource(src, trimmed, 1, fetcher, {
          timeoutMs,
          signal: options.signal,
        });
        if (options.signal?.aborted) break;
        if (res.items.length > 0) {
          if (mergeCandidatesIntoMap(aggregatedMap, res.items)) {
            hasUnflushedHits = true;
          }
        }
      } catch {
        // Individual source timeouts/aborts must never break concurrent search
      } finally {
        if (!options.signal?.aborted) {
          completed++;
          emitProgress(hasUnflushedHits && aggregatedMap.size <= 3);
        }
      }
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, total) }, () => worker());
  await Promise.all(workers);

  const finalList = sortAggregatedList(aggregatedMap, trimmed);
  if (!options.signal?.aborted) {
    options.onProgress?.(completed, total, finalList);
  }
  return finalList;
}

export interface BookInfoAndTocResult {
  tocUrl: string;
  intro?: string;
  coverUrl?: string | null;
  latestChapter?: string;
  chapters: TocEntry[];
}

export async function fetchBookInfoAndToc(
  record: BookSourceRecord,
  bookUrl: string,
  fetcher: RequestFetcher = executeLegadoRequest,
  latestChapterHint?: string
): Promise<BookInfoAndTocResult> {
  if (isVeneraSourceRecord(record)) {
    return fetchVeneraBookInfoAndToc(record, bookUrl);
  }

  const raw = parseRawLegadoSource(record);
  if (!raw || !raw.ruleToc?.chapterList) {
    throw new Error('该书源缺少目录解析规则（ruleToc.chapterList）');
  }

  const infoReq = buildLegadoRequest(raw.bookSourceUrl, bookUrl, raw.header);
  const infoRes = await fetcher(infoReq, 10000);
  if (infoRes.status < 200 || infoRes.status >= 400) {
    throw new Error(`书籍详情页请求失败（HTTP ${infoRes.status}）`);
  }

  const vars: Record<string, string> = {};
  const rawInfoCtx = createEvalContext(infoRes.text, infoRes.url || bookUrl, vars);
  // Apply `ruleBookInfo.init` (e.g. `$.data`, `data.book`, `@put:{...}`) when present
  const initItems = raw.ruleBookInfo?.init
    ? evaluateListRule(rawInfoCtx, raw.ruleBookInfo.init)
    : [];
  const infoCtx = initItems.length > 0 ? initItems[0] : rawInfoCtx;

  // Evaluate name/author first so `@put:{comic_id:...}` inside ruleBookInfo.name runs before tocUrl!
  if (raw.ruleBookInfo?.name) evaluateStringRule(infoCtx, raw.ruleBookInfo.name);
  if (raw.ruleBookInfo?.author) evaluateStringRule(infoCtx, raw.ruleBookInfo.author);

  const intro = raw.ruleBookInfo?.intro
    ? htmlToReadableText(evaluateStringRule(infoCtx, raw.ruleBookInfo.intro))
    : undefined;
  let rawCover = raw.ruleBookInfo?.coverUrl
    ? evaluateStringRule(infoCtx, raw.ruleBookInfo.coverUrl)
    : '';
  if (!rawCover && infoCtx.kind === 'html' && raw.ruleBookInfo?.coverUrl) {
    rawCover = evaluateStringRule(infoCtx, 'img@data-original||img@data-src||img@src');
  }
  const coverUrl = rawCover ? sanitizeCoverUrl(infoRes.url || bookUrl, rawCover) : null;
  const latestChapter = raw.ruleBookInfo?.lastChapter
    ? evaluateStringRule(infoCtx, raw.ruleBookInfo.lastChapter)
    : undefined;

  const rawTocUrl = raw.ruleBookInfo?.tocUrl
    ? evaluateStringRule(infoCtx, raw.ruleBookInfo.tocUrl)
    : '';
  const cleanTocTarget = rawTocUrl.replace(/,\s*\{[\s\S]*\}\s*$/, '').trim();
  const looksLikeUrl =
    cleanTocTarget.length > 0 &&
    (/^https?:\/\//i.test(cleanTocTarget) ||
      cleanTocTarget.startsWith('/') ||
      /\.(?:html?|php|aspx?|json)(?:\?|$)/i.test(cleanTocTarget));
  const tocUrl = looksLikeUrl
    ? resolveUrl(infoRes.url || bookUrl, cleanTocTarget)
    : infoRes.url || bookUrl;

  const parseTocFromCtx = (targetCtx: ReturnType<typeof createEvalContext>): TocEntry[] => {
    const chapterNodes = evaluateListRule(targetCtx, raw.ruleToc!.chapterList);
    const rawEntries: TocEntry[] = [];

    for (const node of chapterNodes) {
      const title = evaluateStringRule(node, raw.ruleToc!.chapterName);
      const rawHref = evaluateStringRule(node, raw.ruleToc!.chapterUrl);
      if (!title) continue;
      const cleanHref = rawHref.replace(/,\s*\{[\s\S]*\}\s*$/, '').trim();
      const url = cleanHref ? resolveUrl(targetCtx.baseUrl, cleanHref) : targetCtx.baseUrl;
      rawEntries.push({ title: title.trim(), url });
    }
    return normalizeTocChapters(
      rawEntries,
      record.bookType === 'novel' ? latestChapter || latestChapterHint : undefined
    );
  };

  let chapters: TocEntry[] = [];
  if (tocUrl !== (infoRes.url || bookUrl)) {
    try {
      const tocReq = buildLegadoRequest(raw.bookSourceUrl, rawTocUrl || tocUrl, raw.header);
      const tocRes = await fetcher(tocReq, 10000);
      if (tocRes.status >= 200 && tocRes.status < 400 && tocRes.text) {
        const tocCtx = createEvalContext(tocRes.text, tocRes.url || tocUrl, vars);
        chapters = parseTocFromCtx(tocCtx);
      }
    } catch {
      // Fall back to info page below if separate tocUrl failed
    }
  }

  // Fallback: many book/comic sources also embed chapters directly on the info page
  if (chapters.length === 0) {
    chapters = parseTocFromCtx(rawInfoCtx);
  }

  return {
    tocUrl,
    intro,
    coverUrl,
    latestChapter: latestChapter || chapters[chapters.length - 1]?.title,
    chapters,
  };
}

export const COMIC_CONTENT_PREFIX = '__EASYREAD_COMIC_IMAGES__\n';
const COMIC_HEADERS_PREFIX = '__HEADERS__:';

export function serializeComicImages(urls: string[], headers?: Record<string, string>): string {
  const lines: string[] = [];
  if (headers && Object.keys(headers).length > 0) {
    lines.push(`${COMIC_HEADERS_PREFIX}${JSON.stringify(headers)}`);
  }
  lines.push(...urls);
  return `${COMIC_CONTENT_PREFIX}${lines.join('\n')}`;
}

export function parseComicImages(content: string): string[] {
  if (!content.startsWith(COMIC_CONTENT_PREFIX)) return [];
  return content
    .slice(COMIC_CONTENT_PREFIX.length)
    .split('\n')
    .map((u) => u.trim())
    .filter((u) => Boolean(u) && !u.startsWith(COMIC_HEADERS_PREFIX));
}

export function parseComicImageHeaders(content: string): Record<string, string> | undefined {
  if (!content.startsWith(COMIC_CONTENT_PREFIX)) return undefined;
  const firstLine = content.slice(COMIC_CONTENT_PREFIX.length).split('\n')[0]?.trim() ?? '';
  if (!firstLine.startsWith(COMIC_HEADERS_PREFIX)) return undefined;
  try {
    const parsed = JSON.parse(firstLine.slice(COMIC_HEADERS_PREFIX.length)) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        if (v != null) out[k] = String(v);
      }
      return Object.keys(out).length > 0 ? out : undefined;
    }
  } catch {
    // Ignore malformed header metadata
  }
  return undefined;
}

/**
 * Extracts clean image URLs from comic chapter responses (HTML `<img>` tags with
 * `data-original` / `data-src` / `src`, newline-separated URLs, or JSON arrays).
 */
export function extractComicImageUrls(rawExtracted: string, baseUrl: string): string[] {
  const urls: string[] = [];
  const seen = new Set<string>();

  const pushUrl = (candidate: string) => {
    // Strip Legado trailing per-image header options like `url,{"headers":{"Referer":"..."}}`
    // INCLUDING quote-truncated fragments like `url,{` when double quotes appear inside `<img src="...">`.
    const cleaned = candidate
      .trim()
      .replace(/,\s*\{[\s\S]*$/, '')
      .replace(/^["'\s]+|["'\s]+$/g, '')
      .trim();
    if (!cleaned || cleaned.startsWith('data:')) return;
    if (/loading|placeholder|blank\.gif|spacer\.gif/i.test(cleaned)) return;
    const resolved = resolveUrl(baseUrl, cleaned);
    if (!/^https?:\/\//i.test(resolved)) return;
    if (!seen.has(resolved)) {
      seen.add(resolved);
      urls.push(resolved);
    }
  };

  // 1. Extract from HTML `<img ...>` and `<amp-img ...>` tags (prefer lazy-load attrs over src)
  const imgTagRegex = /<(?:amp-)?img\b[^>]*>/gi;
  let imgMatch: RegExpExecArray | null;
  while ((imgMatch = imgTagRegex.exec(rawExtracted)) !== null) {
    const tag = imgMatch[0];
    const dataOrig = /\bdata-original\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
    const dataSrc = /\bdata-src\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
    const dataLazy = /\bdata-lazy-src\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
    const dataEcho = /\bdata-echo\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
    const src = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
    const chosen = dataOrig || dataSrc || dataLazy || dataEcho || src;
    if (chosen) pushUrl(chosen);
  }

  // 2. If no <img> tags matched, extract direct URLs per line or inside JSON strings
  if (urls.length === 0) {
    const lines = rawExtracted.split(/[\r\n,]+/);
    for (const line of lines) {
      const cleanedLine = line.trim().replace(/^["'[]+|["'\]]+$/g, '');
      if (
        /^https?:\/\//i.test(cleanedLine) ||
        /^\/\//.test(cleanedLine) ||
        /\.(?:jpg|jpeg|png|webp|gif|avif)(?:\?.*)?$/i.test(cleanedLine)
      ) {
        pushUrl(cleanedLine);
      }
    }
  }

  return urls;
}
export async function fetchChapterContent(
  record: BookSourceRecord,
  chapterUrl: string,
  fetcher: RequestFetcher = executeLegadoRequest
): Promise<string> {
  if (isVeneraSourceRecord(record)) {
    const { images, headers } = await fetchVeneraChapterImages(record, chapterUrl);
    return serializeComicImages(images, headers);
  }

  const raw = parseRawLegadoSource(record);
  if (!raw || !raw.ruleContent?.content) {
    throw new Error('该书源缺少正文解析规则（ruleContent.content）');
  }

  const isComic = record.bookType === 'comic';
  const parts: string[] = [];
  const comicImages: string[] = [];
  const seenImages = new Set<string>();
  const visited = new Set<string>();
  let currentUrl = chapterUrl;
  const maxSubPages = 5;

  for (let page = 0; page < maxSubPages && currentUrl; page++) {
    if (visited.has(currentUrl)) break;
    visited.add(currentUrl);

    const req = buildLegadoRequest(raw.bookSourceUrl, currentUrl, raw.header);
    const res = await fetcher(req, 10000);
    if (res.status < 200 || res.status >= 400) {
      if (page === 0) throw new Error(`正文请求失败（HTTP ${res.status}）`);
      break;
    }

    const ctx = createEvalContext(res.text, res.url || currentUrl);
    const contentRule = raw.ruleContent.content;
    const shouldAppendHtml =
      ctx.kind === 'html' &&
      !contentRule.includes('@') &&
      !contentRule.includes('##') &&
      !contentRule.includes('||') &&
      !contentRule.includes('&&') &&
      !contentRule.startsWith('$.');
    const rawExtracted = evaluateStringRule(
      ctx,
      shouldAppendHtml ? `${contentRule}@html` : contentRule
    );

    if (isComic) {
      // Try extracted images first; if rule relied on JS, fall back to scanning page HTML for comic images
      let found = extractComicImageUrls(rawExtracted, res.url || currentUrl);
      if (found.length === 0 && ctx.kind === 'html') {
        found = extractComicImageUrls(res.text, res.url || currentUrl);
      }
      for (const u of found) {
        if (!seenImages.has(u)) {
          seenImages.add(u);
          comicImages.push(u);
        }
      }
    } else {
      const cleaned = htmlToReadableText(rawExtracted);
      if (cleaned) {
        parts.push(cleaned);
      }
    }

    if (!raw.ruleContent.nextContentUrl) break;
    const nextHref = evaluateStringRule(ctx, raw.ruleContent.nextContentUrl);
    if (!nextHref) break;
    const nextUrl = resolveUrl(res.url || currentUrl, nextHref);
    if (!nextUrl || visited.has(nextUrl)) break;
    currentUrl = nextUrl;
  }

  if (isComic) {
    if (comicImages.length === 0) {
      throw new Error('未解析出漫画图片，可能该漫画源需要 JS 解密或登录态');
    }
    return serializeComicImages(comicImages);
  }

  let combined = parts.join('\n\n').trim();
  if (raw.ruleContent.replaceRegex && combined) {
    const pieces = raw.ruleContent.replaceRegex.split('##');
    const pattern = pieces[1] ?? pieces[0];
    const replacement = pieces[2] ?? '';
    if (pattern) {
      try {
        combined = combined.replace(new RegExp(pattern, 'gm'), replacement).trim();
      } catch {
        // Ignore invalid source-level replaceRegex
      }
    }
  }

  if (!combined) {
    throw new Error('正文解析为空，可能该书源规则已失效或需要 JS/登录态');
  }
  return combined;
}

/**
 * Runs a full diagnostic pipeline (Search -> BookInfo/TOC -> Chapter 1 Content)
 * for a single book source and returns timestamped logs.
 */
export async function debugBookSource(
  record: BookSourceRecord,
  keyword = '诡秘之主',
  fetcher: RequestFetcher = executeLegadoRequest
): Promise<SourceDebugLog[]> {
  const start = Date.now();
  const logs: SourceDebugLog[] = [];
  const push = (level: SourceDebugLog['level'], message: string) => {
    logs.push({ timeMs: Date.now() - start, level, message });
  };

  push('info', `开始调试书源「${record.name}」，关键词：${keyword}`);

  try {
    const searchRes = await searchWithSource(record, keyword, 1, fetcher);
    if (searchRes.status === 0) {
      push('error', '书源缺少 searchUrl 或 ruleSearch.bookList');
      return logs;
    }
    push(
      searchRes.items.length > 0 ? 'ok' : 'warn',
      `搜索响应 HTTP ${searchRes.status}（${searchRes.latencyMs}ms），匹配 ${searchRes.items.length} 本书`
    );
    if (searchRes.items.length === 0) return logs;

    const first = searchRes.items[0];
    push('info', `测试第一本书：《${first.title}》(${first.author})`);

    const tocRes = await fetchBookInfoAndToc(record, first.bookUrl, fetcher, first.latestChapter);
    push(
      tocRes.chapters.length > 0 ? 'ok' : 'warn',
      `目录解析完成，共 ${tocRes.chapters.length} 章`
    );
    if (tocRes.chapters.length === 0) return logs;

    const firstCh = tocRes.chapters[0];
    push('info', `测试第一章正文：${firstCh.title}`);

    const content = await fetchChapterContent(record, firstCh.url, fetcher);
    if (record.bookType === 'comic') {
      const imgs = parseComicImages(content);
      push('ok', `漫画图片解析成功（共 ${imgs.length} 张）：${imgs[0] ?? ''}`);
    } else {
      const preview = content.replace(/\n+/g, ' ').slice(0, 60);
      push('ok', `正文解析成功（${content.length} 字）：${preview}…`);
    }
  } catch (err) {
    push('error', err instanceof Error ? err.message : '调试过程发生异常');
  }

  return logs;
}
