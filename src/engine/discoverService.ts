import type {
  DiscoverCapabilities,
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
const FEED_CACHE = new Map<string, { cachedAt: number; data: DiscoverFeedResult }>();
const SOURCE_HEALTH_CACHE = new Map<string, DiscoverSourceHealth>();
const FEED_CACHE_TTL_MS = 5 * 60 * 1000;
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
  SOURCE_HEALTH_CACHE.clear();
}

export async function loadDiscoverFeed(
  record: BookSourceRecord,
  entry: DiscoverEntry,
  page = 1,
  filterOptions: string[] = [],
  options: { forceRefresh?: boolean; timeoutMs?: number; signal?: AbortSignal; nextPageUrl?: string } = {}
): Promise<DiscoverFeedResult> {
  const cacheKey = buildFeedCacheKey(record.id, entry, page, filterOptions, options.nextPageUrl);
  const tracksSourceHealth = page === 1 && entry.kind !== 'legado_ranking_link';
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

/**
 * Concurrently gathers a large, diverse pool of books/comics across multiple channels,
 * random deeper pages (1..6), and multiple fast healthy sources for the Blindbox feature.
 */
export async function gatherBlindboxCandidates(
  pool: DiscoverableSourceItem[],
  primarySourceId: string | null,
  options: {
    timeoutMs?: number;
    signal?: AbortSignal;
    onChunk?: (items: DiscoverFeedResult['items']) => void;
  } = {}
): Promise<DiscoverFeedResult['items']> {
  const timeoutMs = options.timeoutMs ?? 5500;
  const tasks: { source: BookSourceRecord; entry: DiscoverEntry; page: number }[] = [];
  const usedTaskKeys = new Set<string>();

  const pushTask = (source: BookSourceRecord, entry: DiscoverEntry | undefined, page: number) => {
    if (!entry) return;
    const key = `${source.id}|${entry.id}|p${page}`;
    if (usedTaskKeys.has(key)) return;
    usedTaskKeys.add(key);
    tasks.push({ source, entry, page });
  };

  const healthyPool = pool.filter((item) => getDiscoverSourceHealth(item.source.id)?.status !== 'fail');
  const candidates = healthyPool.length > 0 ? healthyPool : pool;

  const primary =
    (primarySourceId ? candidates.find((x) => x.source.id === primarySourceId) : null) ??
    candidates[0];

  // 1. Pick up to 5 diverse channels / random pages from the primary source
  if (primary) {
    const allEntries = [
      ...primary.capabilities.featuredEntries,
      ...primary.capabilities.rankEntries,
      ...primary.capabilities.categoryGroups.flatMap((g) => g.entries),
    ];
    const uniqueEntries = Array.from(new Map(allEntries.map((e) => [e.id, e])).values());
    const chosen = pickRandomDistinct(uniqueEntries, 5);
    chosen.forEach((entry, idx) => {
      const randomPage = idx === 0 ? 2 : 1 + Math.floor(Math.random() * 5);
      pushTask(primary.source, entry, randomPage);
    });
  }

  // 2. Also mix in up to 4 other fast sources from the ranked pool (different genres / random pages)
  const others = candidates
    .filter((x) => !primary || x.source.id !== primary.source.id)
    .slice(0, 8);
  for (const other of pickRandomDistinct(others, 4)) {
    const entries = [
      ...other.capabilities.featuredEntries,
      ...other.capabilities.rankEntries,
      ...other.capabilities.categoryGroups.flatMap((g) => g.entries),
    ];
    const entry = pickRandomDistinct(entries, 1)[0];
    const randomPage = 1 + Math.floor(Math.random() * 3);
    pushTask(other.source, entry, randomPage);
  }

  const collected: DiscoverFeedResult['items'] = [];
  await Promise.all(
    tasks.map(async (task) => {
      if (options.signal?.aborted) return;
      try {
        const res = await loadDiscoverFeed(task.source, task.entry, task.page, [], {
          timeoutMs,
          signal: options.signal,
        });
        if (!options.signal?.aborted && res.items.length > 0) {
          collected.push(...res.items);
          options.onChunk?.(res.items);
        }
      } catch {
        // Ignore individual failed probes while gathering blindbox pool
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
