import * as Haptics from 'expo-haptics';
import { type ComponentRef, useCallback, useEffect, useMemo, useRef } from 'react';
import {
  AppState,
  type LayoutChangeEvent,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  cancelAnimation,
  Easing,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';

import {
  getParagraphStartIndex,
  PARAGRAPH_INDENT,
  ReaderPageSheet,
  ReaderParagraph,
} from '@/components/reader/ReaderPageSheet';
import {
  isSkiaPageCurlSupported,
  SkiaPageCurlStage,
} from '@/components/reader/SkiaPageCurlStage';
import type { ReaderThemeConfig } from '@/constants/reader-themes';
import { useVerticalChapterOverscroll } from '@/hooks/useVerticalChapterOverscroll';
import { splitParagraphs, type ReaderPage, type TtsSegment } from '@/parsers/paginator';
import type { PageTurnMode } from '@/types/models';
import { getReaderTapZone } from '@/utils/tabletLayout';
import {
  EasyPageCurlView,
  isNativePageCurlAvailable,
} from '../../../modules/easy-page-curl';

export interface PageTurnStageProps {
  mode: PageTurnMode;
  theme: ReaderThemeConfig;
  fontSize: number;
  lineHeight: number;
  horizontalPadding: number;
  fontFamily?: string;
  width: number;
  height: number;
  chapterKey?: string;
  chapterTitle: string;
  fullText: string;
  currentPage: ReaderPage;
  prevPage: ReaderPage | null;
  nextPage: ReaderPage | null;
  hasPrevChapter: boolean;
  hasNextChapter: boolean;
  scrollInitialAnchor?: 'top' | 'bottom';
  hudOpen: boolean;
  ttsHighlight?: TtsSegment | null;
  onNextPage: (steps?: number) => void;
  onPrevPage: (steps?: number) => void;
  onNextChapter: () => void;
  onPrevChapter: () => void;
  onCloseHud: () => void;
  onToggleHud: () => void;
  onVisibleParagraphChange?: (paraIndex: number) => void;
  onSpeakParagraph?: (paraIndex: number) => void;
  onLongPressParagraph?: (paraText: string) => void;
}

const pageBlockRectsMap = new WeakMap<
  ReaderPage,
  Record<number, { y: number; height: number }>
>();

function getPaperBackColor(theme: ReaderThemeConfig): string {
  switch (theme.id) {
    case 'sepia':
      return '#E8DCB9';
    case 'green':
      return '#CBE0C6';
    case 'dark':
      return '#1E1E22';
    case 'light':
    default:
      return '#F0F0F2';
  }
}

function SoftEdgeShadow() {
  return (
    <View pointerEvents="none" style={styles.shadowStripWrap}>
      <View style={[styles.shadowLayer, { width: 4, backgroundColor: 'rgba(0,0,0,0.13)' }]} />
      <View style={[styles.shadowLayer, { width: 5, backgroundColor: 'rgba(0,0,0,0.06)' }]} />
      <View style={[styles.shadowLayer, { width: 6, backgroundColor: 'rgba(0,0,0,0.02)' }]} />
    </View>
  );
}

function VerticalScrollStage(props: PageTurnStageProps) {
  const {
    theme,
    fontSize,
    lineHeight,
    horizontalPadding,
    fontFamily,
    height,
    chapterKey,
    chapterTitle,
    fullText,
    hasPrevChapter,
    hasNextChapter,
    scrollInitialAnchor = 'top',
    hudOpen,
    ttsHighlight,
    onPrevChapter,
    onNextChapter,
    onCloseHud,
    onToggleHud,
    onVisibleParagraphChange,
    onSpeakParagraph,
    onLongPressParagraph,
  } = props;

  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const viewportHeightRef = useRef(height);
  const paraYRef = useRef<Record<number, number>>({});
  const lastReportedParaRef = useRef(-1);
  const isUserDraggingRef = useRef(false);
  const pendingScrollToBottomRef = useRef(false);
  const bottomSettleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Key strictly by chapter identity (not purified text length) so adding/toggling
  // purification rules in-place never resets scroll position back to chapter top.
  const chapterResetKey = chapterKey ?? chapterTitle;

  const {
    pullState,
    syncScrollOffset,
    beginEdgeTracking,
    updateEdgeTracking,
    endEdgeTracking,
    onViewportLayout,
    onContentHeightChange,
    onScrollBeginDrag,
    onScroll,
    onScrollEndDrag,
    shouldIgnoreTap,
  } = useVerticalChapterOverscroll({
    enabled: true,
    resetKey: chapterResetKey,
    hasPrevChapter,
    hasNextChapter,
    onPrevChapter,
    onNextChapter,
  });

  // Passive Gesture.Manual() never activates (so it NEVER blocks or intercepts ScrollView
  // scrolling on Android), yet receives raw touch coordinates even when Android's ScrollView
  // is actively scrolling or clamped at top/bottom edges.
  // Pair Gesture.Native() with passive non-activating Gesture.Manual() directly on ScrollView:
  // 1) Gesture.Native() delivers touches to Android ReactScrollView inside RNGH's `passingTouch`
  //    pass, so ScrollView's `requestDisallowInterceptTouchEvent(true)` NEVER cancels our
  //    Gesture.Manual() observer mid-drag (which previously made pull hints flash and vanish).
  // 2) Gesture.Manual() never calls manager.activate(), so native scrolling is never blocked.
  const verticalScrollGesture = useMemo(() => {
    const nativeScroll = Gesture.Native().shouldCancelWhenOutside(false);
    const edgeObserver = Gesture.Manual()
      .runOnJS(true)
      .onTouchesDown((e) => {
        if (e.numberOfTouches > 1) {
          endEdgeTracking(undefined, undefined, true);
          return;
        }
        const t = e.changedTouches[0] ?? e.allTouches[0];
        if (t) beginEdgeTracking(t.absoluteX, t.absoluteY);
      })
      .onTouchesMove((e) => {
        if (e.numberOfTouches > 1) {
          endEdgeTracking(undefined, undefined, true);
          return;
        }
        const t = e.changedTouches[0] ?? e.allTouches[0];
        if (t) updateEdgeTracking(t.absoluteX, t.absoluteY);
      })
      .onTouchesUp((e) => {
        const t = e.changedTouches[0] ?? e.allTouches[0];
        endEdgeTracking(t?.absoluteX, t?.absoluteY, false);
      })
      .onTouchesCancelled(() => {
        endEdgeTracking(undefined, undefined, true);
      });
    return Gesture.Simultaneous(nativeScroll, edgeObserver);
  }, [beginEdgeTracking, updateEdgeTracking, endEdgeTracking]);

  const paragraphs = useMemo(() => splitParagraphs(fullText), [fullText]);
  const paragraphsLengthRef = useRef(paragraphs.length);
  const linePx = Math.round(fontSize * lineHeight);

  useEffect(() => {
    paragraphsLengthRef.current = paragraphs.length;
  }, [paragraphs.length]);

  useEffect(() => {
    viewportHeightRef.current = height;
  }, [height]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState !== 'active') {
        isUserDraggingRef.current = false;
        endEdgeTracking(undefined, undefined, true);
      }
    });
    return () => sub.remove();
  }, [endEdgeTracking]);

  useEffect(() => {
    paraYRef.current = {};
    isUserDraggingRef.current = false;
    if (bottomSettleTimerRef.current) {
      clearTimeout(bottomSettleTimerRef.current);
      bottomSettleTimerRef.current = null;
    }
    const extraTimers: ReturnType<typeof setTimeout>[] = [];
    if (scrollInitialAnchor === 'bottom') {
      pendingScrollToBottomRef.current = true;
      const lastIdx = Math.max(0, paragraphsLengthRef.current - 1);
      lastReportedParaRef.current = lastIdx;
      onVisibleParagraphChange?.(lastIdx);
      const jumpBottom = () => {
        if (pendingScrollToBottomRef.current) {
          scrollRef.current?.scrollToEnd({ animated: false });
        }
      };
      // Multi-pass bottom anchor covers both cached chapters (same contentHeight) and fresh Android Fabric layouts.
      requestAnimationFrame(jumpBottom);
      extraTimers.push(setTimeout(jumpBottom, 60));
      extraTimers.push(setTimeout(jumpBottom, 180));
      extraTimers.push(setTimeout(jumpBottom, 340));
      bottomSettleTimerRef.current = setTimeout(() => {
        pendingScrollToBottomRef.current = false;
        bottomSettleTimerRef.current = null;
      }, 480);
    } else {
      pendingScrollToBottomRef.current = false;
      lastReportedParaRef.current = 0;
      onVisibleParagraphChange?.(0);
      syncScrollOffset(0);
      scrollRef.current?.scrollTo({ y: 0, animated: false });
    }
    return () => {
      extraTimers.forEach(clearTimeout);
      if (bottomSettleTimerRef.current) {
        clearTimeout(bottomSettleTimerRef.current);
        bottomSettleTimerRef.current = null;
      }
    };
  }, [chapterResetKey, scrollInitialAnchor, onVisibleParagraphChange, syncScrollOffset]);

  const activeMatch = (() => {
    if (!ttsHighlight || ttsHighlight.isTitle) return null;
    if (
      typeof ttsHighlight.paraIndex === 'number' &&
      ttsHighlight.paraIndex >= 0 &&
      ttsHighlight.paraIndex < paragraphs.length
    ) {
      const para = paragraphs[ttsHighlight.paraIndex];
      const start = Math.max(0, Math.min(ttsHighlight.paraStartOffset ?? 0, para.length));
      const end = Math.max(start, Math.min(ttsHighlight.paraEndOffset ?? para.length, para.length));
      if (end > start) {
        return { paraIdx: ttsHighlight.paraIndex, start, end };
      }
    }
    if (!ttsHighlight.text) return null;
    for (let i = 0; i < paragraphs.length; i++) {
      const idx = paragraphs[i].indexOf(ttsHighlight.text);
      if (idx >= 0) {
        return { paraIdx: i, start: idx, end: idx + ttsHighlight.text.length };
      }
    }
    return null;
  })();

  const activeParaIdx = activeMatch?.paraIdx ?? -1;

  useEffect(() => {
    if (isUserDraggingRef.current) return;
    if (ttsHighlight?.isTitle) {
      scrollRef.current?.scrollTo({ y: 0, animated: true });
      return;
    }
    if (activeParaIdx >= 0) {
      const y = paraYRef.current[activeParaIdx];
      if (typeof y === 'number') {
        scrollRef.current?.scrollTo({ y: Math.max(0, y - height * 0.28), animated: true });
      }
    }
  }, [activeParaIdx, ttsHighlight?.isTitle, height]);

  const bottomPullHint = !hasNextChapter
    ? '已经是最后一章喵，先歇会儿吧 (=^-ω-^=)'
    : pullState === 'ready_next'
      ? '松手就翻到下一章喵 (=´∇｀=)'
      : '已经到底喵~ 继续上拉看下一章 (=^･ω･^=)';

  const topPullHint =
    hasPrevChapter && (pullState === 'pulling_prev' || pullState === 'ready_prev')
      ? pullState === 'ready_prev'
        ? '松手就回上一章喵 (=ﾟωﾟ)ﾉ'
        : '往下拉可以回上一章喵 (ﾐⓛᆽⓛﾐ)'
      : null;

  const bottomPullBanner =
    hasNextChapter && (pullState === 'pulling_next' || pullState === 'ready_next')
      ? pullState === 'ready_next'
        ? '松手就翻到下一章喵 (=´∇｀=)'
        : '继续上拉翻到下一章喵 (=^･ω･^=)'
      : null;

  return (
    <View
      style={[styles.scrollContainer, { backgroundColor: theme.background }]}
      onLayout={(e) => {
        if (e.nativeEvent.layout.height > 0) {
          viewportHeightRef.current = e.nativeEvent.layout.height;
        }
        onViewportLayout(e);
      }}>
      {topPullHint && (
        <View
          pointerEvents="none"
          style={[
            styles.overscrollBannerTop,
            {
              backgroundColor:
                pullState === 'ready_prev' ? theme.accent : theme.hudBackground,
              borderColor: theme.border,
            },
          ]}>
          <Text
            style={{
              color: pullState === 'ready_prev' ? '#FFFFFF' : theme.subText,
              fontSize: 12,
              fontWeight: '600',
            }}>
            {topPullHint}
          </Text>
        </View>
      )}
      {bottomPullBanner && (
        <View
          pointerEvents="none"
          style={[
            styles.overscrollBannerBottom,
            {
              backgroundColor:
                pullState === 'ready_next' ? theme.accent : theme.hudBackground,
              borderColor: theme.border,
            },
          ]}>
          <Text
            style={{
              color: pullState === 'ready_next' ? '#FFFFFF' : theme.subText,
              fontSize: 12,
              fontWeight: '600',
            }}>
            {bottomPullBanner}
          </Text>
        </View>
      )}
      {/* On iOS, native UIScrollView bounces directly; attaching RNGH Gesture.Manual() on iOS
          can wedge UIScrollView scrolling when iOS App Switcher interrupts active touches. */}
      {Platform.OS === 'android' ? (
        <GestureDetector gesture={verticalScrollGesture}>
          <ScrollView
            ref={scrollRef}
          style={[styles.scrollContainer, { backgroundColor: theme.background }]}
          contentContainerStyle={{
            flexGrow: 1,
            paddingTop: 10,
            paddingBottom: 24,
          }}
          bounces
          alwaysBounceVertical
          overScrollMode={Platform.OS === 'android' ? 'never' : 'auto'}
          scrollEventThrottle={16}
          onContentSizeChange={(_w, contentH) => {
            onContentHeightChange(contentH);
            if (pendingScrollToBottomRef.current && contentH > 0) {
              const targetY = Math.max(0, contentH - (viewportHeightRef.current || height));
              syncScrollOffset(targetY);
              scrollRef.current?.scrollTo({
                y: targetY,
                animated: false,
              });
              requestAnimationFrame(() => {
                if (pendingScrollToBottomRef.current) {
                  scrollRef.current?.scrollTo({
                    y: targetY,
                    animated: false,
                  });
                }
              });
              if (bottomSettleTimerRef.current) {
                clearTimeout(bottomSettleTimerRef.current);
              }
              bottomSettleTimerRef.current = setTimeout(() => {
                pendingScrollToBottomRef.current = false;
                bottomSettleTimerRef.current = null;
              }, 420);
            }
          }}
          onScrollBeginDrag={(e) => {
            isUserDraggingRef.current = true;
            pendingScrollToBottomRef.current = false;
            if (bottomSettleTimerRef.current) {
              clearTimeout(bottomSettleTimerRef.current);
              bottomSettleTimerRef.current = null;
            }
            onScrollBeginDrag(e);
            if (hudOpen) onCloseHud();
          }}
        onScroll={(e) => {
          onScroll(e);
          if (!onVisibleParagraphChange || paragraphs.length === 0) return;
          const offsetY = Math.max(0, e.nativeEvent.contentOffset.y);
          let bestIdx = 0;
          for (let i = 0; i < paragraphs.length; i++) {
            const y = paraYRef.current[i];
            if (typeof y === 'number') {
              if (y >= offsetY - 12) {
                bestIdx = i;
                break;
              }
              bestIdx = i;
            }
          }
          if (bestIdx !== lastReportedParaRef.current) {
            lastReportedParaRef.current = bestIdx;
            onVisibleParagraphChange(bestIdx);
          }
        }}
        onScrollEndDrag={(e) => {
          isUserDraggingRef.current = false;
          onScrollEndDrag(e);
        }}
        showsVerticalScrollIndicator={false}>
      <Pressable
        onPress={() => {
          if (shouldIgnoreTap()) return;
          onToggleHud();
        }}
        style={{
          flexGrow: 1,
          paddingHorizontal: horizontalPadding,
        }}
        accessible={onSpeakParagraph ? false : undefined}>
        <Text
          style={[
            styles.chapterTitle,
            {
              color: theme.text,
              fontSize: fontSize + 5,
              lineHeight: Math.round((fontSize + 5) * 1.4),
              fontFamily,
            },
          ]}>
          {ttsHighlight?.isTitle ? (
            <Text style={{ backgroundColor: theme.ttsHighlight }}>{chapterTitle}</Text>
          ) : (
            chapterTitle
          )}
        </Text>
        {paragraphs.map((para, idx) => {
          const hit = activeMatch && activeMatch.paraIdx === idx ? activeMatch : null;
          const isPlaceholder = para === '（本章暂无内容）';
          const wrapForLongPress = Boolean(onLongPressParagraph && !isPlaceholder);
          const handleParaLayout = (e: LayoutChangeEvent) => {
            paraYRef.current[idx] = e.nativeEvent.layout.y;
          };
          const node = (
            <ReaderParagraph
              key={idx}
              text={PARAGRAPH_INDENT + para}
              theme={theme}
              fontSize={fontSize}
              linePx={linePx}
              horizontalPadding={horizontalPadding}
              fontFamily={fontFamily}
              marginBottom={14}
              highlight={
                hit
                  ? {
                      start: hit.start + PARAGRAPH_INDENT.length,
                      end: hit.end + PARAGRAPH_INDENT.length,
                    }
                  : null
              }
              paraIndex={isPlaceholder ? -1 : idx}
              onSpeakParagraph={onSpeakParagraph}
              onLayout={wrapForLongPress ? undefined : handleParaLayout}
            />
          );
          if (!wrapForLongPress) return node;
          return (
            <Pressable
              key={idx}
              delayLongPress={480}
              onLayout={handleParaLayout}
              onPress={() => {
                if (shouldIgnoreTap()) return;
                onToggleHud();
              }}
              onLongPress={() => {
                if (Platform.OS !== 'web') {
                  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => undefined);
                }
                onLongPressParagraph?.(para);
              }}>
              {node}
            </Pressable>
          );
        })}
      </Pressable>

      <View
        style={[
          styles.scrollPullHintRow,
          { borderTopColor: theme.border, paddingHorizontal: horizontalPadding },
        ]}>
        <Text
          style={{
            color: pullState === 'ready_next' ? theme.accent : theme.subText,
            fontSize: 12,
            fontWeight: pullState === 'ready_next' ? '700' : '500',
          }}>
          {bottomPullHint}
        </Text>
        {(hasPrevChapter || hasNextChapter) && (
          <View style={styles.scrollChapterBtnRow}>
            <Pressable
              disabled={!hasPrevChapter}
              onPress={(e) => {
                e.stopPropagation();
                if (hasPrevChapter) onPrevChapter();
              }}
              style={[
                styles.scrollChapterBtn,
                { borderColor: theme.border, opacity: hasPrevChapter ? 1 : 0.4 },
              ]}>
              <Text style={[styles.scrollChapterBtnText, { color: theme.text }]}>上一章</Text>
            </Pressable>
            <Pressable
              disabled={!hasNextChapter}
              onPress={(e) => {
                e.stopPropagation();
                if (hasNextChapter) onNextChapter();
              }}
              style={[
                styles.scrollChapterBtn,
                hasNextChapter
                  ? { backgroundColor: theme.accent, borderColor: theme.accent }
                  : { borderColor: theme.border, opacity: 0.4 },
              ]}>
              <Text
                style={[
                  styles.scrollChapterBtnText,
                  { color: hasNextChapter ? '#FFFFFF' : theme.text },
                ]}>
                下一章
              </Text>
            </Pressable>
          </View>
        )}
      </View>
      </ScrollView>
        </GestureDetector>
      ) : (
        <ScrollView
          ref={scrollRef}
          style={[styles.scrollContainer, { backgroundColor: theme.background }]}
          contentContainerStyle={{
            flexGrow: 1,
            paddingTop: 10,
            paddingBottom: 24,
          }}
          bounces
          alwaysBounceVertical
          scrollEventThrottle={16}
          onContentSizeChange={(_w, contentH) => {
            onContentHeightChange(contentH);
            if (pendingScrollToBottomRef.current && contentH > 0) {
              const targetY = Math.max(0, contentH - (viewportHeightRef.current || height));
              syncScrollOffset(targetY);
              scrollRef.current?.scrollTo({
                y: targetY,
                animated: false,
              });
              requestAnimationFrame(() => {
                if (pendingScrollToBottomRef.current) {
                  scrollRef.current?.scrollTo({
                    y: targetY,
                    animated: false,
                  });
                }
              });
              if (bottomSettleTimerRef.current) {
                clearTimeout(bottomSettleTimerRef.current);
              }
              bottomSettleTimerRef.current = setTimeout(() => {
                pendingScrollToBottomRef.current = false;
                bottomSettleTimerRef.current = null;
              }, 420);
            }
          }}
          onScrollBeginDrag={(e) => {
            isUserDraggingRef.current = true;
            pendingScrollToBottomRef.current = false;
            if (bottomSettleTimerRef.current) {
              clearTimeout(bottomSettleTimerRef.current);
              bottomSettleTimerRef.current = null;
            }
            onScrollBeginDrag(e);
            if (hudOpen) onCloseHud();
          }}
          onScroll={(e) => {
            onScroll(e);
            if (!onVisibleParagraphChange || paragraphs.length === 0) return;
            const offsetY = Math.max(0, e.nativeEvent.contentOffset.y);
            let bestIdx = 0;
            for (let i = 0; i < paragraphs.length; i++) {
              const y = paraYRef.current[i];
              if (typeof y === 'number') {
                if (y >= offsetY - 12) {
                  bestIdx = i;
                  break;
                }
                bestIdx = i;
              }
            }
            if (bestIdx !== lastReportedParaRef.current) {
              lastReportedParaRef.current = bestIdx;
              onVisibleParagraphChange(bestIdx);
            }
          }}
          onScrollEndDrag={(e) => {
            isUserDraggingRef.current = false;
            onScrollEndDrag(e);
          }}
          showsVerticalScrollIndicator={false}>
          <Pressable
            onPress={() => {
              if (shouldIgnoreTap()) return;
              onToggleHud();
            }}
            style={{
              flexGrow: 1,
              paddingHorizontal: horizontalPadding,
            }}
            accessible={onSpeakParagraph ? false : undefined}>
            <Text
              style={[
                styles.chapterTitle,
                {
                  color: theme.text,
                  fontSize: fontSize + 5,
                  lineHeight: Math.round((fontSize + 5) * 1.4),
                  fontFamily,
                },
              ]}>
              {ttsHighlight?.isTitle ? (
                <Text style={{ backgroundColor: theme.ttsHighlight }}>{chapterTitle}</Text>
              ) : (
                chapterTitle
              )}
            </Text>
            {paragraphs.map((para, idx) => {
              const hit = activeMatch && activeMatch.paraIdx === idx ? activeMatch : null;
              const isPlaceholder = para === '（本章暂无内容）';
              const wrapForLongPress = Boolean(onLongPressParagraph && !isPlaceholder);
              const handleParaLayout = (e: LayoutChangeEvent) => {
                paraYRef.current[idx] = e.nativeEvent.layout.y;
              };
              const node = (
                <ReaderParagraph
                  key={idx}
                  text={PARAGRAPH_INDENT + para}
                  theme={theme}
                  fontSize={fontSize}
                  linePx={linePx}
                  horizontalPadding={horizontalPadding}
                  fontFamily={fontFamily}
                  marginBottom={14}
                  highlight={
                    hit
                      ? {
                          start: hit.start + PARAGRAPH_INDENT.length,
                          end: hit.end + PARAGRAPH_INDENT.length,
                        }
                      : null
                  }
                  paraIndex={isPlaceholder ? -1 : idx}
                  onSpeakParagraph={onSpeakParagraph}
                  onLayout={wrapForLongPress ? undefined : handleParaLayout}
                />
              );
              if (!wrapForLongPress) return node;
              return (
                <Pressable
                  key={idx}
                  delayLongPress={480}
                  onLayout={handleParaLayout}
                  onPress={() => {
                    if (shouldIgnoreTap()) return;
                    onToggleHud();
                  }}
                  onLongPress={() => {
                    if (Platform.OS !== 'web') {
                      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => undefined);
                    }
                    onLongPressParagraph?.(para);
                  }}>
                  {node}
                </Pressable>
              );
            })}
          </Pressable>
          <View
            style={[
              styles.scrollPullHintRow,
              { borderTopColor: theme.border, paddingHorizontal: horizontalPadding },
            ]}>
            <Text
              style={{
                color: pullState === 'ready_next' ? theme.accent : theme.subText,
                fontSize: 12,
                fontWeight: pullState === 'ready_next' ? '700' : '500',
              }}>
              {bottomPullHint}
            </Text>
            {(hasPrevChapter || hasNextChapter) && (
              <View style={styles.scrollChapterBtnRow}>
                <Pressable
                  disabled={!hasPrevChapter}
                  onPress={(e) => {
                    e.stopPropagation();
                    if (hasPrevChapter) onPrevChapter();
                  }}
                  style={[
                    styles.scrollChapterBtn,
                    { borderColor: theme.border, opacity: hasPrevChapter ? 1 : 0.4 },
                  ]}>
                  <Text style={[styles.scrollChapterBtnText, { color: theme.text }]}>上一章</Text>
                </Pressable>
                <Pressable
                  disabled={!hasNextChapter}
                  onPress={(e) => {
                    e.stopPropagation();
                    if (hasNextChapter) onNextChapter();
                  }}
                  style={[
                    styles.scrollChapterBtn,
                    hasNextChapter
                      ? { backgroundColor: theme.accent, borderColor: theme.accent }
                      : { borderColor: theme.border, opacity: 0.4 },
                  ]}>
                  <Text
                    style={[
                      styles.scrollChapterBtnText,
                      { color: hasNextChapter ? '#FFFFFF' : theme.text },
                    ]}>
                    下一章
                  </Text>
                </Pressable>
              </View>
            )}
          </View>
        </ScrollView>
      )}
    </View>
  );
}

