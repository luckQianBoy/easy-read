export type OverscrollPullState =
  | 'idle'
  | 'pulling_next'
  | 'ready_next'
  | 'pulling_prev'
  | 'ready_prev';

export const BOTTOM_PULL_TRIGGER_PX = 52;
export const TOP_PULL_TRIGGER_PX = 68;
export const AT_BOTTOM_FLICK_OVERSCROLL_PX = 32;
export const AT_BOTTOM_FLICK_VELOCITY = 0.55;
export const AT_BOTTOM_TOLERANCE_PX = 24;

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
  const isAtBottom = m.layoutHeight > 0 && m.offsetY >= maxOffset - AT_BOTTOM_TOLERANCE_PX;
  const isAtTop = m.offsetY <= AT_BOTTOM_TOLERANCE_PX;
  return { maxOffset, topOverscroll, bottomOverscroll, isAtBottom, isAtTop };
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
