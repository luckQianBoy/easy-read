import type {
  DiscoverCapabilities,
  DiscoverCategoryGroup,
  DiscoverEntry,
  DiscoverFeedResult,
} from '@/engine/discoverTypes';
import {
  fetchLegadoExplorePage,
  inspectLegadoDiscoverCapabilities,
  isExplicitDiscoverRankTitle,
} from '@/engine/legadoExplore';
import {
  fetchVeneraCategoryComics,
  fetchVeneraDynamicCategories,
  fetchVeneraExplorePage,
  fetchVeneraRankingPage,
  inspectVeneraDiscoverCapabilities,
  isVeneraSourceRecord,
} from '@/engine/veneraRuntime';
import type { BookSourceRecord } from '@/types/models';

export interface DiscoverableSourceItem {
  source: BookSourceRecord;
  capabilities: DiscoverCapabilities;
}

export interface DiscoverSourceHealth {
  status: 'ok' | 'fail';
  itemCount: number;
  latencyMs: number;
  error?: string;
  checkedAt: number;
}

const CAPABILITIES_CACHE = new Map<string, DiscoverCapabilities | null>();
const DYNAMIC_CATEGORY_CACHE = new Map<
  string,
  { cachedAt: number; groups: DiscoverCategoryGroup[] }
>();
const FEED_CACHE = new Map<string, { cachedAt: number; data: DiscoverFeedResult }>();
const SOURCE_HEALTH_CACHE = new Map<string, DiscoverSourceHealth>();
const FEED_CACHE_TTL_MS = 5 * 60 * 1000;
const DYNAMIC_CATEGORY_TTL_MS = 30 * 60 * 1000;
const HEALTH_TTL_MS = 24 * 60 * 60 * 1000;

// Known overseas / GFW-restricted or login-gated sources (still usable manually with VPN/login,
// but ranked below fast mainland-China direct sources by default).
const OVERSEAS_OR_GATED_RE =
  /(?:picacg|哔咔|jm|禁漫|e[-_]?hentai|ehviewer|nhentai|hitomi|mangadex|wnacg|绅士|hanime|pixiv|komiic|manwa|漫蛙|twitter|blogspot|wordpress|github\.io)/i;

// Known fast China-direct comic sources & high-availability domestic groups
const CN_DIRECT_FAST_RE =
  /(?:baozi|包子|dm5|动漫屋|manhuaren|漫画人|guazimanhua|瓜子|ikmmh|ffppt|飞翔|zaimanhua|再漫画|拷贝|copy_manga)/i;

export function getDiscoverSourceHealth(sourceId: string): DiscoverSourceHealth | null {
  const entry = SOURCE_HEALTH_CACHE.get(sourceId);
  if (!entry) return null;
  if (Date.now() - entry.checkedAt > HEALTH_TTL_MS) return null;
  return entry;
}

export function markDiscoverSourceHealth(
  sourceId: string,
  health: Omit<DiscoverSourceHealth, 'checkedAt'>
): void {
  SOURCE_HEALTH_CACHE.set(sourceId, { ...health, checkedAt: Date.now() });
}

export function hydrateDiscoverSourceHealth(
  persisted: Record<
    string,
    { status: 'ok' | 'fail'; itemCount: number; latencyMs: number; checkedAt: number }
  >
): void {
  const now = Date.now();
  for (const [id, entry] of Object.entries(persisted)) {
    if (!entry || now - entry.checkedAt > HEALTH_TTL_MS) continue;
    if (!SOURCE_HEALTH_CACHE.has(id)) {
      SOURCE_HEALTH_CACHE.set(id, entry);
    }
  }
}

export function exportDiscoverSourceHealth(): Record<
  string,
  { status: 'ok' | 'fail'; itemCount: number; latencyMs: number; checkedAt: number }
> {
  const out: Record<
    string,
    { status: 'ok' | 'fail'; itemCount: number; latencyMs: number; checkedAt: number }
  > = {};
  const now = Date.now();
  for (const [id, entry] of SOURCE_HEALTH_CACHE.entries()) {
    if (now - entry.checkedAt <= HEALTH_TTL_MS) {
      out[id] = {
        status: entry.status,
        itemCount: entry.itemCount,
        latencyMs: entry.latencyMs,
        checkedAt: entry.checkedAt,
      };
    }
  }
  return out;
}

