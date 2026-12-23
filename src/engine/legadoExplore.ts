import { selectAll } from 'css-select';
import type { AnyNode, Element } from 'domhandler';
import { textContent } from 'domutils';

import { matchTitleToUnifiedGenre } from '@/engine/discoverTaxonomy';
import type {
  DiscoverBookItem,
  DiscoverCapabilities,
  DiscoverCategoryGroup,
  DiscoverEntry,
  DiscoverFeedResult,
} from '@/engine/discoverTypes';
import {
  buildLegadoRequest,
  executeLegadoRequest,
  resolveUrl,
} from '@/engine/httpClient';
import { runSimpleLegadoJs } from '@/engine/jsRunner';
import type { LegadoBookSource, LegadoSearchRule } from '@/engine/legadoTypes';
import {
  createEvalContext,
  evaluateListRule,
  evaluateStringRule,
  htmlToReadableText,
} from '@/engine/ruleParser';
import type { RequestFetcher } from '@/engine/sourceRunner';
import type { BookSourceRecord } from '@/types/models';

const RANK_TITLE_RE =
  /(?:排行|榜单|榜$|榜\b|人气|热门|热销|热搜|点击|收藏|推荐|月票|畅销|飙升|新书|完本|完结|评分|高分|精选|TOP|Top|Rank|Hot)/i;

const FEATURED_TITLE_RE = /(?:精选|推荐|热门|人气|首页|最新|更新|本周|编辑|强推|必读|热推)/i;

