import type { TocEntry } from '@/engine/legadoTypes';
import { extractChapterOrderNumber, normalizeTocChapters } from '@/engine/tocNormalizer';
import type { Book, Chapter } from '@/types/models';

export function findSourceSwitchChapterIndex(
  chapters: Chapter[],
  chapterIndex: number,
  next: TocEntry[],
  latestNovelChapter?: string
): number {
  const isNovel = latestNovelChapter !== undefined;
  const current = isNovel && chapterIndex === 0
    ? normalizeTocChapters(chapters, latestNovelChapter)[0]
    : chapters[chapterIndex];
  const fallbackIndex = isNovel && chapterIndex >= next.length ? 0 : chapterIndex;
  return findMatchingChapterIndex(next, current?.title ?? '', fallbackIndex);
}

export function remapReadingPosition(
  book: Pick<Book, 'bookType' | 'currentChapterIndex' | 'currentPageIndex'>,
  previous: Chapter[],
  next: Chapter[],
  latestChapter: string
): { chapterIndex: number; pageIndex: number } {
  const chapterIndex = Math.max(0, Math.min(book.currentChapterIndex, next.length - 1));
  const current = previous[book.currentChapterIndex];
  if (!current || !next.length || book.bookType !== 'novel') {
    return { chapterIndex, pageIndex: book.currentPageIndex };
  }

  // Restore the beginning when an older catalog opened on the latest chapter.
  const firstChanged = current.url !== next[0].url || current.title !== next[0].title;
  if (book.currentChapterIndex === 0 && firstChanged &&
    normalizeTocChapters(previous, latestChapter)[0] !== current) {
    return { chapterIndex: 0, pageIndex: 0 };
  }

  const matches = next.filter(({ url }) => current.url && url === current.url);
  const matched = matches.length === 1
    ? matches[0]
    : matches.find(({ title }) => title === current.title);
  if (matched) {
    return { chapterIndex: matched.chapterIndex, pageIndex: book.currentPageIndex };
  }
  if (book.currentChapterIndex >= next.length) return { chapterIndex: 0, pageIndex: 0 };
  return { chapterIndex, pageIndex: next[chapterIndex].title === current.title ? book.currentPageIndex : 0 };
}

function normalizeChapterTitle(title: string): string {
  return title.replace(/[\s\u3000:：、.\-—_()（）【】]/g, '').toLowerCase();
}

/**
 * Matches the user's current reading position against a new book source's TOC
 * using normalized title match -> chapter number match -> clamped fallback index.
 */
export function findMatchingChapterIndex(
  newToc: TocEntry[],
  currentChapterTitle: string,
  fallbackIndex: number
): number {
  if (newToc.length === 0) return 0;

  const targetNorm = normalizeChapterTitle(currentChapterTitle);
  if (targetNorm) {
    const exactIdx = newToc.findIndex(
      (entry) => normalizeChapterTitle(entry.title) === targetNorm
    );
    if (exactIdx >= 0) return exactIdx;
  }

  const targetNum = extractChapterOrderNumber(currentChapterTitle);
  if (targetNum !== null) {
    const numIdx = newToc.findIndex(
      (entry) => extractChapterOrderNumber(entry.title) === targetNum
    );
    if (numIdx >= 0) return numIdx;
  }

  return Math.max(0, Math.min(fallbackIndex, newToc.length - 1));
}