export function getDiscoverCapabilities(record: BookSourceRecord): DiscoverCapabilities | null {
  const cacheKey = `${record.id}:${record.updatedAt}:${record.rawJson.length}`;
  if (CAPABILITIES_CACHE.has(cacheKey)) {
    return CAPABILITIES_CACHE.get(cacheKey) ?? null;
  }

  let caps: DiscoverCapabilities | null = null;
  if (isVeneraSourceRecord(record)) {
    caps = inspectVeneraDiscoverCapabilities(record);
  } else {
    caps = inspectLegadoDiscoverCapabilities(record);
  }
  CAPABILITIES_CACHE.set(cacheKey, caps);
  return caps;
}

export function getDiscoverRankChannels(capabilities: DiscoverCapabilities, fallbackRanking?: DiscoverEntry) {
  const entries = [
    ...capabilities.rankEntries.filter((entry) => entry.kind === 'venera_ranking'),
    ...capabilities.featuredEntries,
    ...capabilities.rankEntries,
  ];
  const rankings: { entry: DiscoverEntry; isRanked: boolean }[] = [];
  const recommendations: typeof rankings = [];

  for (const entry of entries) {
    const isRanked = entry.kind === 'venera_ranking' || isExplicitDiscoverRankTitle(entry.title);
    (isRanked ? rankings : recommendations).push({ entry, isRanked });
  }

  if (entries.length === 0) {
    const entry = capabilities.categoryGroups.find((group) => group.entries.length > 0)?.entries[0];
    if (entry) recommendations.push({ entry, isRanked: false });
  }

  const seen = new Set<string>();
  const channels = [...rankings, ...recommendations].filter(({ entry }) => {
    const target = entry.kind === 'legado_url'
      ? entry.url
      : entry.kind === 'venera_ranking'
        ? entry.veneraRankingOption
        : undefined;
    const key = target == null ? entry.id : `${entry.kind}:${target}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (rankings.length === 0 && fallbackRanking && !channels.some(({ entry }) => entry.url === fallbackRanking.url)) {
    channels.splice(1, 0, { entry: fallbackRanking, isRanked: true });
  }
  return channels;
}

export function scoreDiscoverSource(item: DiscoverableSourceItem): number {
  const { source, capabilities } = item;
  let score = 0;

  // 1. Live / persisted real discover health + real latency (strongest signal!)
  const health = getDiscoverSourceHealth(source.id);
  if (health?.status === 'ok') {
    score += 20_000;
    // Stronger reward for fast < 1500ms direct responses
    const clampedLatency = Math.max(50, Math.min(8000, health.latencyMs || 1500));
    score += Math.round(8000 - clampedLatency);
  } else if (health?.status === 'fail') {
    score -= 20_000;
  }

  // 2. Previously measured connectivity latency from "书源检测"
  if (source.latencyMs != null && source.latencyMs > 0) {
    score += 4000 + Math.max(0, 3000 - Math.min(3000, source.latencyMs));
  } else if (source.latencyMs != null && source.latencyMs < 0) {
    score -= 6000;
  }

  // 3. Mainland China direct-connect friendliness heuristic (for unmeasured sources)
  const ident = `${source.name} ${source.url} ${source.groupName}`;
  if (OVERSEAS_OR_GATED_RE.test(ident)) {
    score -= 3500;
  } else if (capabilities.engine === 'venera' && CN_DIRECT_FAST_RE.test(ident)) {
    score += 1800;
  }

  // 4. Dedicated `ruleExplore` is far more reliable than falling back to `ruleSearch`
  if (capabilities.engine === 'venera' || capabilities.hasDedicatedExploreRule) {
    score += 1200;
  }

  // 5. Prefer curated verified groups over unverified extended dumps
  const group = source.groupName || '';
  if (/直连修复|精选/.test(group)) score += 900;
  else if (/扩充|官方/.test(group)) score -= 500;

  if (source.url.startsWith('https://')) score += 150;

  return score;
}

export function listDiscoverableSources(
  sources: BookSourceRecord[],
  bookType: 'novel' | 'comic'
): DiscoverableSourceItem[] {
  const out: DiscoverableSourceItem[] = [];
  for (const source of sources) {
    if (!source.enabled || source.bookType !== bookType) continue;
    const caps = getDiscoverCapabilities(source);
    if (caps?.hasAny) {
      out.push({ source, capabilities: caps });
    }
  }

  out.sort((a, b) => scoreDiscoverSource(b) - scoreDiscoverSource(a));
  return out;
}

export function buildFeedCacheKey(
  sourceId: string,
  entry: DiscoverEntry,
  page: number,
  filterOptions: string[],
  nextPageUrl?: string
): string {
  return JSON.stringify([sourceId, entry.id, page, filterOptions, nextPageUrl]);
}

export function clearDiscoverFeedCache(): void {
  FEED_CACHE.clear();
  DYNAMIC_CATEGORY_CACHE.clear();
  SOURCE_HEALTH_CACHE.clear();
}

/**
 * Resolves a source's own real category groups: static categories from capabilities
 * merged with live-fetched dynamic categories (for Venera sources with `type: 'dynamic'` loaders).
 */
export async function loadSourceCategoryGroups(
  record: BookSourceRecord,
  capabilities: DiscoverCapabilities,
  options: { forceRefresh?: boolean; timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<DiscoverCategoryGroup[]> {
  if (capabilities.engine !== 'venera' || !capabilities.hasDynamicCategories) {
    return capabilities.categoryGroups;
  }

  const cacheKey = `${record.id}:${record.updatedAt}`;
  if (!options.forceRefresh) {
    const hit = DYNAMIC_CATEGORY_CACHE.get(cacheKey);
    if (hit && Date.now() - hit.cachedAt < DYNAMIC_CATEGORY_TTL_MS) {
      return hit.groups;
    }
  }

  const dynamicGroups = await fetchVeneraDynamicCategories(record, options);
  const merged: DiscoverCategoryGroup[] = [...capabilities.categoryGroups];
  const existingTitles = new Set(merged.map((g) => g.title));
  for (const dg of dynamicGroups) {
    if (existingTitles.has(dg.title)) {
      const target = merged.find((g) => g.title === dg.title);
      if (target) {
        const seenEntry = new Set(target.entries.map((e) => e.title));
        const fresh = dg.entries.filter((e) => !seenEntry.has(e.title));
        target.entries = [...target.entries, ...fresh];
      }
    } else {
      merged.push(dg);
      existingTitles.add(dg.title);
    }
  }

  if (dynamicGroups.length > 0) {
    DYNAMIC_CATEGORY_CACHE.set(cacheKey, { cachedAt: Date.now(), groups: merged });
  }
  return merged;
}

export async function loadDiscoverFeed(
  record: BookSourceRecord,
  entry: DiscoverEntry,
  page = 1,
  filterOptions: string[] = [],
  options: {
    forceRefresh?: boolean;
    timeoutMs?: number;
    signal?: AbortSignal;
    nextPageUrl?: string;
    trackSourceHealth?: boolean;
  } = {}
): Promise<DiscoverFeedResult> {
  const cacheKey = buildFeedCacheKey(record.id, entry, page, filterOptions, options.nextPageUrl);
  const tracksSourceHealth =
    options.trackSourceHealth !== false && page === 1 && entry.kind !== 'legado_ranking_link';
  if (!options.forceRefresh) {
    const hit = FEED_CACHE.get(cacheKey);
    if (hit && Date.now() - hit.cachedAt < FEED_CACHE_TTL_MS) {
      return hit.data;
    }
  }

  try {
    let result: DiscoverFeedResult;
    if (entry.kind === 'venera_explore') {
      result = await fetchVeneraExplorePage(record, entry.veneraExploreIndex ?? 0, page, {
        timeoutMs: options.timeoutMs,
        signal: options.signal,
      });
    } else if (entry.kind === 'venera_category') {
      result = await fetchVeneraCategoryComics(
        record,
        entry.veneraCategory ?? entry.title,
        entry.veneraParam ?? null,
        filterOptions,
        page,
        {
          timeoutMs: options.timeoutMs,
          signal: options.signal,
        }
      );
    } else if (entry.kind === 'venera_ranking') {
      result = await fetchVeneraRankingPage(record, entry.veneraRankingOption ?? '', page, {
        timeoutMs: options.timeoutMs,
        signal: options.signal,
      });
    } else {
      if (!entry.url) {
        throw new Error('缺少发现入口链接');
      }
      result = await fetchLegadoExplorePage(record, entry.url, page, undefined, {
        timeoutMs: options.timeoutMs,
        signal: options.signal,
        nextPageUrl: options.nextPageUrl,
      });
    }

    if (tracksSourceHealth) {
      if (result.items.length > 0) {
        markDiscoverSourceHealth(record.id, {
          status: 'ok',
          itemCount: result.items.length,
          latencyMs: result.latencyMs,
        });
      } else {
        markDiscoverSourceHealth(record.id, {
          status: 'fail',
          itemCount: 0,
          latencyMs: result.latencyMs,
          error: '未解析出作品',
        });
      }
    }

    FEED_CACHE.set(cacheKey, { cachedAt: Date.now(), data: result });
    return result;
  } catch (err) {
    if (!options.signal?.aborted && tracksSourceHealth) {
      markDiscoverSourceHealth(record.id, {
        status: 'fail',
        itemCount: 0,
        latencyMs: -1,
        error: err instanceof Error ? err.message : '请求失败',
      });
    }
    throw err;
  }
}

export interface RaceDiscoverWinner {
  source: BookSourceRecord;
  entry: DiscoverEntry;
  result: DiscoverFeedResult;
}

function pickRandomDistinct<T>(arr: T[], count: number): T[] {
  if (arr.length <= count) return [...arr];
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy.slice(0, count);
}

/** Gather books from several channels and pages of the selected source. */
export async function gatherBlindboxCandidates(
  { source, capabilities }: DiscoverableSourceItem,
  options: {
    forceRefresh?: boolean;
    timeoutMs?: number;
    signal?: AbortSignal;
    onChunk?: (items: DiscoverFeedResult['items']) => void;
  } = {}
): Promise<DiscoverFeedResult['items']> {
  const entries = [
    ...getDiscoverRankChannels(capabilities).map(({ entry }) => entry),
    ...capabilities.categoryGroups.flatMap((group) => group.entries),
  ];
  const [firstEntry, ...otherEntries] = new Map(entries.map((entry) => [entry.id, entry])).values();
  if (!firstEntry) return [];
  const requestOptions = {
    timeoutMs: options.timeoutMs ?? 5500,
    signal: options.signal,
    forceRefresh: options.forceRefresh,
    trackSourceHealth: false,
  };
  const categoryDefaults = capabilities.categoryOptions.map((group) => group.defaultValue);
  const collected: DiscoverFeedResult['items'] = [];
  const collect = (result: DiscoverFeedResult) => {
    if (options.signal?.aborted) return;
    const items = result.items.filter(
      (item) => item.sourceId === source.id && item.bookType === source.bookType
    );
    if (items.length === 0) return;
    collected.push(...items);
    options.onChunk?.(items);
  };

  await Promise.all(
    [firstEntry, ...pickRandomDistinct(otherEntries, 4)].map(async (entry) => {
      if (options.signal?.aborted) return;
      const filters = entry.kind === 'venera_category' ? categoryDefaults : [];
      try {
        const first = await loadDiscoverFeed(source, entry, 1, filters, requestOptions);
        collect(first);
        if (!first.hasMore || options.signal?.aborted) return;
        const maxPage = Math.min(5, first.maxPage ?? 5);
        const page = first.nextPageUrl ? 2 : 2 + Math.floor(Math.random() * (maxPage - 1));
        const more = await loadDiscoverFeed(source, entry, page, filters, {
          ...requestOptions,
          nextPageUrl: first.nextPageUrl,
        });
        collect(more);
      } catch {
        // A failed channel should not discard results from the other channels.
      }
    })
  );

  return collected;
}

/**
 * Races up to `maxCandidates` discover sources concurrently and resolves IMMEDIATELY
 * as soon as the fastest reachable direct-connect source returns non-empty items.
 * Remaining probes finish in the background to populate real latencies for sorting.
 */
export async function raceFastestDiscoverSource(
  candidates: DiscoverableSourceItem[],
  options: {
    maxCandidates?: number;
    timeoutMs?: number;
    signal?: AbortSignal;
    onHealthUpdate?: () => void;
  } = {}
): Promise<RaceDiscoverWinner | null> {
  const limit = options.maxCandidates ?? 5;
  const timeoutMs = options.timeoutMs ?? 5500;
  const batch = candidates
    .filter((item) => getDiscoverSourceHealth(item.source.id)?.status !== 'fail')
    .slice(0, limit);

  if (batch.length === 0) return null;

  return new Promise<RaceDiscoverWinner | null>((resolve) => {
    let settled = false;
    let remaining = batch.length;

    const finishIfAllDone = () => {
      remaining -= 1;
      if (!settled && remaining <= 0) {
        settled = true;
        resolve(null);
      }
    };

    for (const item of batch) {
      const entry = getDiscoverRankChannels(item.capabilities)[0]?.entry;
      if (!entry) {
        finishIfAllDone();
        continue;
      }

      void loadDiscoverFeed(item.source, entry, 1, [], {
        timeoutMs,
        signal: options.signal,
      })
        .then((res) => {
          options.onHealthUpdate?.();
          if (!settled && res.items.length > 0) {
            settled = true;
            resolve({ source: item.source, entry, result: res });
          } else {
            finishIfAllDone();
          }
        })
        .catch(() => {
          options.onHealthUpdate?.();
          finishIfAllDone();
        });
    }
  });
}
