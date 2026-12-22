import * as Haptics from 'expo-haptics';
import { useCallback, useEffect, useRef, useState } from 'react';
import { type NativeScrollEvent, type NativeSyntheticEvent, Platform } from 'react-native';

import {
  BOTTOM_PULL_TRIGGER_PX,
  computeVerticalOverscroll,
  evaluateOverscrollRelease,
  type OverscrollPullState,
  TOP_PULL_TRIGGER_PX,
} from '@/utils/verticalOverscroll';

const CHAPTER_JUMP_COOLDOWN_MS = 650;

function triggerLightHaptic() {
  if (Platform.OS === 'web') return;
  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined);
}

/**
 * Enables pull-past-bottom -> next chapter and pull-past-top -> previous chapter
 * for vertical `ScrollView` / `FlatList` readers (novels & comics).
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

  useEffect(() => {
    draggingRef.current = false;
    dragStartedAtBottomRef.current = false;
    dragStartedAtTopRef.current = false;
    pullStateRef.current = 'idle';
  }, [resetKey]);

  const onScrollBeginDrag = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      if (!enabled) return;
      draggingRef.current = true;
      const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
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
      if (!enabled || !draggingRef.current) return;
      const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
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

      if (pullStateRef.current !== 'idle') {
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
      updatePullState('idle');

      if (!enabled || !wasDragging) return;

      const now = Date.now();
      if (now - lastJumpAtRef.current < CHAPTER_JUMP_COOLDOWN_MS) return;

      const { contentOffset, contentSize, layoutMeasurement, velocity } = e.nativeEvent;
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

      if (action === 'next') {
        lastJumpAtRef.current = now;
        onNextChapter();
      } else if (action === 'prev') {
        lastJumpAtRef.current = now;
        onPrevChapter();
      }
    },
    [enabled, hasNextChapter, hasPrevChapter, onNextChapter, onPrevChapter, updatePullState]
  );

  return {
    pullState,
    onScrollBeginDrag,
    onScroll,
    onScrollEndDrag,
  };
}