const PAGE_TEMPLATE_RE = /\{\{[^}]*\bpage\b[^}]*\}\}|<[^<>]*,[^<>]*>/i;
const EXPLICIT_RANK_TITLE_RE = /排行|榜[单單]|榜(?:$|[\s（(·：:])|\b(?:rank(?:ing)?|leaderboard|top)(?=\b|\d)/i;
const NEXT_PAGE_LABEL_RE = /^(?:下一?[页頁]|next\s+page)(?:\s*[›»→>]+)?$/i;
const ENABLED_LINK_SELECTOR = '[href]:not([aria-disabled="true" i], [disabled])';
const NAV_LINK_SELECTOR = ':is(nav, header, [role="navigation"], .nav, .navbar, .menu, #nav, #menu)';

const PLACEHOLDER_COVER_RE =
  /(?:^|[/_-])(?:no[-_]?cover|no[-_]?pic|no[-_]?img|default[-_]?cover|blank|spacer|loading)\.(?:jpg|jpeg|png|gif|webp)(?:\?|$)/i;

export function isRankExploreTitle(title: string): boolean {
  return RANK_TITLE_RE.test(title.trim());
}

export function isExplicitDiscoverRankTitle(title: string): boolean {
  return EXPLICIT_RANK_TITLE_RE.test(title.trim());
}

export interface RawExploreItem {
  title: string;
  url: string;
  groupTitle: string;
}

function cleanGroupHeading(raw: string): string {
  return raw.replace(/[【】\[\]🔥✨★☆•·—\-_=]+/g, '').trim() || '分类';
}

function evaluateExploreUrlSource(exploreUrl: string, baseUrl: string): string {
  const trimmed = exploreUrl.trim();
  if (!trimmed) return '';

  let jsSnippet: string | null = null;
  if (trimmed.startsWith('@js:')) {
    jsSnippet = trimmed.slice(4).trim();
  } else {
    const tagMatch = /^<js>([\s\S]*?)<\/js>$/i.exec(trimmed);
    if (tagMatch) {
      jsSnippet = tagMatch[1].trim();
    }
  }
  if (!jsSnippet) return trimmed;

  try {
    const out = runSimpleLegadoJs(jsSnippet, {
      result: '',
      src: '',
      baseUrl,
      vars: {},
    });
    if (typeof out === 'string') return out.trim();
    if (Array.isArray(out)) return JSON.stringify(out);
  } catch {
    // Ignore unsupported dynamic JS explore scripts
  }
  return '';
}

/**
 * Parses Legado 3.0 `exploreUrl` supporting:
 * 1) JSON array: `[{"title":"玄幻","url":"/sort/1/{{page}}.html"}]`
 * 2) Newline / `&&` delimited lines: `玄幻::/sort/1/{{page}}.html`
 * 3) `@js:` / `<js>...</js>` scripts returning either format
 * Section headers (entries with empty URL like `男频::`) become group titles for subsequent entries.
 */
export function parseLegadoExploreUrl(exploreUrl: string, baseUrl = ''): RawExploreItem[] {
  const evaluated = evaluateExploreUrlSource(exploreUrl, baseUrl);
  if (!evaluated) return [];

  const results: RawExploreItem[] = [];
  let currentGroup = '全部分类';

  // Case 1: JSON array format
  if (evaluated.startsWith('[')) {
    try {
      const arr = JSON.parse(evaluated) as unknown;
      if (Array.isArray(arr)) {
        for (const item of arr) {
          if (!item || typeof item !== 'object') continue;
          const rec = item as Record<string, unknown>;
          const title = typeof rec.title === 'string' ? rec.title.trim() : '';
          const url = typeof rec.url === 'string' ? rec.url.trim() : '';
          if (!title) continue;
          if (!url) {
            currentGroup = cleanGroupHeading(title);
            continue;
          }
          results.push({ title, url, groupTitle: currentGroup });
        }
        return results;
      }
    } catch {
      // Fall through to text parser
    }
  }

  // Case 2: Newline or `&&` separated `title::url` pairs
  const lines = evaluated
    .split(/\r?\n|&&/)
    .map((line) => line.trim())
    .filter(Boolean);

  for (const line of lines) {
    const sepIdx = line.indexOf('::');
    if (sepIdx < 0) continue;
    const title = line.slice(0, sepIdx).trim();
    const url = line.slice(sepIdx + 2).trim();
    if (!title) continue;
    if (!url) {
      currentGroup = cleanGroupHeading(title);
      continue;
    }
    results.push({ title, url, groupTitle: currentGroup });
  }

  return results;
}

export function parseRawLegadoSourceSafe(record: BookSourceRecord): LegadoBookSource | null {
  try {
    const parsed = JSON.parse(record.rawJson) as LegadoBookSource;
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed;
  } catch {
    return null;
  }
}

export function resolveEffectiveExploreRule(raw: LegadoBookSource): LegadoSearchRule | null {
  const exp = raw.ruleExplore;
  const search = raw.ruleSearch;

  // When a source defines its own `ruleExplore.bookList`, use ONLY `ruleExplore` fields
  // (do not mix in `ruleSearch` selectors that belong to a different HTML template).
  if (exp?.bookList?.trim()) {
    return {
      bookList: exp.bookList.trim(),
      name: exp.name?.trim() || search?.name?.trim(),
      author: exp.author?.trim(),
      bookUrl: exp.bookUrl?.trim() || search?.bookUrl?.trim(),
      coverUrl: exp.coverUrl?.trim(),
      intro: exp.intro?.trim(),
      kind: exp.kind?.trim(),
      lastChapter: exp.lastChapter?.trim(),
      wordCount: exp.wordCount?.trim(),
    };
  }

  if (!search?.bookList?.trim()) return null;
  return {
    bookList: search.bookList.trim(),
    name: search.name?.trim(),
    author: search.author?.trim(),
    bookUrl: search.bookUrl?.trim(),
    coverUrl: search.coverUrl?.trim(),
    intro: search.intro?.trim(),
    kind: search.kind?.trim(),
    lastChapter: search.lastChapter?.trim(),
    wordCount: search.wordCount?.trim(),
  };
}

const SINGLE_BOOK_URL_RE =
  /(?:\/book\/\d+|\/novel\/\d+|\/xiaoshuo\/\d+|bookId=\d+|enter_bookinfo)/i;

function isLikelyBookTitleNoise(title: string, url: string): boolean {
  const clean = title.trim();
  if (!clean) return true;
  // Direct single-book link with no pagination placeholder
  if (SINGLE_BOOK_URL_RE.test(url) && !PAGE_TEMPLATE_RE.test(url)) {
    return true;
  }
  // Book titles enclosed in 《...》 stuffed into exploreUrl
  if (/^《.+》$/.test(clean)) return true;
  return false;
}

function isUnsupportedExploreUrl(url: string): boolean {
  return (
    /"webView"\s*:\s*true|'webView'\s*:\s*true/i.test(url) ||
    /\bjava\.(?:ajax|webView|connect|getCookie|put|get)\b/i.test(url)
  );
}

export function inspectLegadoDiscoverCapabilities(
  record: BookSourceRecord
): DiscoverCapabilities | null {
  if (!record.rawJson || !record.rawJson.includes('exploreUrl')) return null;
  const raw = parseRawLegadoSourceSafe(record);
  if (!raw || raw.enabledExplore === false || !raw.exploreUrl?.trim()) return null;
  const rule = resolveEffectiveExploreRule(raw);
  if (!rule) return null;

  const parsed = parseLegadoExploreUrl(raw.exploreUrl, raw.bookSourceUrl).filter(
    (item) => !isUnsupportedExploreUrl(item.url) && !isLikelyBookTitleNoise(item.title, item.url)
  );
  if (parsed.length === 0) return null;

  const allEntries: (DiscoverEntry & { groupTitle: string })[] = parsed.map((item, idx) => ({
    id: `legado:${record.id}:${idx}`,
    title: item.title,
    kind: 'legado_url',
    url: item.url,
    groupTitle: item.groupTitle,
  }));

  const rankEntries: DiscoverEntry[] = [];
  const categoryGroupMap = new Map<string, DiscoverEntry[]>();

  for (const entry of allEntries) {
    if (isRankExploreTitle(entry.title)) {
      rankEntries.push(entry);
    } else {
      const list = categoryGroupMap.get(entry.groupTitle) ?? [];
      list.push(entry);
      categoryGroupMap.set(entry.groupTitle, list);
    }
  }

  // If a source only defines rank-like entries, also expose them as categories so the Category tab isn't empty
  const categoryGroups: DiscoverCategoryGroup[] = Array.from(categoryGroupMap.entries()).map(
    ([title, entries]) => ({ title, entries })
  );
  if (categoryGroups.length === 0 && rankEntries.length > 0) {
    categoryGroups.push({ title: '全部频道', entries: rankEntries });
  }

  // Featured tab: prioritize real featured/rank/standard-genre channels so book titles
  // (like "太荒吞天诀", "盖世神医") don't pollute the channel pills.
  const isRecognizedChannel = (title: string) =>
    FEATURED_TITLE_RE.test(title) ||
    isRankExploreTitle(title) ||
    matchTitleToUnifiedGenre(title, record.bookType === 'comic' ? 'comic' : 'novel') !== null;

  const featuredCandidates = allEntries.filter((e) => FEATURED_TITLE_RE.test(e.title));
  const recognizedEntries = allEntries.filter((e) => isRecognizedChannel(e.title));
  const featuredEntries = (
    featuredCandidates.length > 0
      ? featuredCandidates
      : recognizedEntries.length > 0
        ? recognizedEntries
        : allEntries
  ).slice(0, 6);

  const effectiveRanks =
    rankEntries.length > 0
      ? rankEntries
      : (recognizedEntries.length > 0 ? recognizedEntries : allEntries).slice(0, 6);

  const catCount = categoryGroups.reduce((sum, g) => sum + g.entries.length, 0);
  const summaryParts: string[] = [];
  if (rankEntries.length > 0) summaryParts.push(`${rankEntries.length} 个榜单`);
  if (catCount > 0) summaryParts.push(`${catCount} 个分类`);

  return {
    sourceId: record.id,
    sourceName: record.name,
    bookType: record.bookType,
    engine: 'legado',
    featuredEntries,
    rankEntries: effectiveRanks,
    categoryGroups,
    categoryOptions: [],
    summary: summaryParts.join(' · ') || `${allEntries.length} 个发现频道`,
    hasDedicatedExploreRule: Boolean(raw.ruleExplore?.bookList?.trim()),
    hasAny: allEntries.length > 0,
  };
}

function cleanAuthor(raw: string): string {
  return raw.replace(/^(作者[:：\s]*)/i, '').trim() || '未知作者';
}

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

function resolveDiscoverLink(baseUrl: string, href: string): string | undefined {
  try {
    const base = new URL(baseUrl);
    const url = new URL(href, base);
    if (
      !/^https?:$/.test(url.protocol) ||
      url.origin !== base.origin ||
      url.username ||
      url.password ||
      (url.pathname === base.pathname && url.search === base.search)
    ) {
      return undefined;
    }
    url.hash = '';
    return url.href;
  } catch {
    return undefined;
  }
}

function findDiscoverNextPage(root: AnyNode, baseUrl: string): string | undefined {
  for (const link of selectAll<AnyNode, Element>(`:is(link, a)[rel~="next" i]${ENABLED_LINK_SELECTOR}`, root)) {
    const url = resolveDiscoverLink(baseUrl, link.attribs.href);
    if (url) return url;
  }

  for (const link of selectAll<AnyNode, Element>(`a${ENABLED_LINK_SELECTOR}`, root)) {
    const labels = [link.attribs['aria-label'], link.attribs.title, textContent(link)];
    if (!labels.some((label) => label && NEXT_PAGE_LABEL_RE.test(label.trim()))) continue;
    const url = resolveDiscoverLink(baseUrl, link.attribs.href);
    if (url) return url;
  }
}

function findDiscoverRanking(root: AnyNode, baseUrl: string, sourceId: string): DiscoverEntry | undefined {
  for (const link of selectAll<AnyNode, Element>(`${NAV_LINK_SELECTOR} a${ENABLED_LINK_SELECTOR}`, root)) {
    const title = textContent(link).trim() || link.attribs['aria-label']?.trim() || '';
    if (!isExplicitDiscoverRankTitle(title) || title.length > 24) continue;
    const url = resolveDiscoverLink(baseUrl, link.attribs.href);
    if (url) return { id: `legado:ranking:${sourceId}:${url}`, title, kind: 'legado_ranking_link', url };
  }
}

export async function fetchLegadoExplorePage(
  record: BookSourceRecord,
  entryUrl: string,
  page = 1,
  fetcher: RequestFetcher = executeLegadoRequest,
  options: { timeoutMs?: number; signal?: AbortSignal; nextPageUrl?: string } = {}
): Promise<DiscoverFeedResult> {
  const raw = parseRawLegadoSourceSafe(record);
  if (!raw) {
    throw new Error('无效的 Legado 书源配置');
  }
  const rule = resolveEffectiveExploreRule(raw);
  if (!rule?.bookList) {
    throw new Error(`书源「${record.name}」缺少发现列表解析规则`);
  }

  const supportsPagination = PAGE_TEMPLATE_RE.test(entryUrl);
  const req = buildLegadoRequest(raw.bookSourceUrl, entryUrl, raw.header, {
    key: '',
    page,
  });
  const nextUrl = page > 1 && !supportsPagination && req.method === 'GET' ? options.nextPageUrl : undefined;
  if (nextUrl) req.url = nextUrl;
  const res = await fetcher(req, options.timeoutMs ?? 8000, options.signal);
  if (page > 1 && (supportsPagination || nextUrl) && (res.status === 404 || res.status === 410)) {
    return { items: [], hasMore: false, latencyMs: res.latencyMs };
  }
  if (res.status < 200 || res.status >= 400 || !res.text) {
    throw new Error(`书源请求失败（HTTP ${res.status || '超时'}）`);
  }

  const pageUrl = res.url || req.url;
  const ctx = createEvalContext(res.text, pageUrl);
  const nodes = evaluateListRule(ctx, rule.bookList);
  const items: DiscoverBookItem[] = [];
  const seen = new Set<string>();

  for (const itemCtx of nodes) {
    const title = evaluateStringRule(itemCtx, rule.name);
    const rawBookUrl = evaluateStringRule(itemCtx, rule.bookUrl);
    if (!title || !rawBookUrl) continue;

    const cleanBookUrl = rawBookUrl.replace(/,\s*\{[\s\S]*\}\s*$/, '').trim();
    const bookUrl = resolveUrl(pageUrl, cleanBookUrl);
    const dedupKey = `${title.trim()}::${bookUrl}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);

    const author = cleanAuthor(evaluateStringRule(itemCtx, rule.author));
    const primaryCover = evaluateStringRule(itemCtx, rule.coverUrl);
    let coverUrl = primaryCover ? sanitizeCoverUrl(pageUrl, primaryCover) : null;
    if (!coverUrl && itemCtx.kind === 'html') {
      for (const fallbackRule of [
        'img@data-original',
        'img@data-src',
        'img@data-echo',
        'img@_src',
        'img@src',
      ]) {
        const candidate = evaluateStringRule(itemCtx, fallbackRule);
        const sanitized = candidate ? sanitizeCoverUrl(pageUrl, candidate) : null;
        if (sanitized) {
          coverUrl = sanitized;
          break;
        }
      }
    }
    const intro = htmlToReadableText(evaluateStringRule(itemCtx, rule.intro));
    const latestChapter = evaluateStringRule(itemCtx, rule.lastChapter);
    const kind = evaluateStringRule(itemCtx, rule.kind);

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

  const html = ctx.kind === 'html' && req.method === 'GET' && items.length > 0 ? ctx.htmlNode : undefined;
  const nextPageUrl = html && !supportsPagination ? findDiscoverNextPage(html, pageUrl) : undefined;
  return {
    items,
    hasMore: items.length > 0 && (supportsPagination || Boolean(nextPageUrl)),
    nextPageUrl,
    rankingEntry: html && page === 1 ? findDiscoverRanking(html, pageUrl, record.id) : undefined,
    latencyMs: res.latencyMs,
  };
}
