export type OverscrollPullState =
  | 'idle'
  | 'pulling_next'
  | 'ready_next'
  | 'pulling_prev'
  | 'ready_prev';

export const BOTTOM_PULL_TRIGGER_PX = 46;
export const TOP_PULL_TRIGGER_PX = 52;
export const EDGE_PULL_PREVIEW_PX = 14;
export const AT_BOTTOM_FLICK_OVERSCROLL_PX = 32;
export const AT_BOTTOM_FLICK_VELOCITY = 0.55;
export const AT_BOTTOM_TOLERANCE_PX = 40;

export interface ScrollMetricsSnapshot {
  offsetY: number;
  contentHeight: number;
  layoutHeight: number;
  velocityY?: number;
}

/**
 * Computes overscroll distance at the top and bottom edges of a vertical scroll container.
 */
export function computeVerticalOverscroll(m: ScrollMetricsSnapshot): {
  maxOffset: number;
  topOverscroll: number;
  bottomOverscroll: number;
  isAtBottom: boolean;
  isAtTop: boolean;
} {
  const maxOffset = Math.max(0, m.contentHeight - m.layoutHeight);
  const topOverscroll = m.offsetY < 0 ? -m.offsetY : 0;
  const bottomOverscroll = m.offsetY > maxOffset ? m.offsetY - maxOffset : 0;
  const isAtBottom =
    m.layoutHeight > 0 &&
    m.contentHeight > 0 &&
    m.offsetY >= maxOffset - AT_BOTTOM_TOLERANCE_PX;
  const isAtTop = m.offsetY <= AT_BOTTOM_TOLERANCE_PX;
  return { maxOffset, topOverscroll, bottomOverscroll, isAtBottom, isAtTop };
}

/**
 * Evaluates touch-delta edge pull distance (critical on Android where ScrollView clamps
 * contentOffset to [0, maxOffset] with no iOS rubber-band bounce, and on short chapters
 * that do not scroll at all).
 */
export function evaluateTouchEdgePull(params: {
  pullUpPx: number;
  pullDownPx: number;
  horizontalDriftPx: number;
  hasNextChapter: boolean;
  hasPrevChapter: boolean;
}): OverscrollPullState {
  const { pullUpPx, pullDownPx, horizontalDriftPx, hasNextChapter, hasPrevChapter } = params;
  const dominantVertical = Math.max(pullUpPx, pullDownPx);
  if (dominantVertical <= EDGE_PULL_PREVIEW_PX || dominantVertical < horizontalDriftPx * 1.15) {
    return 'idle';
  }
  if (hasNextChapter && pullUpPx >= pullDownPx && pullUpPx > EDGE_PULL_PREVIEW_PX) {
    return pullUpPx >= BOTTOM_PULL_TRIGGER_PX ? 'ready_next' : 'pulling_next';
  }
  if (hasPrevChapter && pullDownPx > pullUpPx && pullDownPx > EDGE_PULL_PREVIEW_PX) {
    return pullDownPx >= TOP_PULL_TRIGGER_PX ? 'ready_prev' : 'pulling_prev';
  }
  return 'idle';
}

/**
 * Evaluates whether releasing a vertical drag should jump to the next or previous chapter.
 */
export function evaluateOverscrollRelease(params: {
  metrics: ScrollMetricsSnapshot;
  dragStartedAtBottom: boolean;
  dragStartedAtTop: boolean;
  armedState: OverscrollPullState;
  hasNextChapter: boolean;
  hasPrevChapter: boolean;
}): 'next' | 'prev' | null {
  const {
    metrics,
    dragStartedAtBottom,
    dragStartedAtTop,
    armedState,
    hasNextChapter,
    hasPrevChapter,
  } = params;
  const { bottomOverscroll, topOverscroll } = computeVerticalOverscroll(metrics);
  const velocityY = metrics.velocityY ?? 0;

  if (hasNextChapter) {
    if (armedState === 'ready_next' || bottomOverscroll >= BOTTOM_PULL_TRIGGER_PX) {
      return 'next';
    }
    if (
      dragStartedAtBottom &&
      (bottomOverscroll >= AT_BOTTOM_FLICK_OVERSCROLL_PX || velocityY >= AT_BOTTOM_FLICK_VELOCITY)
    ) {
      return 'next';
    }
  }

  if (hasPrevChapter) {
    if (armedState === 'ready_prev' || topOverscroll >= TOP_PULL_TRIGGER_PX) {
      return 'prev';
    }
    if (dragStartedAtTop && topOverscroll >= 44 && velocityY <= -AT_BOTTOM_FLICK_VELOCITY) {
      return 'prev';
    }
  }

  return null;
}
