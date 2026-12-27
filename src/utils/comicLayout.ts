import type { ComicReadMode } from '@/types/models';
import {
  getComicVerticalPanelWidth,
  getReaderTapZone,
} from '@/utils/tabletLayout';

export const MIN_WEBTOON_ASPECT_RATIO = 0.25;
export const MAX_WEBTOON_ASPECT_RATIO = 30;
export const WIDE_SPREAD_MAX_ASPECT_RATIO = 0.88;
export const ULTRA_TALL_SLICE_HEIGHT_THRESHOLD = 3600;
export const ULTRA_TALL_SLICE_RATIO_THRESHOLD = 3.2;

export interface ComicSpreadGroup {
  id: string;
  /** Logical page indexes (0-based, ascending reading order). */
  pageIndexes: number[];
  /** True when this solo group represents a detected wide panoramic double-page spread. */
  isWideSingle: boolean;
}

export function isComicPagedMode(mode: ComicReadMode): boolean {
  return mode !== 'vertical';
}

export function isComicRtlMode(mode: ComicReadMode): boolean {
  return mode === 'rtl' || mode === 'double_rtl';
}

export function isComicDoubleSpreadActive(mode: ComicReadMode, _stageWidth?: number): boolean {
  return mode === 'double_rtl';
}

/**
 * Computes Webtoon vertical panel width.
 * widthPct === 0 uses the responsive auto width (100% on phone, 760dp centered on tablet).
 * Otherwise applies the explicit 55%-100% stage width preference.
 */
export function resolveWebtoonPanelWidth(stageWidth: number, widthPct: number): number {
  if (!Number.isFinite(stageWidth) || stageWidth <= 0) return 360;
  if (!Number.isFinite(widthPct) || widthPct <= 0) {
    return getComicVerticalPanelWidth(stageWidth);
  }
  const clampedPct = Math.min(100, Math.max(55, widthPct));
  return Math.max(200, Math.round((stageWidth * clampedPct) / 100));
}

/**
 * Clamps aspect ratio (height / width) for Webtoon panels without crushing ultra-tall
 * Korean manhwa strips (e.g. 800x12000 -> ratio 15).
 */
export function clampWebtoonAspectRatio(height: number, width: number): number {
  if (!Number.isFinite(height) || !Number.isFinite(width) || width <= 0 || height <= 0) {
    return 1.38;
  }
  return Math.min(MAX_WEBTOON_ASPECT_RATIO, Math.max(MIN_WEBTOON_ASPECT_RATIO, height / width));
}

/**
 * Returns true if an image is landscape/wide enough to be treated as a panoramic double-page spread.
 */
export function isWideSpreadAspectRatio(aspectRatio: number): boolean {
  return Number.isFinite(aspectRatio) && aspectRatio > 0 && aspectRatio <= WIDE_SPREAD_MAX_ASPECT_RATIO;
}

/**
 * Returns true when an image is tall enough that GPU texture limits could downsample/blur it,
 * warranting automatic vertical slicing in Webtoon mode.
 */
export function shouldAutoSliceUltraTallImage(naturalWidth: number, naturalHeight: number): boolean {
  if (!Number.isFinite(naturalWidth) || !Number.isFinite(naturalHeight)) return false;
  if (naturalWidth <= 0 || naturalHeight <= 0) return false;
  return (
    naturalHeight > ULTRA_TALL_SLICE_HEIGHT_THRESHOLD &&
    naturalHeight / naturalWidth > ULTRA_TALL_SLICE_RATIO_THRESHOLD
  );
}

/**
 * Groups comic pages into single-page or double-page spread entries.
 * - Preserves standalone cover page (page 0) when `coverStandalone` is enabled.
 * - Gives wide panoramic artwork pages their own solo spread so they are never squished into half-width.
 */
