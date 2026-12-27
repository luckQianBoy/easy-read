import { describe, expect, it } from 'vitest';

import {
  buildComicSpreadGroups,
  clampWebtoonAspectRatio,
  findSpreadIndexForPage,
  formatSpreadPageLabel,
  getComicModeShortLabel,
  isComicDoubleSpreadActive,
  isComicPagedMode,
  isComicRtlMode,
  isWideSpreadAspectRatio,
  resolveComicPagedTapAction,
  resolveWebtoonPanelWidth,
  shouldAutoSliceUltraTallImage,
} from '@/utils/comicLayout';

describe('comicLayout helpers', () => {
  it('classifies paged, RTL, and tablet double-spread modes accurately', () => {
    expect(isComicPagedMode('vertical')).toBe(false);
    expect(isComicPagedMode('horizontal')).toBe(true);
    expect(isComicPagedMode('rtl')).toBe(true);
    expect(isComicPagedMode('double_rtl')).toBe(true);

    expect(isComicRtlMode('vertical')).toBe(false);
    expect(isComicRtlMode('horizontal')).toBe(false);
    expect(isComicRtlMode('rtl')).toBe(true);
    expect(isComicRtlMode('double_rtl')).toBe(true);

    // Double spread activates whenever user explicitly selects double_rtl
    expect(isComicDoubleSpreadActive('double_rtl', 390)).toBe(true);
    expect(isComicDoubleSpreadActive('double_rtl', 768)).toBe(true);
    expect(isComicDoubleSpreadActive('rtl', 1024)).toBe(false);
  });

  it('supports ultra-tall Korean webtoon aspect ratios without 4.5x squashing', () => {
    // 800x12000 manhwa strip -> ratio 15 (previously crushed to 4.5!)
    expect(clampWebtoonAspectRatio(12000, 800)).toBe(15);
    expect(clampWebtoonAspectRatio(28000, 800)).toBe(30);
    expect(clampWebtoonAspectRatio(100, 1000)).toBe(0.25);

    expect(shouldAutoSliceUltraTallImage(800, 1200)).toBe(false);
    expect(shouldAutoSliceUltraTallImage(800, 6400)).toBe(true);
    expect(shouldAutoSliceUltraTallImage(2400, 4000)).toBe(false);
  });

  it('resolves auto vs explicit Webtoon widths across phone and tablet', () => {
    expect(resolveWebtoonPanelWidth(390, 0)).toBe(390);
    expect(resolveWebtoonPanelWidth(1100, 0)).toBe(760);
    expect(resolveWebtoonPanelWidth(1100, 100)).toBe(1100);
    expect(resolveWebtoonPanelWidth(1000, 65)).toBe(650);
  });

  it('groups double-page spreads with standalone cover and panoramic wide-page detection', () => {
    expect(isWideSpreadAspectRatio(0.7)).toBe(true);
    expect(isWideSpreadAspectRatio(1.4)).toBe(false);

    // 7 pages, page 3 is a wide double-page artwork, coverStandalone = true
    const groups = buildComicSpreadGroups(7, {
      doublePage: true,
      coverStandalone: true,
      widePageIndexes: new Set([3]),
    });

    expect(groups.map((g) => g.pageIndexes)).toEqual([[0], [1, 2], [3], [4, 5], [6]]);
    expect(groups[2].isWideSingle).toBe(true);
    expect(findSpreadIndexForPage(groups, 2)).toBe(1);
    expect(findSpreadIndexForPage(groups, 3)).toBe(2);
    expect(formatSpreadPageLabel(groups[1], 7)).toBe('2-3 / 7');
    expect(formatSpreadPageLabel(groups[2], 7)).toBe('4 / 7');
  });

  it('groups double-page spreads without standalone cover when disabled', () => {
    const groups = buildComicSpreadGroups(5, {
      doublePage: true,
      coverStandalone: false,
    });
    expect(groups.map((g) => g.pageIndexes)).toEqual([[0, 1], [2, 3], [4]]);
  });

  it('reverses left/right tap navigation in RTL modes while preserving center HUD zone', () => {
    // Tablet 1000dp -> edge capped at 150dp
    expect(resolveComicPagedTapAction(80, 1000, 'rtl')).toBe('next_page');
    expect(resolveComicPagedTapAction(920, 1000, 'rtl')).toBe('prev_page');
    expect(resolveComicPagedTapAction(500, 1000, 'rtl')).toBe('toggle_hud');

    expect(resolveComicPagedTapAction(80, 1000, 'double_rtl')).toBe('next_page');
    expect(resolveComicPagedTapAction(920, 1000, 'double_rtl')).toBe('prev_page');

    expect(resolveComicPagedTapAction(80, 1000, 'horizontal')).toBe('prev_page');
    expect(resolveComicPagedTapAction(920, 1000, 'horizontal')).toBe('next_page');
    expect(resolveComicPagedTapAction(80, 1000, 'vertical')).toBe('toggle_hud');

    expect(getComicModeShortLabel('double_rtl', true)).toBe('← 日漫双页');
    expect(getComicModeShortLabel('double_rtl', false)).toBe('← 日漫');
  });
});
