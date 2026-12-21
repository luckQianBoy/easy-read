import type { TocEntry } from '@/engine/legadoTypes';
import { extractChapterOrderNumber } from '@/engine/tocNormalizer';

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
