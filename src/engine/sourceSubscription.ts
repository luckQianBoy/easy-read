import { parseLegadoSourceJson } from '@/engine/legadoImporter';
import {
  buildVeneraBookSourceRecord,
  buildVeneraFetchCandidates,
  fetchTextWithMirrors,
  isVeneraJsSourceCode,
  parseVeneraIndexJson,
  parseVeneraSourceEnvelope,
  VENERA_CN_INDEX_URL,
  VENERA_OFFICIAL_INDEX_URL,
} from '@/engine/veneraRuntime';
import type {
  BookSourceRecord,
  SourceSubscription,
  SourceSubscriptionKind,
} from '@/types/models';

export const NOVEL_TICKMAO_FULL_URL =
  'https://cdn.jsdelivr.net/gh/tickmao/Novel@master/sources/legado/full.json';

export const NOVEL_TICKMAO_EXTENDED_URL =
  'https://cdn.jsdelivr.net/gh/tickmao/Novel@master/sources/legado/full-extended.json';

export interface BuiltinSubscriptionPreset {
  id: string;
  name: string;
  description: string;
  url: string;
  kind: SourceSubscriptionKind;
  bookType: 'novel' | 'comic';
  groupName: string;
  defaultSelectedKeys: string[];
  defaultIntervalHours: number;
}

export const VENERA_CN_GROUP_NAME = 'Venera 中文漫画源（直连修复）';
export const VENERA_OFFICIAL_GROUP_NAME = 'Venera 官方漫画源';

export const BUILTIN_SUBSCRIPTION_PRESETS: BuiltinSubscriptionPreset[] = [
  {
    id: 'sub_builtin_tickmao_ext',
    name: 'Tickmao 扩充小说源',
    description: '约 1044 条 · 最全小说源（已包含精选校验源），可搭配检测/精简按需筛选',
    url: NOVEL_TICKMAO_EXTENDED_URL,
    kind: 'legado',
    bookType: 'novel',
    groupName: 'Tickmao 扩充小说源',
    defaultSelectedKeys: [],
    defaultIntervalHours: 24,
  },
  {
    id: 'sub_builtin_venera_cn',
    name: 'Venera 中文直连漫画源',
    description: '64 源全量同步 · 拷贝/包子/动漫屋/漫画人/瓜子/飞翔等国内直连',
    url: VENERA_CN_INDEX_URL,
    kind: 'venera_index',
    bookType: 'comic',
    groupName: VENERA_CN_GROUP_NAME,
    defaultSelectedKeys: [],
    defaultIntervalHours: 24,
  },
  {
    id: 'sub_builtin_venera_official',
    name: 'Venera 官方漫画源',
    description: '33 源全量同步 · 含哔咔 Picacg / 禁漫天堂 JM / 漫蛙（与中文直连重复的源自动保留直连版）',
    url: VENERA_OFFICIAL_INDEX_URL,
    kind: 'venera_index',
    bookType: 'comic',
    groupName: VENERA_OFFICIAL_GROUP_NAME,
    defaultSelectedKeys: [],
    defaultIntervalHours: 72,
  },
];

export const SUBSCRIPTION_INTERVAL_OPTIONS: { hours: number; label: string }[] = [
  { hours: 24, label: '每天' },
  { hours: 72, label: '每 3 天' },
  { hours: 168, label: '每周' },
  { hours: 0, label: '仅手动' },
];

