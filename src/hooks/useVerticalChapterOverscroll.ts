import * as Haptics from 'expo-haptics';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  type GestureResponderEvent,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Platform,
} from 'react-native';

import {
  BOTTOM_PULL_TRIGGER_PX,
  computeVerticalOverscroll,
  evaluateOverscrollRelease,
  evaluateTouchEdgePull,
  type OverscrollPullState,
  TOP_PULL_TRIGGER_PX,
} from '@/utils/verticalOverscroll';

const CHAPTER_JUMP_COOLDOWN_MS = 650;
const DRAG_TAP_SUPPRESS_PX = 14;
const DRAG_TAP_SUPPRESS_WINDOW_MS = 280;

function triggerLightHaptic() {
  if (Platform.OS === 'web') return;
  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined);
}

/**
 * Enables pull-past-bottom -> next chapter and pull-past-top -> previous chapter
 * for vertical `ScrollView` / `FlatList` readers (novels & comics).
 *
 * Works seamlessly on BOTH iOS (rubber-band contentOffset bounce) and Android
 * (clamped ScrollView edges + short non-scrollable chapters via simultaneous gesture
 * coordinate tracking that Android's native ScrollView cannot cancel).
 */
export function useVerticalChapterOverscroll(options: {
  enabled: boolean;
  resetKey: string;
  hasPrevChapter: boolean;
  hasNextChapter: boolean;
  onPrevChapter: () => void;
  onNextChapter: () => void;
}) {
  const { enabled, resetKey, hasPrevChapter, hasNextChapter, onPrevChapter, onNextChapter } =
    options;

  const [pullEntry, setPullEntry] = useState<{ key: string; state: OverscrollPullState }>({
    key: resetKey,
    state: 'idle',
  });
  const pullState: OverscrollPullState = pullEntry.key === resetKey ? pullEntry.state : 'idle';
  const pullStateRef = useRef<OverscrollPullState>('idle');
  const draggingRef = useRef(false);
  const dragStartedAtBottomRef = useRef(false);
  const dragStartedAtTopRef = useRef(false);
  const lastJumpAtRef = useRef(0);
  const lastDragEndAtRef = useRef(0);

  // Live scroll viewport metrics for Android clamped-edge & short-chapter touch detection
  const metricsRef = useRef({
    offsetY: 0,
    contentHeight: 0,
    layoutHeight: 0,
  });

  // Coordinate-based edge tracking state (compatible with both RNGH Gesture.Pan and RN touch events)
  const touchActiveRef = useRef(false);
  const touchStartXRef = useRef(0);
  const touchStartYRef = useRef(0);
  const bottomEdgeAnchorYRef = useRef<number | null>(null);
  const topEdgeAnchorYRef = useRef<number | null>(null);
  const touchMovedBeyondTapRef = useRef(false);

  const updatePullState = useCallback(
    (next: OverscrollPullState) => {
      if (pullStateRef.current === next) return;
      if (
        (next === 'ready_next' && pullStateRef.current !== 'ready_next') ||
        (next === 'ready_prev' && pullStateRef.current !== 'ready_prev')
      ) {
        triggerLightHaptic();
      }
      pullStateRef.current = next;
      setPullEntry({ key: resetKey, state: next });
    },
    [resetKey]
  );

  const triggerChapterJump = useCallback(
    (action: 'next' | 'prev') => {
      const now = Date.now();
      if (now - lastJumpAtRef.current < CHAPTER_JUMP_COOLDOWN_MS) return;
      lastJumpAtRef.current = now;
      lastDragEndAtRef.current = now;
      if (action === 'next') onNextChapter();
      else onPrevChapter();
    },
    [onNextChapter, onPrevChapter]
  );

  useEffect(() => {
    draggingRef.current = false;
    dragStartedAtBottomRef.current = false;
    dragStartedAtTopRef.current = false;
    touchActiveRef.current = false;
    bottomEdgeAnchorYRef.current = null;
    topEdgeAnchorYRef.current = null;
    touchMovedBeyondTapRef.current = false;
    pullStateRef.current = 'idle';
    metricsRef.current.offsetY = 0;
  }, [resetKey]);

  const syncScrollOffset = useCallback((offsetY: number) => {
    if (Number.isFinite(offsetY)) {
      metricsRef.current.offsetY = Math.max(0, offsetY);
    }
  }, []);

  const onViewportLayout = useCallback((e: LayoutChangeEvent) => {
    const h = e.nativeEvent.layout.height;
    if (h > 0) {
      metricsRef.current.layoutHeight = h;
    }
  }, []);

  const onContentHeightChange = useCallback((contentHeight: number) => {
    if (contentHeight >= 0) {
      metricsRef.current.contentHeight = contentHeight;
    }
  }, []);

  const onScrollBeginDrag = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      if (!enabled) return;
      draggingRef.current = true;
      const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
      metricsRef.current = {
        offsetY: contentOffset.y,
        contentHeight: contentSize.height,
        layoutHeight: layoutMeasurement.height,
      };
      const { isAtBottom, isAtTop } = computeVerticalOverscroll({
        offsetY: contentOffset.y,
        contentHeight: contentSize.height,
        layoutHeight: layoutMeasurement.height,
      });
      dragStartedAtBottomRef.current = isAtBottom;
      dragStartedAtTopRef.current = isAtTop;
    },
    [enabled]
  );

  const onScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
      metricsRef.current = {
        offsetY: contentOffset.y,
        contentHeight: contentSize.height,
        layoutHeight: layoutMeasurement.height,
      };
      if (!enabled || !draggingRef.current) return;
      const { bottomOverscroll, topOverscroll } = computeVerticalOverscroll({
        offsetY: contentOffset.y,
        contentHeight: contentSize.height,
        layoutHeight: layoutMeasurement.height,
      });

      if (hasNextChapter && bottomOverscroll > 6) {
        updatePullState(
          bottomOverscroll >= BOTTOM_PULL_TRIGGER_PX ? 'ready_next' : 'pulling_next'
        );
        return;
      }

      if (hasPrevChapter && topOverscroll > 10) {
        updatePullState(topOverscroll >= TOP_PULL_TRIGGER_PX ? 'ready_prev' : 'pulling_prev');
        return;
      }

      if (pullStateRef.current !== 'idle' && !touchActiveRef.current) {
        updatePullState('idle');
      }
    },
    [enabled, hasNextChapter, hasPrevChapter, updatePullState]
  );

  const onScrollEndDrag = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      const wasDragging = draggingRef.current;
      const startedAtBottom = dragStartedAtBottomRef.current;
      const startedAtTop = dragStartedAtTopRef.current;
      const armedState = pullStateRef.current;

      draggingRef.current = false;
      dragStartedAtBottomRef.current = false;
      dragStartedAtTopRef.current = false;

      if (!enabled || !wasDragging) {
        if (!touchActiveRef.current) updatePullState('idle');
        return;
      }

      const { contentOffset, contentSize, layoutMeasurement, velocity } = e.nativeEvent;
      metricsRef.current = {
        offsetY: contentOffset.y,
        contentHeight: contentSize.height,
        layoutHeight: layoutMeasurement.height,
      };
      const action = evaluateOverscrollRelease({
        metrics: {
          offsetY: contentOffset.y,
          contentHeight: contentSize.height,
          layoutHeight: layoutMeasurement.height,
          velocityY: velocity?.y,
        },
        dragStartedAtBottom: startedAtBottom,
        dragStartedAtTop: startedAtTop,
        armedState,
        hasNextChapter,
        hasPrevChapter,
      });

      updatePullState('idle');
      if (action) {
        triggerChapterJump(action);
      }
    },
    [enabled, hasNextChapter, hasPrevChapter, triggerChapterJump, updatePullState]
  );

  const beginEdgeTracking = useCallback(
    (pageX: number, pageY: number) => {
      if (!enabled) return;
      touchActiveRef.current = true;
      touchStartXRef.current = pageX;
      touchStartYRef.current = pageY;
      touchMovedBeyondTapRef.current = false;

      const { isAtBottom, isAtTop } = computeVerticalOverscroll(metricsRef.current);
      const layoutKnown = metricsRef.current.layoutHeight > 0;
      bottomEdgeAnchorYRef.current =
        isAtBottom || (!layoutKnown && metricsRef.current.offsetY <= 0) ? pageY : null;
      topEdgeAnchorYRef.current = isAtTop ? pageY : null;
    },
    [enabled]
  );

  const updateEdgeTracking = useCallback(
    (pageX: number, pageY: number) => {
      if (!enabled || !touchActiveRef.current) return;
      const dx = Math.abs(pageX - touchStartXRef.current);
      const dyTotal = Math.abs(pageY - touchStartYRef.current);
      if (dx > DRAG_TAP_SUPPRESS_PX || dyTotal > DRAG_TAP_SUPPRESS_PX) {
        touchMovedBeyondTapRef.current = true;
      }

      // iOS already provides native rubber-band overscroll via onScroll; let coordinate tracking
      // handle Android (clamped ScrollView edges) and non-scrollable short chapters everywhere.
      const { isAtBottom, isAtTop, maxOffset } = computeVerticalOverscroll(metricsRef.current);
      const isShortNonScrollable = maxOffset <= 4;
      if (Platform.OS === 'ios' && !isShortNonScrollable) {
        return;
      }

      if (isAtBottom) {
        if (bottomEdgeAnchorYRef.current === null) {
          bottomEdgeAnchorYRef.current = pageY;
        }
      } else {
        bottomEdgeAnchorYRef.current = null;
      }

      if (isAtTop) {
        if (topEdgeAnchorYRef.current === null) {
          topEdgeAnchorYRef.current = pageY;
        }
      } else {
        topEdgeAnchorYRef.current = null;
      }

      const pullUpPx =
        bottomEdgeAnchorYRef.current !== null
          ? Math.max(0, bottomEdgeAnchorYRef.current - pageY)
          : 0;
      const pullDownPx =
        topEdgeAnchorYRef.current !== null ? Math.max(0, pageY - topEdgeAnchorYRef.current) : 0;

      const nextState = evaluateTouchEdgePull({
        pullUpPx,
        pullDownPx,
        horizontalDriftPx: dx,
        hasNextChapter,
        hasPrevChapter,
      });
      updatePullState(nextState);
    },
    [enabled, hasNextChapter, hasPrevChapter, updatePullState]
  );

  const endEdgeTracking = useCallback(
    (pageX?: number, pageY?: number, cancelled = false) => {
      const wasActive = touchActiveRef.current;
      const moved = touchMovedBeyondTapRef.current;
      const armedState = pullStateRef.current;
      const bottomAnchor = bottomEdgeAnchorYRef.current;
      const topAnchor = topEdgeAnchorYRef.current;
      const startX = touchStartXRef.current;

      touchActiveRef.current = false;
      bottomEdgeAnchorYRef.current = null;
      topEdgeAnchorYRef.current = null;
      touchMovedBeyondTapRef.current = false;

      if (moved) {
        lastDragEndAtRef.current = Date.now();
      }

      if (!enabled || !wasActive || cancelled) {
        updatePullState('idle');
        return;
      }

      let action: 'next' | 'prev' | null = null;
      if (armedState === 'ready_next' && hasNextChapter) {
        action = 'next';
      } else if (armedState === 'ready_prev' && hasPrevChapter) {
        action = 'prev';
      } else if (typeof pageX === 'number' && typeof pageY === 'number') {
        const dx = Math.abs(pageX - startX);
        const pullUpPx = bottomAnchor !== null ? Math.max(0, bottomAnchor - pageY) : 0;
        const pullDownPx = topAnchor !== null ? Math.max(0, pageY - topAnchor) : 0;
        const finalState = evaluateTouchEdgePull({
          pullUpPx,
          pullDownPx,
          horizontalDriftPx: dx,
          hasNextChapter,
          hasPrevChapter,
        });
        if (finalState === 'ready_next') action = 'next';
        else if (finalState === 'ready_prev') action = 'prev';
      }

      updatePullState('idle');
      if (action) {
        triggerChapterJump(action);
      }
    },
    [enabled, hasNextChapter, hasPrevChapter, triggerChapterJump, updatePullState]
  );

  const isPullArmed = useCallback(
    () => pullStateRef.current === 'ready_next' || pullStateRef.current === 'ready_prev',
    []
  );

  const onTouchStart = useCallback(
    (e: GestureResponderEvent) => {
      if (!enabled) return;
      if (e.nativeEvent.touches && e.nativeEvent.touches.length > 1) {
        touchActiveRef.current = false;
        return;
      }
      beginEdgeTracking(e.nativeEvent.pageX, e.nativeEvent.pageY);
    },
    [enabled, beginEdgeTracking]
  );

  const onTouchMove = useCallback(
    (e: GestureResponderEvent) => {
      if (!enabled || !touchActiveRef.current) return;
      if (e.nativeEvent.touches && e.nativeEvent.touches.length > 1) {
        touchActiveRef.current = false;
        updatePullState('idle');
        return;
      }
      updateEdgeTracking(e.nativeEvent.pageX, e.nativeEvent.pageY);
    },
    [enabled, updateEdgeTracking, updatePullState]
  );

  const onTouchEnd = useCallback(
    (e: GestureResponderEvent) => {
      endEdgeTracking(e.nativeEvent.pageX, e.nativeEvent.pageY, false);
    },
    [endEdgeTracking]
  );

  const onTouchCancel = useCallback(() => {
    endEdgeTracking(undefined, undefined, true);
  }, [endEdgeTracking]);

  const shouldIgnoreTap = useCallback(() => {
    return Date.now() - lastDragEndAtRef.current < DRAG_TAP_SUPPRESS_WINDOW_MS;
  }, []);

  return {
    pullState,
    syncScrollOffset,
    beginEdgeTracking,
    updateEdgeTracking,
    endEdgeTracking,
    isPullArmed,
    onViewportLayout,
    onContentHeightChange,
    onScrollBeginDrag,
    onScroll,
    onScrollEndDrag,
    onTouchStart,
    onTouchMove,
    onTouchEnd,
    onTouchCancel,
    shouldIgnoreTap,
  };
}