function HorizontalPageStage(props: PageTurnStageProps) {
  const {
    mode,
    theme,
    fontSize,
    lineHeight,
    horizontalPadding,
    width,
    currentPage,
    prevPage,
    nextPage,
    hasPrevChapter,
    hasNextChapter,
    hudOpen,
    ttsHighlight,
    onNextPage,
    onPrevPage,
    onToggleHud,
    onSpeakParagraph,
    onLongPressParagraph,
  } = props;

  const allParagraphs = useMemo(() => splitParagraphs(props.fullText), [props.fullText]);

  const handleBlockLayout = useCallback(
    (blockIndex: number, y: number, blockHeight: number) => {
      let rects = pageBlockRectsMap.get(currentPage);
      if (!rects) {
        rects = {};
        pageBlockRectsMap.set(currentPage, rects);
      }
      rects[blockIndex] = { y, height: blockHeight };
    },
    [currentPage]
  );

  const handleLongPressAtY = useCallback(
    (tapY: number) => {
      if (!onLongPressParagraph || hudOpen || currentPage.blocks.length === 0) return;
      const rects = pageBlockRectsMap.get(currentPage) ?? {};
      let pickedIdx = -1;
      let bestDist = Number.POSITIVE_INFINITY;
      for (let i = 0; i < currentPage.blocks.length; i++) {
        const rect = rects[i];
        if (!rect) continue;
        if (tapY >= rect.y - 6 && tapY <= rect.y + rect.height + 6) {
          pickedIdx = i;
          break;
        }
        const center = rect.y + rect.height / 2;
        const dist = Math.abs(tapY - center);
        if (dist < bestDist) {
          bestDist = dist;
          pickedIdx = i;
        }
      }
      if (pickedIdx < 0) pickedIdx = 0;
      const block = currentPage.blocks[pickedIdx];
      if (!block) return;
      const sourceText =
        block.paraIndex >= 0 && allParagraphs[block.paraIndex]
          ? allParagraphs[block.paraIndex]
          : block.text.replace(/^[\s\u3000]+/, '');
      if (!sourceText || sourceText === '（本章暂无内容）') return;
      if (Platform.OS !== 'web') {
        void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => undefined);
      }
      onLongPressParagraph(sourceText);
    },
    [onLongPressParagraph, hudOpen, currentPage, allParagraphs]
  );

  const dragX = useSharedValue(0);
  const isAnimating = useSharedValue(false);
  const paperBack = getPaperBackColor(theme);

  // Reset any interrupted swipe/turn animation lock when switching apps on iOS/Android
  useEffect(() => {
    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState !== 'active') {
        cancelAnimation(dragX);
        isAnimating.set(false);
        dragX.set(0);
      }
    });
    return () => sub.remove();
  }, [dragX, isAnimating]);

  const finishTurn = (dir: 'next' | 'prev') => {
    // Leave dragX pinned at ±width so the newly revealed page stays seamless
    // until React atomically mounts the next keyed HorizontalPageStage at x = 0.
    if (dir === 'next') onNextPage();
    else onPrevPage();
  };

  const triggerProgrammaticTurn = (dir: 'next' | 'prev') => {
    if (isAnimating.get()) {
      cancelAnimation(dragX);
      isAnimating.set(false);
      finishTurn(dir);
      return;
    }
    if (dir === 'next' && !nextPage && !hasNextChapter) {
      onNextPage();
      return;
    }
    if (dir === 'prev' && !prevPage && !hasPrevChapter) {
      onPrevPage();
      return;
    }
    if (mode === 'none') {
      finishTurn(dir);
      return;
    }

    isAnimating.set(true);
    const duration = mode === 'curl' ? 210 : 160;
    const targetX = dir === 'next' ? -width : width;
    dragX.set(
      withTiming(targetX, { duration, easing: Easing.out(Easing.cubic) }, (finished) => {
        if (finished) {
          runOnJS(finishTurn)(dir);
        } else {
          isAnimating.set(false);
          dragX.set(0);
        }
      })
    );
  };

  const handleTapAtX = (x: number) => {
    if (hudOpen) {
      onToggleHud();
      return;
    }
    const zone = getReaderTapZone(x, width);
    if (zone === 'center') {
      onToggleHud();
      return;
    }
    if (zone === 'prev') {
      triggerProgrammaticTurn('prev');
    } else {
      triggerProgrammaticTurn('next');
    }
  };

  const panGesture = Gesture.Pan()
    .activeOffsetX([-16, 16])
    .failOffsetY([-24, 24])
    .onUpdate((e) => {
      if (isAnimating.get()) return;
      if (mode === 'none') return;
      if (e.translationX < 0 && !nextPage && !hasNextChapter) {
        dragX.set(e.translationX * 0.14);
        return;
      }
      if (e.translationX > 0 && !prevPage && !hasPrevChapter) {
        dragX.set(e.translationX * 0.14);
        return;
      }
      dragX.set(Math.max(-width, Math.min(width, e.translationX)));
    })
    .onEnd((e, success) => {
      if (isAnimating.get()) return;
      const threshold = width * 0.2;
      const shouldNext = success && (e.translationX < -threshold || e.velocityX < -550);
      const shouldPrev = success && (e.translationX > threshold || e.velocityX > 550);

      if (shouldNext && (nextPage || hasNextChapter)) {
        if (mode === 'none') {
          runOnJS(finishTurn)('next');
          return;
        }
        isAnimating.set(true);
        dragX.set(
          withTiming(
            -width,
            { duration: mode === 'curl' ? 240 : 190, easing: Easing.out(Easing.cubic) },
            (ok) => {
              if (ok) {
                runOnJS(finishTurn)('next');
              } else {
                isAnimating.set(false);
                dragX.set(0);
              }
            }
          )
        );
      } else if (shouldPrev && (prevPage || hasPrevChapter)) {
        if (mode === 'none') {
          runOnJS(finishTurn)('prev');
          return;
        }
        isAnimating.set(true);
        dragX.set(
          withTiming(
            width,
            { duration: mode === 'curl' ? 240 : 190, easing: Easing.out(Easing.cubic) },
            (ok) => {
              if (ok) {
                runOnJS(finishTurn)('prev');
              } else {
                isAnimating.set(false);
                dragX.set(0);
              }
            }
          )
        );
      } else {
        dragX.set(withTiming(0, { duration: 170, easing: Easing.out(Easing.cubic) }));
      }
    })
    .onFinalize(() => {
      if (!isAnimating.get() && dragX.get() !== 0) {
        dragX.set(withTiming(0, { duration: 150, easing: Easing.out(Easing.cubic) }));
      }
    });

  const longPressGesture = Gesture.LongPress()
    .requireExternalGestureToFail(panGesture)
    .minDuration(480)
    .maxDistance(18)
    .onStart((e) => {
      if (isAnimating.get()) return;
      runOnJS(handleLongPressAtY)(e.y);
    });

  const tapGesture = Gesture.Tap()
    .requireExternalGestureToFail(panGesture)
    .maxDistance(24)
    .maxDuration(350)
    .onEnd((e, success) => {
      if (success) {
        runOnJS(handleTapAtX)(e.x);
      }
    });

  const backdropGesture = onLongPressParagraph
    ? Gesture.Exclusive(longPressGesture, tapGesture)
    : tapGesture;

  // --- Animated Styles (100% pure GPU transforms, zero Z-plane clipping) ---

  // Layer 1: Underneath nextPage
  const nextOuterStyle = useAnimatedStyle(() => {
    const dx = dragX.get();
    if (mode === 'slide') {
      return {
        opacity: dx < 0 ? 1 : 0,
        transform: [{ translateX: width + dx }],
      };
    }
    return {
      opacity: dx < 0 ? 1 : 0,
      transform: [{ translateX: 0 }],
    };
  });

  // Layer 2: Active currentPage outer clip/move container
  const currentOuterStyle = useAnimatedStyle(() => {
    const dx = dragX.get();
    if (mode === 'slide') {
      return { transform: [{ translateX: dx }] };
    }
    if (mode === 'cover' || mode === 'curl') {
      return {
        transform: [{ translateX: dx < 0 ? dx : 0 }],
      };
    }
    return { transform: [{ translateX: 0 }] };
  });

  // Layer 2 inner counter-shift for 'curl' so page text stays stationary while peeling cleanly
  const currentInnerStyle = useAnimatedStyle(() => {
    const dx = dragX.get();
    if (mode === 'curl' && dx < 0) {
      return { transform: [{ translateX: -dx }] };
    }
    return { transform: [{ translateX: 0 }] };
  });

  // Curled paper-back flap attached to the peeling right edge of currentPage
  const currentCurlFlapStyle = useAnimatedStyle(() => {
    const dx = dragX.get();
    if (mode !== 'curl' || dx >= -1) {
      return { opacity: 0, width: 0 };
    }
    const pulled = Math.abs(dx);
    const remaining = Math.max(0, width - pulled);
    const flapWidth = Math.min(54, pulled * 0.28, remaining);
    return {
      opacity: flapWidth > 1 ? 1 : 0,
      width: flapWidth,
    };
  });

  // Soft cast shadow following the moving right edge of currentPage
  const currentShadowStyle = useAnimatedStyle(() => {
    const dx = dragX.get();
    const active = (mode === 'cover' || mode === 'curl') && dx < -1;
    return {
      opacity: active ? 1 : 0,
      transform: [{ translateX: width + dx }],
    };
  });

  // Layer 3: Incoming prevPage outer container (when dragging left-to-right, dx > 0)
  const prevOuterStyle = useAnimatedStyle(() => {
    const dx = dragX.get();
    if (mode === 'slide' || mode === 'cover' || mode === 'curl') {
      return {
        opacity: dx > 0 ? 1 : 0,
        transform: [{ translateX: -width + dx }],
      };
    }
    return { opacity: 0, transform: [{ translateX: -width }] };
  });

  // Layer 3 inner counter-shift for 'curl' so prevPage unrolls stationary in place
  const prevInnerStyle = useAnimatedStyle(() => {
    const dx = dragX.get();
    if (mode === 'curl' && dx > 0) {
      return { transform: [{ translateX: width - dx }] };
    }
    return { transform: [{ translateX: 0 }] };
  });

  const prevCurlFlapStyle = useAnimatedStyle(() => {
    const dx = dragX.get();
    if (mode !== 'curl' || dx <= 1) {
      return { opacity: 0, width: 0 };
    }
    const flapWidth = Math.min(54, dx * 0.28, width - dx);
    return {
      opacity: flapWidth > 1 ? 1 : 0,
      width: flapWidth,
    };
  });

  const prevShadowStyle = useAnimatedStyle(() => {
    const dx = dragX.get();
    const active = (mode === 'cover' || mode === 'curl') && dx > 1;
    return {
      opacity: active ? 1 : 0,
      transform: [{ translateX: dx }],
    };
  });

  return (
    <GestureDetector gesture={panGesture}>
      <View style={[styles.stage, { backgroundColor: theme.background }]}>
        {/* Only touches outside the paragraph buttons reach the page tap/long-press handler. */}
        <GestureDetector gesture={backdropGesture}>
          <View collapsable={false} style={[StyleSheet.absoluteFill, styles.tapBackdrop]} />
        </GestureDetector>

        {/* Layer 1: Next Page */}
        {nextPage && (
          <Animated.View
            style={[StyleSheet.absoluteFill, styles.clipLayer, nextOuterStyle]}
            pointerEvents="none">
            <ReaderPageSheet
              page={nextPage}
              theme={theme}
              fontSize={fontSize}
              lineHeight={lineHeight}
              horizontalPadding={horizontalPadding}
              fontFamily={props.fontFamily}
              width={width}
            />
          </Animated.View>
        )}

        {/* Layer 2: Current Page */}
        <Animated.View
          style={[StyleSheet.absoluteFill, styles.clipLayer, currentOuterStyle]}
          pointerEvents={onSpeakParagraph ? 'box-none' : 'none'}>
          <Animated.View
            pointerEvents="box-none"
            style={[styles.fullHeight, { width }, currentInnerStyle]}>
            <ReaderPageSheet
              page={currentPage}
              theme={theme}
              fontSize={fontSize}
              lineHeight={lineHeight}
              horizontalPadding={horizontalPadding}
              fontFamily={props.fontFamily}
              width={width}
              ttsHighlight={ttsHighlight}
              onBlockLayout={onLongPressParagraph ? handleBlockLayout : undefined}
              onSpeakParagraph={
                onSpeakParagraph
                  ? (index) => {
                      if (!isAnimating.get()) onSpeakParagraph(index);
                    }
                  : undefined
              }
            />
          </Animated.View>

          {/* Curled paper back flap (curl mode only) */}
          <Animated.View
            pointerEvents="none"
            style={[
              styles.curlFlap,
              {
                backgroundColor: paperBack,
                borderLeftColor: theme.border,
              },
              currentCurlFlapStyle,
            ]}>
            <View style={styles.curlInnerHighlight} />
            <View style={styles.curlInnerCrease} />
          </Animated.View>
        </Animated.View>

        {/* Soft edge shadow cast onto nextPage during cover/curl */}
        <Animated.View
          pointerEvents="none"
          style={[styles.floatingShadowAnchor, currentShadowStyle]}>
          <SoftEdgeShadow />
        </Animated.View>

        {/* Layer 3: Previous Page */}
        {prevPage && (
          <Animated.View
            style={[StyleSheet.absoluteFill, styles.clipLayer, prevOuterStyle]}
            pointerEvents="none">
            <Animated.View style={[styles.fullHeight, { width }, prevInnerStyle]}>
              <ReaderPageSheet
                page={prevPage}
                theme={theme}
                fontSize={fontSize}
                lineHeight={lineHeight}
                horizontalPadding={horizontalPadding}
                fontFamily={props.fontFamily}
                width={width}
              />
            </Animated.View>

            <Animated.View
              style={[
                styles.curlFlap,
                {
                  backgroundColor: paperBack,
                  borderLeftColor: theme.border,
                },
                prevCurlFlapStyle,
              ]}>
              <View style={styles.curlInnerHighlight} />
              <View style={styles.curlInnerCrease} />
            </Animated.View>
          </Animated.View>
        )}

        {/* Soft edge shadow cast onto currentPage when pulling prevPage */}
        <Animated.View
          pointerEvents="none"
          style={[styles.floatingShadowAnchor, prevShadowStyle]}>
          <SoftEdgeShadow />
        </Animated.View>
      </View>
    </GestureDetector>
  );
}

