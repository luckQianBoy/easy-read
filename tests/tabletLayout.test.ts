import { describe, expect, it } from 'vitest';

import {
  getComicVerticalPanelWidth,
  getReaderHorizontalPadding,
  getReaderTapZone,
  getResponsiveGridCardWidth,
  getResponsiveGridColumns,
  isTabletViewport,
} from '@/utils/tabletLayout';
import {
  BOTTOM_PULL_TRIGGER_PX,
  computeVerticalOverscroll,
  evaluateTouchEdgePull,
  TOP_PULL_TRIGGER_PX,
} from '@/utils/verticalOverscroll';

describe('tabletLayout helpers', () => {
  it('detects tablet viewports by shortest side >= 600dp', () => {
    expect(isTabletViewport(390, 844)).toBe(false);
    expect(isTabletViewport(430, 932)).toBe(false);
    expect(isTabletViewport(768, 1024)).toBe(true);
    expect(isTabletViewport(1280, 800)).toBe(true);
  });

  it('caps left/right turn zones on tablets so center HUD zone stays generous', () => {
    // Phone (390dp): 24% edge = 93.6dp
    expect(getReaderTapZone(50, 390)).toBe('prev');
    expect(getReaderTapZone(195, 390)).toBe('center');
    expect(getReaderTapZone(350, 390)).toBe('next');

    // Landscape tablet (1200dp): edge capped at 150dp -> 150..1050 is center (75%)
    expect(getReaderTapZone(100, 1200)).toBe('prev');
    expect(getReaderTapZone(180, 1200)).toBe('center');
    expect(getReaderTapZone(600, 1200)).toBe('center');
    expect(getReaderTapZone(1020, 1200)).toBe('center');
    expect(getReaderTapZone(1120, 1200)).toBe('next');

    // Safe fallback for invalid widths
    expect(getReaderTapZone(10, 0)).toBe('center');
  });

  it('centers novel reading column cleanly on tablets while keeping phone padding unchanged', () => {
    expect(getReaderHorizontalPadding(390, 20)).toBe(20);
    expect(getReaderHorizontalPadding(768, 20)).toBeGreaterThanOrEqual(36);
    expect(getReaderHorizontalPadding(1200, 20)).toBe(240);
  });

  it('constrains vertical comic width on wide tablets without affecting phones', () => {
    expect(getComicVerticalPanelWidth(390)).toBe(390);
    expect(getComicVerticalPanelWidth(640)).toBe(640);
    expect(getComicVerticalPanelWidth(1100)).toBe(760);
  });

  it('scales grid columns and card widths responsively across screen sizes', () => {
    expect(getResponsiveGridColumns(390)).toBe(3);
    expect(getResponsiveGridColumns(768)).toBe(4);
    expect(getResponsiveGridColumns(1024)).toBe(5);
    expect(getResponsiveGridColumns(1280)).toBe(6);

    expect(getResponsiveGridCardWidth(390, 3, 16, 12)).toBe(111);
    expect(getResponsiveGridCardWidth(1024, 5, 16, 12)).toBe(188);
  });
});

describe('verticalOverscroll Android touch-delta edge pulls', () => {
  it('recognizes short non-scrollable chapters as simultaneously at top and bottom', () => {
    const res = computeVerticalOverscroll({
      offsetY: 0,
      contentHeight: 800,
      layoutHeight: 800,
    });
    expect(res.isAtTop).toBe(true);
    expect(res.isAtBottom).toBe(true);
    expect(res.maxOffset).toBe(0);
  });

  it('triggers ready_next / ready_prev when pulling vertically past thresholds', () => {
    expect(
      evaluateTouchEdgePull({
        pullUpPx: 20,
        pullDownPx: 0,
        horizontalDriftPx: 4,
        hasNextChapter: true,
        hasPrevChapter: true,
      })
    ).toBe('pulling_next');

    expect(
      evaluateTouchEdgePull({
        pullUpPx: BOTTOM_PULL_TRIGGER_PX,
        pullDownPx: 0,
        horizontalDriftPx: 8,
        hasNextChapter: true,
        hasPrevChapter: true,
      })
    ).toBe('ready_next');

    expect(
      evaluateTouchEdgePull({
        pullUpPx: 0,
        pullDownPx: TOP_PULL_TRIGGER_PX,
        horizontalDriftPx: 10,
        hasNextChapter: true,
        hasPrevChapter: true,
      })
    ).toBe('ready_prev');
  });

  it('ignores horizontal swipes and respects missing adjacent chapters', () => {
    expect(
      evaluateTouchEdgePull({
        pullUpPx: 60,
        pullDownPx: 0,
        horizontalDriftPx: 70,
        hasNextChapter: true,
        hasPrevChapter: true,
      })
    ).toBe('idle');

    expect(
      evaluateTouchEdgePull({
        pullUpPx: 80,
        pullDownPx: 0,
        horizontalDriftPx: 0,
        hasNextChapter: false,
        hasPrevChapter: true,
      })
    ).toBe('idle');
  });
});
