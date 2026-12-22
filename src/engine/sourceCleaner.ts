import { parseVeneraSourceEnvelope } from '@/engine/veneraRuntime';
import type { BookSourceRecord, SourceSubscription } from '@/types/models';

export type ConsolidationGroupMode = 'single_group' | 'by_type';

export interface SourceConsolidationPlan {
  toUpsert: BookSourceRecord[];
  toRemoveIds: string[];
  deadRemovedCount: number;
  disabledRemovedCount: number;
  duplicateRemovedCount: number;
  finalCount: number;
}

function canonicalSourceKey(record: BookSourceRecord): string {
  const venera = parseVeneraSourceEnvelope(record);
  if (venera?.key) {
    return `venera:${venera.key.trim().toLowerCase()}`;
  }

  const rawUrl = (record.url || '').split('#')[0].trim().toLowerCase();
  const normalizedUrl = rawUrl
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .replace(/\/+$/, '');
  if (normalizedUrl) {
    return `legado:${record.bookType}:${normalizedUrl}`;
  }
  return `name:${record.bookType}:${record.name.trim().toLowerCase()}`;
}

function scoreSourceKeepPriority(record: BookSourceRecord): number {
  let score = 0;
  const venera = parseVeneraSourceEnvelope(record);
  if (venera?.isLogged) score += 10_000;
  if (record.enabled) score += 1_000;
  if (record.latencyMs != null && record.latencyMs > 0) {
    score += 500 + Math.max(0, 300 - Math.min(300, Math.floor(record.latencyMs / 20)));
  } else if (record.latencyMs === -1) {
    score -= 2_000;
  }
  return score;
}

/**
 * Plans a safe, deterministic book-source cleanup & consolidation:
 * - Removes confirmed-dead (`latencyMs === -1`) and optionally disabled sources
 * - Deduplicates identical domains / Venera keys while preserving logged-in & fastest copies
 * - Merges remaining sources into either 1 unified group or 2 clean Novel/Comic groups
 */
export function planSourceConsolidation(
  sources: BookSourceRecord[],
  options: {
    mode: ConsolidationGroupMode;
    removeDead?: boolean;
    removeDisabled?: boolean;
    singleGroupName?: string;
  }
): SourceConsolidationPlan {
  const removeDead = options.removeDead ?? true;
  const removeDisabled = options.removeDisabled ?? true;
  const singleGroupName = options.singleGroupName?.trim() || '精选书源';

  const toRemoveSet = new Set<string>();
  let deadRemovedCount = 0;
  let disabledRemovedCount = 0;
  let duplicateRemovedCount = 0;

  const survivors: BookSourceRecord[] = [];
  for (const s of sources) {
    if (removeDead && s.latencyMs === -1) {
      toRemoveSet.add(s.id);
      deadRemovedCount++;
      continue;
    }
    if (removeDisabled && !s.enabled) {
      toRemoveSet.add(s.id);
      disabledRemovedCount++;
      continue;
    }
    survivors.push(s);
  }

  // Deduplicate by canonical URL/key, keeping the highest-priority record
  const bestByKey = new Map<string, BookSourceRecord>();
  for (const s of survivors) {
    const key = canonicalSourceKey(s);
    const existing = bestByKey.get(key);
    if (!existing) {
      bestByKey.set(key, s);
      continue;
    }
    const sScore = scoreSourceKeepPriority(s);
    const eScore = scoreSourceKeepPriority(existing);
    if (sScore > eScore || (sScore === eScore && s.updatedAt > existing.updatedAt)) {
      toRemoveSet.add(existing.id);
      bestByKey.set(key, s);
    } else {
      toRemoveSet.add(s.id);
    }
    duplicateRemovedCount++;
  }

  const now = Date.now();
  const toUpsert: BookSourceRecord[] = [];
  for (const kept of bestByKey.values()) {
    const targetGroup =
      options.mode === 'single_group'
        ? singleGroupName
        : kept.bookType === 'comic'
          ? '精选漫画源'
          : kept.bookType === 'audio'
            ? '精选有声源'
            : '精选小说源';
    toUpsert.push({
      ...kept,
      groupName: targetGroup,
      updatedAt: now,
    });
  }

  return {
    toUpsert,
    toRemoveIds: Array.from(toRemoveSet),
    deadRemovedCount,
    disabledRemovedCount,
    duplicateRemovedCount,
    finalCount: toUpsert.length,
  };
}

export interface SubscriptionReconciliationPlan {
  keptSubscriptions: SourceSubscription[];
  toUpdate: SourceSubscription[];
  toDeleteIds: string[];
}

/**
 * Keeps source subscriptions synchronized after sources are deleted or consolidated:
 * - Updates `lastSourceCount` to the real remaining count in each subscription's group.
 * - Automatically removes subscriptions whose group now has 0 local sources so users
 *   don't have to manually unsubscribe and deleted groups never resurrect on next auto-sync.
 */
export function reconcileSubscriptionsWithSources(
  remainingSources: BookSourceRecord[],
  subscriptions: SourceSubscription[],
  affectedGroups?: Set<string>
): SubscriptionReconciliationPlan {
  const countByGroup = new Map<string, number>();
  for (const s of remainingSources) {
    const g = s.groupName?.trim() || '默认分组';
    countByGroup.set(g, (countByGroup.get(g) ?? 0) + 1);
  }

  const keptSubscriptions: SourceSubscription[] = [];
  const toUpdate: SourceSubscription[] = [];
  const toDeleteIds: string[] = [];

  for (const sub of subscriptions) {
    const g = sub.groupName?.trim() || '默认分组';
    const isTargeted = affectedGroups ? affectedGroups.has(g) : sub.lastSyncedAt > 0;
    if (!isTargeted) {
      keptSubscriptions.push(sub);
      continue;
    }

    const remaining = countByGroup.get(g) ?? 0;
    if (remaining === 0) {
      toDeleteIds.push(sub.id);
      continue;
    }

    if (sub.lastSourceCount !== remaining) {
      const updated = { ...sub, lastSourceCount: remaining };
      toUpdate.push(updated);
      keptSubscriptions.push(updated);
    } else {
      keptSubscriptions.push(sub);
    }
  }

  return { keptSubscriptions, toUpdate, toDeleteIds };
}
