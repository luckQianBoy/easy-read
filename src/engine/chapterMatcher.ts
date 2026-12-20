import type { TocEntry } from '@/engine/legadoTypes';

function normalizeChapterTitle(title: string): string {
  return title.replace(/[\s\u3000:：、.\-—_()（）【】]/g, '').toLowerCase();
}

function extractChapterNumber(title: string): number | null {
  const arabicMatch = /(?:第\s*|chapter\s*)(\d+)/i.exec(title);
  if (arabicMatch?.[1]) {
    return Number(arabicMatch[1]);
  }
  const leadingNum = /^\s*(\d+)[\s.、:：]/.exec(title);
  if (leadingNum?.[1]) {
    return Number(leadingNum[1]);
  }
  return null;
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

  const targetNum = extractChapterNumber(currentChapterTitle);
  if (targetNum !== null) {
    const numIdx = newToc.findIndex(
      (entry) => extractChapterNumber(entry.title) === targetNum
    );
    if (numIdx >= 0) return numIdx;
  }

  return Math.max(0, Math.min(fallbackIndex, newToc.length - 1));
}