export function PageTurnStage(props: PageTurnStageProps) {
  if (props.mode === 'scroll') {
    return <VerticalScrollStage {...props} />;
  }

  // Scheme A: Native Apple Books UIPageViewController(.pageCurl) in iOS Dev Build / Production.
  if (props.mode === 'curl' && isNativePageCurlAvailable && EasyPageCurlView) {
    const pageKey = `${props.chapterTitle}::${props.currentPage.pageIndex}`;
    return (
      <EasyPageCurlView
        style={styles.stage}
        pageKey={pageKey}
        currentTitle={props.currentPage.chapterTitle}
        currentLines={props.currentPage.lines}
        currentShowTitle={props.currentPage.isFirstPageOfChapter}
        prevTitle={props.prevPage?.chapterTitle ?? ''}
        prevLines={props.prevPage?.lines ?? []}
        prevShowTitle={props.prevPage?.isFirstPageOfChapter ?? false}
        hasPrev={props.prevPage != null}
        nextTitle={props.nextPage?.chapterTitle ?? ''}
        nextLines={props.nextPage?.lines ?? []}
        nextShowTitle={props.nextPage?.isFirstPageOfChapter ?? false}
        hasNext={props.nextPage != null}
        backgroundColorHex={props.theme.background}
        textColorHex={props.theme.text}
        highlightColorHex={props.theme.ttsHighlight}
        highlightIsTitle={Boolean(props.ttsHighlight?.isTitle)}
        highlightBlockIndex={
          props.ttsHighlight && !props.ttsHighlight.isTitle ? props.ttsHighlight.blockIndex : -1
        }
        highlightStart={
          props.ttsHighlight && !props.ttsHighlight.isTitle ? props.ttsHighlight.startOffset : 0
        }
        highlightEnd={
          props.ttsHighlight && !props.ttsHighlight.isTitle ? props.ttsHighlight.endOffset : 0
        }
        paragraphPlayIndexes={
          props.onSpeakParagraph ? props.currentPage.blocks.map(getParagraphStartIndex) : []
        }
        onSpeakParagraph={(event) => {
          if (event.nativeEvent.pageKey === pageKey) {
            props.onSpeakParagraph?.(event.nativeEvent.paraIndex);
          }
        }}
        fontSize={props.fontSize}
        lineHeight={props.lineHeight}
        horizontalPadding={props.horizontalPadding}
        fontFamily={props.fontFamily ?? ''}
        hudOpen={props.hudOpen}
        onTurnNext={() => props.onNextPage(1)}
        onTurnPrev={() => props.onPrevPage(1)}
        onToggleHud={props.onToggleHud}
      />
    );
  }

  // Scheme B: Skia GLSL 3D Cylinder Page Curl (persistent Canvas instance -> zero teardown flash)
  if (props.mode === 'curl' && isSkiaPageCurlSupported()) {
    return (
      <SkiaPageCurlStage
        theme={props.theme}
        fontSize={props.fontSize}
        lineHeight={props.lineHeight}
        horizontalPadding={props.horizontalPadding}
        fontFamily={props.fontFamily}
        width={props.width}
        height={props.height}
        chapterTitle={props.chapterTitle}
        currentPage={props.currentPage}
        prevPage={props.prevPage}
        nextPage={props.nextPage}
        hasPrevChapter={props.hasPrevChapter}
        hasNextChapter={props.hasNextChapter}
        hudOpen={props.hudOpen}
        ttsHighlight={props.ttsHighlight}
        onSpeakParagraph={props.onSpeakParagraph}
        onNextPage={props.onNextPage}
        onPrevPage={props.onPrevPage}
        onToggleHud={props.onToggleHud}
      />
    );
  }

  const pageKey = `${props.chapterTitle}::${props.currentPage.pageIndex}::${props.mode}`;
  return <HorizontalPageStage key={pageKey} {...props} />;
}