export function stableSubscriptionId(url: string): string {
  const clean = url.trim().toLowerCase();
  let hash = 2166136261;
  for (let i = 0; i < clean.length; i++) {
    hash ^= clean.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `sub_${(hash >>> 0).toString(16)}`;
}

export function createSubscriptionFromPreset(
  preset: BuiltinSubscriptionPreset,
  now = Date.now()
): SourceSubscription {
  return {
    id: preset.id,
    name: preset.name,
    url: preset.url,
    kind: preset.kind,
    bookType: preset.bookType,
    groupName: preset.groupName,
    selectedKeys: [...preset.defaultSelectedKeys],
    intervalHours: preset.defaultIntervalHours,
    autoUpdate: true,
    enabled: true,
    lastSyncedAt: 0,
    lastSourceCount: 0,
    lastError: null,
    createdAt: now,
  };
}

export function isSubscriptionDue(sub: SourceSubscription, now = Date.now()): boolean {
  if (!sub.enabled || !sub.autoUpdate || sub.intervalHours <= 0) return false;
  if (sub.lastSyncedAt <= 0) return true;
  return now - sub.lastSyncedAt >= sub.intervalHours * 3600_000;
}

export function formatRelativeSyncTime(ts: number, now = Date.now()): string {
  if (!ts || ts <= 0) return '尚未同步';
  const diffSec = Math.max(0, Math.floor((now - ts) / 1000));
  if (diffSec < 60) return '刚刚更新';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} 小时前`;
  const diffDay = Math.floor(diffHour / 24);
  return `${diffDay} 天前`;
}

/**
 * Computes the diff when refreshing a subscription group's sources:
 * - Preserves user's manual disable toggle unless the upstream rule actually changed
 *   after a previous unreachable failure (`latencyMs === -1`).
 * - Removes stale sources in the same group that upstream has retired/deleted.
 * - Optionally protects sources already owned by higher-priority groups (e.g. keeping
 *   CN-direct repaired Venera comic sources intact when syncing the official repo).
 */
export function mergeRefreshedGroupSources(
  existingAllSources: BookSourceRecord[],
  incomingRecords: BookSourceRecord[],
  groupName: string,
  options?: {
    skipIfOwnedByGroups?: ReadonlySet<string>;
  }
): { toUpsert: BookSourceRecord[]; toRemoveIds: string[]; skippedDuplicateCount: number } {
  const existingById = new Map<string, BookSourceRecord>();
  const existingInGroup: BookSourceRecord[] = [];
  for (const s of existingAllSources) {
    existingById.set(s.id, s);
    if ((s.groupName?.trim() || '默认分组') === groupName) {
      existingInGroup.push(s);
    }
  }

  const incomingIds = new Set<string>();
  const toUpsert: BookSourceRecord[] = [];
  let skippedDuplicateCount = 0;

  for (const rec of incomingRecords) {
    incomingIds.add(rec.id);
    const prev = existingById.get(rec.id);
    if (!prev) {
      toUpsert.push(rec);
      continue;
    }

    const prevGroup = prev.groupName?.trim() || '默认分组';
    if (
      prevGroup !== groupName &&
      options?.skipIfOwnedByGroups &&
      options.skipIfOwnedByGroups.has(prevGroup)
    ) {
      skippedDuplicateCount += 1;
      continue;
    }

    const ruleChanged = prev.rawJson !== rec.rawJson;
    // Re-enable previously auto-disabled dead source if upstream shipped an updated rule
    const nextEnabled = ruleChanged && prev.latencyMs === -1 ? true : prev.enabled;
    const nextLatency = ruleChanged ? null : prev.latencyMs;
    toUpsert.push({
      ...rec,
      enabled: nextEnabled,
      latencyMs: nextLatency,
    });
  }

  const toRemoveIds = existingInGroup
    .filter((s) => !incomingIds.has(s.id))
    .map((s) => s.id);

  return { toUpsert, toRemoveIds, skippedDuplicateCount };
}

export interface SubscriptionSyncResult {
  toUpsert: BookSourceRecord[];
  toRemoveIds: string[];
  syncedCount: number;
  skippedDuplicateCount: number;
  failedNames: string[];
}

function resolveProtectedOwnerGroups(sub: SourceSubscription): ReadonlySet<string> | undefined {
  const isOfficialVenera =
    sub.id === 'sub_builtin_venera_official' ||
    sub.groupName.trim() === VENERA_OFFICIAL_GROUP_NAME ||
    sub.url.trim().toLowerCase() === VENERA_OFFICIAL_INDEX_URL.toLowerCase();
  if (isOfficialVenera) {
    return new Set([VENERA_CN_GROUP_NAME]);
  }
  return undefined;
}

/**
 * Fetches and parses the latest sources for a single subscription (supports
 * Legado JSON, Venera `index.json` repositories, and single Venera `.js` scripts).
 */
export async function fetchSubscriptionUpdate(
  sub: SourceSubscription,
  existingAllSources: BookSourceRecord[],
  getLatestSources?: () => BookSourceRecord[]
): Promise<SubscriptionSyncResult> {
  const { urls } = buildVeneraFetchCandidates(sub.url);
  const { text, resolvedUrl } = await fetchTextWithMirrors(urls, 14_000);
  const protectedGroups = resolveProtectedOwnerGroups(sub);

  // Build map of existing Venera envelopes by key so login tokens & settings are always preserved!
  const existingVeneraByKey = new Map<string, BookSourceRecord>();
  for (const s of existingAllSources) {
    const env = parseVeneraSourceEnvelope(s);
    if (env?.key) existingVeneraByKey.set(env.key, s);
  }

  // 1. Venera repository `index.json`
  const indexEntries = parseVeneraIndexJson(text, resolvedUrl);
  if (indexEntries && (sub.kind === 'venera_index' || indexEntries.length > 0)) {
    // Seamlessly upgrade legacy built-in partial presets to full sync so users get all sources (including jm & picacg)
    const isLegacyPartialBuiltin =
      (sub.id === 'sub_builtin_venera_cn' && sub.selectedKeys.length === 8) ||
      (sub.id === 'sub_builtin_venera_official' && sub.selectedKeys.length === 6);
    const effectiveKeys = isLegacyPartialBuiltin ? [] : sub.selectedKeys;

    const targetEntries =
      effectiveKeys.length > 0
        ? indexEntries.filter((e) => effectiveKeys.includes(e.key))
        : indexEntries;

    if (targetEntries.length === 0) {
      throw new Error('订阅清单中未匹配到已选漫画源');
    }

    const fetchedRecords: BookSourceRecord[] = [];
    const failedNames: string[] = [];
    let cursor = 0;

    const worker = async () => {
      while (cursor < targetEntries.length) {
        const entry = targetEntries[cursor++];
        try {
          const { text: jsCode, resolvedUrl: jsUrl } = await fetchTextWithMirrors(
            entry.downloadUrls,
            12_000
          );
          const existing = existingVeneraByKey.get(entry.key);
          const rec = buildVeneraBookSourceRecord(jsCode, {
            groupName: sub.groupName,
            sourceUrl: jsUrl,
            fallbackName: entry.name,
            fallbackKey: entry.key,
            fallbackVersion: entry.version,
            existingRawJson: existing?.rawJson,
          });
          fetchedRecords.push(rec);
        } catch {
          failedNames.push(entry.name);
        }
      }
    };

    const workerCount = Math.min(6, targetEntries.length);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));

    if (fetchedRecords.length === 0) {
      throw new Error('所选 Venera 漫画源均下载失败，请检查网络');
    }

    // For partial failures on Venera repos, only remove sources if all succeeded so we don't drop a good source on transient blip
    const latestSources = getLatestSources ? getLatestSources() : existingAllSources;
    const merged = mergeRefreshedGroupSources(latestSources, fetchedRecords, sub.groupName, {
      skipIfOwnedByGroups: protectedGroups,
    });
    return {
      toUpsert: merged.toUpsert,
      toRemoveIds: failedNames.length === 0 ? merged.toRemoveIds : [],
      syncedCount: merged.toUpsert.length,
      skippedDuplicateCount: merged.skippedDuplicateCount,
      failedNames,
    };
  }

  // 2. Single Venera `.js` script
  if (sub.kind === 'venera_single' || isVeneraJsSourceCode(text)) {
    const existingInGroup = existingAllSources.find((s) => s.groupName === sub.groupName);
    const rec = buildVeneraBookSourceRecord(text, {
      groupName: sub.groupName,
      sourceUrl: resolvedUrl,
      existingRawJson: existingInGroup?.rawJson,
    });
    return {
      toUpsert: [rec],
      toRemoveIds: [],
      syncedCount: 1,
      skippedDuplicateCount: 0,
      failedNames: [],
    };
  }

  // 3. Standard Legado 3.0 JSON feed
  const parsed = parseLegadoSourceJson(text, sub.groupName);
  if (parsed.length === 0) {
    throw new Error('订阅链接未返回有效的 Legado 3.0 书源 JSON');
  }

  const latestSources = getLatestSources ? getLatestSources() : existingAllSources;
  const merged = mergeRefreshedGroupSources(latestSources, parsed, sub.groupName, {
    skipIfOwnedByGroups: protectedGroups,
  });
  return {
    toUpsert: merged.toUpsert,
    toRemoveIds: merged.toRemoveIds,
    syncedCount: merged.toUpsert.length,
    skippedDuplicateCount: merged.skippedDuplicateCount,
    failedNames: [],
  };
}
