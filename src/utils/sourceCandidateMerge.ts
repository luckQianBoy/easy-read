import type { SearchBookCandidate } from '@/engine/legadoTypes';

/**
 * Appends newly discovered source candidates strictly to the end of `prev`
 * without ever moving or re-sorting already-displayed rows.
 *
 * If an incoming candidate matches an already-present `sourceId` whose latency
 * was seeded at `0` (current active source), updates its metadata in-place.
 * Safely supports multiple candidates from the SAME `sourceId` with different `bookUrl`s
 * (e.g. same title by different authors on one site) without out-of-bounds access.
 */
export function mergeStableSourceCandidates(
  prev: SearchBookCandidate[],
  incoming: SearchBookCandidate[]
): SearchBookCandidate[] {
  if (!Array.isArray(incoming) || incoming.length === 0) return prev;
  const next = [...prev];
  const prevIndexBySourceId = new Map<string, number>();
  const existingKeys = new Set<string>();

  for (let idx = 0; idx < next.length; idx++) {
    const c = next[idx];
    if (!c) continue;
    if (!prevIndexBySourceId.has(c.sourceId)) {
      prevIndexBySourceId.set(c.sourceId, idx);
    }
    existingKeys.add(`${c.sourceId}:${c.bookUrl}`);
  }

  const additions: SearchBookCandidate[] = [];
  let updatedInPlace = false;

  for (const cand of incoming) {
    if (!cand || !cand.sourceId || !cand.bookUrl) continue;
    const key = `${cand.sourceId}:${cand.bookUrl}`;
    if (existingKeys.has(key)) {
      const idx = prevIndexBySourceId.get(cand.sourceId);
      if (idx != null && idx < next.length && next[idx].latencyMs === 0 && cand.latencyMs > 0) {
        next[idx] = {
          ...next[idx],
          latestChapter: cand.latestChapter || next[idx].latestChapter,
          latencyMs: cand.latencyMs,
        };
        updatedInPlace = true;
      }
      continue;
    }

    const sameSrcIdx = prevIndexBySourceId.get(cand.sourceId);
    if (sameSrcIdx != null && sameSrcIdx < next.length && next[sameSrcIdx].latencyMs === 0) {
      next[sameSrcIdx] = {
        ...next[sameSrcIdx],
        latestChapter: cand.latestChapter || next[sameSrcIdx].latestChapter,
        latencyMs: cand.latencyMs,
      };
      existingKeys.add(key);
      updatedInPlace = true;
      continue;
    }

    existingKeys.add(key);
    additions.push(cand);
  }

  if (additions.length === 0) {
    return updatedInPlace ? next : prev;
  }
  additions.sort((a, b) => a.latencyMs - b.latencyMs);
  return [...next, ...additions];
}