const styles = StyleSheet.create({
  stage: {
    flex: 1,
    overflow: 'hidden',
  },
  tapBackdrop: {
    backgroundColor: 'transparent',
  },
  clipLayer: {
    overflow: 'hidden',
  },
  fullHeight: {
    flex: 1,
  },
  scrollContainer: {
    flex: 1,
  },
  floatingShadowAnchor: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    width: 1,
  },
  shadowStripWrap: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    flexDirection: 'row',
  },
  shadowLayer: {
    height: '100%',
  },
  curlFlap: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    right: 0,
    borderLeftWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    justifyContent: 'space-between',
    overflow: 'hidden',
  },
  curlInnerHighlight: {
    width: 6,
    height: '100%',
    backgroundColor: 'rgba(255,255,255,0.28)',
  },
  curlInnerCrease: {
    width: 10,
    height: '100%',
    backgroundColor: 'rgba(0,0,0,0.08)',
  },
  chapterTitle: {
    fontWeight: '700',
    marginBottom: 16,
    letterSpacing: 0.3,
  },
  scrollPullHintRow: {
    marginTop: 22,
    paddingTop: 18,
    borderTopWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  overscrollBannerTop: {
    position: 'absolute',
    top: 12,
    alignSelf: 'center',
    zIndex: 20,
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
  },
  overscrollBannerBottom: {
    position: 'absolute',
    bottom: 14,
    alignSelf: 'center',
    zIndex: 20,
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
  },
  scrollChapterBtnRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
    marginTop: 14,
  },
  scrollChapterBtn: {
    minWidth: 104,
    height: 36,
    paddingHorizontal: 18,
    borderRadius: 18,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scrollChapterBtnText: {
    fontSize: 13,
    fontWeight: '600',
  },
});
