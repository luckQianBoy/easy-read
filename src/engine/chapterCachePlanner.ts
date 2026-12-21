import type { Chapter } from '@/types/models';

export const PREFETCH_AHEAD_CHAPTERS = 5;

export type BookCacheMode = 'ahead50' | 'all';

/**
 * Computes the uncached chapters to download for a given caching mode.
 * For `all`, prioritizes chapters from `startIndex` onward first so upcoming reading
 * is cached immediately, then backfills earlier chapters `0 .. startIndex - 1`.
 */
export function buildCacheOrder(
  chapters: Chapter[],
  startIndex: number,
  mode: BookCacheMode
): Chapter[] {
  if (chapters.length === 0) return [];
  const safeStart = Math.max(0, Math.min(startIndex, chapters.length - 1));

  if (mode === 'ahead50') {
    const end = Math.min(chapters.length - 1, safeStart + 50);
    const list: Chapter[] = [];
    for (let i = safeStart; i <= end; i++) {
      const ch = chapters[i];
      if (ch && !ch.isCached && ch.url) {
        list.push(ch);
      }
    }
    return list;
  }

  const ordered: Chapter[] = [];
  for (let i = safeStart; i < chapters.length; i++) {
    const ch = chapters[i];
    if (ch && !ch.isCached && ch.url) {
      ordered.push(ch);
    }
  }
  for (let i = 0; i < safeStart; i++) {
    const ch = chapters[i];
    if (ch && !ch.isCached && ch.url) {
      ordered.push(ch);
    }
  }
  return ordered;
}

/**
 * Merges incoming online TOC entries with previously cached chapter records for the same book,
 * preserving `localPath`, `wordCount`, and `isCached` so re-opening a book from search never
 * wipes its cached chapters.
 */
export function mergeOnlineTocWithExistingCache(
  bookId: string,
  tocEntries: { title: string; url: string }[],
  existingChapters: Pick<Chapter, 'chapterIndex' | 'url' | 'localPath' | 'wordCount' | 'isCached'>[]
): Chapter[] {
  const byUrl = new Map<
    string,
    Pick<Chapter, 'chapterIndex' | 'url' | 'localPath' | 'wordCount' | 'isCached'>
  >();
  const byIndex = new Map<
    number,
    Pick<Chapter, 'chapterIndex' | 'url' | 'localPath' | 'wordCount' | 'isCached'>
  >();
  for (const prev of existingChapters) {
    if (!prev.isCached) continue;
    if (prev.url) byUrl.set(prev.url, prev);
    byIndex.set(prev.chapterIndex, prev);
  }

  return tocEntries.map((entry, i) => {
    const matched =
      (entry.url ? byUrl.get(entry.url) : undefined) ??
      (() => {
        const idxHit = byIndex.get(i);
        return idxHit && idxHit.url === entry.url ? idxHit : undefined;
      })();

    return {
      id: `${bookId}_ch_${i}`,
      bookId,
      chapterIndex: i,
      title: entry.title,
      url: entry.url,
      localPath: matched ? matched.localPath : null,
      wordCount: matched ? matched.wordCount : 0,
      isCached: Boolean(matched?.isCached),
    };
  });
}