export function buildComicSpreadGroups(
  totalPages: number,
  options: {
    doublePage: boolean;
    coverStandalone: boolean;
    widePageIndexes?: ReadonlySet<number>;
  }
): ComicSpreadGroup[] {
  const safeTotal = Math.max(0, Math.floor(totalPages));
  if (safeTotal === 0) return [];

  const { doublePage, coverStandalone, widePageIndexes } = options;
  if (!doublePage) {
    return Array.from({ length: safeTotal }, (_, index) => ({
      id: `p_${index}`,
      pageIndexes: [index],
      isWideSingle: Boolean(widePageIndexes?.has(index)),
    }));
  }

  const groups: ComicSpreadGroup[] = [];
  let cursor = 0;

  if (coverStandalone) {
    groups.push({
      id: 'p_0',
      pageIndexes: [0],
      isWideSingle: Boolean(widePageIndexes?.has(0)),
    });
    cursor = 1;
  }

  while (cursor < safeTotal) {
    const curWide = Boolean(widePageIndexes?.has(cursor));
    if (curWide) {
      groups.push({
        id: `p_${cursor}`,
        pageIndexes: [cursor],
        isWideSingle: true,
      });
      cursor += 1;
      continue;
    }

    const next = cursor + 1;
    if (next < safeTotal && !widePageIndexes?.has(next)) {
      groups.push({
        id: `p_${cursor}_${next}`,
        pageIndexes: [cursor, next],
        isWideSingle: false,
      });
      cursor += 2;
    } else {
      groups.push({
        id: `p_${cursor}`,
        pageIndexes: [cursor],
        isWideSingle: false,
      });
      cursor += 1;
    }
  }

  return groups;
}

export function findSpreadIndexForPage(groups: ComicSpreadGroup[], pageIndex: number): number {
  if (groups.length === 0) return 0;
  const idx = groups.findIndex((g) => g.pageIndexes.includes(pageIndex));
  return idx >= 0 ? idx : Math.max(0, Math.min(groups.length - 1, pageIndex));
}

export function formatSpreadPageLabel(group: ComicSpreadGroup | undefined, totalPages: number): string {
  const safeTotal = Math.max(1, totalPages);
  if (!group || group.pageIndexes.length === 0) {
    return `1 / ${safeTotal}`;
  }
  if (group.pageIndexes.length === 1) {
    return `${group.pageIndexes[0] + 1} / ${safeTotal}`;
  }
  const first = group.pageIndexes[0] + 1;
  const last = group.pageIndexes[group.pageIndexes.length - 1] + 1;
  return `${first}-${last} / ${safeTotal}`;
}

export function resolveComicPagedTapAction(
  tapX: number,
  width: number,
  mode: ComicReadMode
): 'prev_page' | 'next_page' | 'toggle_hud' {
  if (!isComicPagedMode(mode)) return 'toggle_hud';
  const zone = getReaderTapZone(tapX, width);
  if (zone === 'center') return 'toggle_hud';
  const rtl = isComicRtlMode(mode);
  if (zone === 'prev') {
    return rtl ? 'next_page' : 'prev_page';
  }
  return rtl ? 'prev_page' : 'next_page';
}

export function getComicModeShortLabel(mode: ComicReadMode, doubleActive: boolean): string {
  switch (mode) {
    case 'double_rtl':
      return doubleActive ? '← 日漫双页' : '← 日漫';
    case 'rtl':
      return '← 日漫单页';
    case 'horizontal':
      return '左→右';
    case 'vertical':
    default:
      return '条漫';
  }
}

export function getComicModeToastHint(mode: ComicReadMode): string {
  switch (mode) {
    case 'double_rtl':
      return '日漫双页（右→左）：点左边缘/右滑翻下一页 · 双页合页';
    case 'rtl':
      return '日漫单页（右→左）：点左边缘/右滑翻下一页';
    case 'horizontal':
      return '左→右单页：点右边缘/左滑翻下一页';
    case 'vertical':
    default:
      return '条漫模式：上下无缝滚动';
  }
}
