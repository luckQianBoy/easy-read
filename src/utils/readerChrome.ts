export function formatReaderClock(date: Date = new Date()): string {
  const h = String(date.getHours()).padStart(2, '0');
  const m = String(date.getMinutes()).padStart(2, '0');
  return `${h}:${m}`;
}

/**
 * Formats the reader bottom-left progress label as `14/428 章 · 12.4%`.
 * Includes intra-chapter page progress so the percentage smoothly increases on every page turn.
 */
export function formatChapterProgressFooter(
  chapterIndex: number,
  totalChapters: number,
  pageIndex = 0,
  totalPages = 1
): string {
  const safeTotal = Math.max(1, totalChapters);
  const safeChapIdx = Math.max(0, Math.min(chapterIndex, safeTotal - 1));
  const safePages = Math.max(1, totalPages);
  const safePageIdx = Math.max(0, Math.min(pageIndex, safePages - 1));

  const chapterFraction = (safePageIdx + 1) / safePages;
  const rawPct = ((safeChapIdx + chapterFraction) / safeTotal) * 100;
  const clampedPct = Math.max(0.1, Math.min(100, rawPct));
  const pctStr = clampedPct >= 100 ? '100%' : `${clampedPct.toFixed(1)}%`;

  return `${safeChapIdx + 1}/${safeTotal} 章 · ${pctStr}`;
}

export interface TocSearchChapterLike {
  id: string;
  chapterIndex: number;
  title: string;
}

/**
 * Filters and orders TOC chapters by chapter number or title substring.
 */
export function filterTocChapters<T extends TocSearchChapterLike>(
  chapters: T[],
  query: string,
  reversed: boolean
): T[] {
  const q = query.trim().toLowerCase();
  const matched = !q
    ? [...chapters]
    : chapters.filter(
        (ch) =>
          ch.title.toLowerCase().includes(q) || String(ch.chapterIndex + 1).includes(q)
      );
  return reversed ? matched.reverse() : matched;
}
