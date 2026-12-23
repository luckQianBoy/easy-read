import { type ComponentRef, useEffect, useRef } from 'react';
import {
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
  isSkiaPageCurlSupported,
  SkiaPageCurlStage,
} from '@/components/reader/SkiaPageCurlStage';
import type { ReaderThemeConfig } from '@/constants/reader-themes';
import { useVerticalChapterOverscroll } from '@/hooks/useVerticalChapterOverscroll';
import type { ReaderPage, TtsSegment } from '@/parsers/paginator';
import type { PageTurnMode } from '@/types/models';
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
  width: number;
  height: number;
  chapterTitle: string;
  fullText: string;
  currentPage: ReaderPage;
  prevPage: ReaderPage | null;
  nextPage: ReaderPage | null;
  hasPrevChapter: boolean;
  hasNextChapter: boolean;
  hudOpen: boolean;
  ttsHighlight?: TtsSegment | null;
  onNextPage: (steps?: number) => void;
  onPrevPage: (steps?: number) => void;
  onNextChapter: () => void;
  onPrevChapter: () => void;
  onCloseHud: () => void;
  onToggleHud: () => void;
  onVisibleParagraphChange?: (paraIndex: number) => void;
}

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

function PageSheet({
  page,
  theme,
  fontSize,
  lineHeight,
  horizontalPadding,
  width,
  ttsHighlight,
}: {
  page: ReaderPage;
  theme: ReaderThemeConfig;
  fontSize: number;
  lineHeight: number;
  horizontalPadding: number;
  width: number;
  ttsHighlight?: TtsSegment | null;
}) {
  const linePx = Math.round(fontSize * lineHeight);
  const paraGapPx = page.paraGapPx;
  return (
    <View
      style={[
        styles.sheet,
        {
          width,
          backgroundColor: theme.background,
          paddingHorizontal: horizontalPadding,
        },
      ]}>
      {page.isFirstPageOfChapter && (
        <Text
          style={[
            styles.chapterTitle,
            {
              color: theme.text,
              fontSize: fontSize + 5,
              lineHeight: Math.round((fontSize + 5) * 1.4),
            },
          ]}>
          {ttsHighlight?.isTitle ? (
            <Text style={{ backgroundColor: theme.ttsHighlight }}>{page.chapterTitle}</Text>
          ) : (
            page.chapterTitle
          )}
        </Text>
      )}
      {page.blocks.map((block, index) => {
        const isHit =
          ttsHighlight != null &&
          !ttsHighlight.isTitle &&
          ttsHighlight.blockIndex === index &&
          ttsHighlight.endOffset > ttsHighlight.startOffset;
        const start = isHit ? Math.max(0, Math.min(ttsHighlight.startOffset, block.text.length)) : 0;
        const end = isHit ? Math.max(start, Math.min(ttsHighlight.endOffset, block.text.length)) : 0;
        return (
          <Text
            key={index}
            style={[
              styles.bodyParagraph,
              {
                color: theme.text,
                fontSize,
                lineHeight: linePx,
                marginTop: index > 0 ? paraGapPx : 0,
              },
            ]}>
            {isHit && end > start ? (
              <>
                {block.text.slice(0, start)}
                <Text style={{ backgroundColor: theme.ttsHighlight }}>
                  {block.text.slice(start, end)}
                </Text>
                {block.text.slice(end)}
              </>
            ) : (
              block.text
            )}
          </Text>
        );
      })}
    </View>
  );
}

function VerticalScrollStage(props: PageTurnStageProps) {
  const {
    theme,
    fontSize,
    lineHeight,
    horizontalPadding,
    height,
    chapterTitle,
    fullText,
    hasPrevChapter,
    hasNextChapter,
    hudOpen,
    ttsHighlight,
    onPrevChapter,
    onNextChapter,
    onCloseHud,
    onToggleHud,
    onVisibleParagraphChange,
  } = props;

  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const paraYRef = useRef<Record<number, number>>({});
  const lastReportedParaRef = useRef(-1);
  const chapterResetKey = `${chapterTitle}:${fullText.length}:${fullText.slice(0, 32)}`;

  const { pullState, onScrollBeginDrag, onScroll, onScrollEndDrag } =
    useVerticalChapterOverscroll({
      enabled: true,
      resetKey: chapterResetKey,
      hasPrevChapter,
      hasNextChapter,
      onPrevChapter,
      onNextChapter,
    });

  useEffect(() => {
    paraYRef.current = {};
    lastReportedParaRef.current = 0;
    onVisibleParagraphChange?.(0);
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  }, [chapterResetKey, onVisibleParagraphChange]);

  const paragraphs = fullText
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean);
  const linePx = Math.round(fontSize * lineHeight);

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

  return (
    <View style={[styles.scrollContainer, { backgroundColor: theme.background }]}>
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
      <ScrollView
        ref={scrollRef}
        style={[styles.scrollContainer, { backgroundColor: theme.background }]}
        contentContainerStyle={{
          paddingHorizontal: horizontalPadding,
          paddingTop: 10,
          paddingBottom: 64,
        }}
        bounces
        alwaysBounceVertical
        scrollEventThrottle={16}
        onScrollBeginDrag={(e) => {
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
        onScrollEndDrag={onScrollEndDrag}
        showsVerticalScrollIndicator={false}>
      <Pressable onPress={onToggleHud}>
        <Text
          style={[
            styles.chapterTitle,
            {
              color: theme.text,
              fontSize: fontSize + 5,
              lineHeight: Math.round((fontSize + 5) * 1.4),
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
          return (
            <Text
              key={idx}
              onLayout={(e) => {
                paraYRef.current[idx] = e.nativeEvent.layout.y;
              }}
              style={[
                styles.scrollParagraph,
                {
                  color: theme.text,
                  fontSize,
                  lineHeight: linePx,
                },
              ]}>
              {'\u3000\u3000'}
              {hit ? (
                <>
                  {para.slice(0, hit.start)}
                  <Text style={{ backgroundColor: theme.ttsHighlight }}>
                    {para.slice(hit.start, hit.end)}
                  </Text>
                  {para.slice(hit.end)}
                </>
              ) : (
                para
              )}
            </Text>
          );
        })}
      </Pressable>

      <View style={[styles.scrollPullHintRow, { borderTopColor: theme.border }]}>
        <Text
          style={{
            color: pullState === 'ready_next' ? theme.accent : theme.subText,
            fontSize: 12,
            fontWeight: pullState === 'ready_next' ? '700' : '500',
          }}>
          {bottomPullHint}
        </Text>
      </View>
      </ScrollView>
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
  } = props;

  const dragX = useSharedValue(0);
  const isAnimating = useSharedValue(false);
  const paperBack = getPaperBackColor(theme);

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
        }
      })
    );
  };

  const handleTapAtX = (x: number) => {
    if (x >= width * 0.26 && x <= width * 0.74) {
      onToggleHud();
      return;
    }
    if (hudOpen) {
      onToggleHud();
      return;
    }
    if (x < width * 0.26) {
      triggerProgrammaticTurn('prev');
    } else {
      triggerProgrammaticTurn('next');
    }
  };

  const panGesture = Gesture.Pan()
    .activeOffsetX([-10, 10])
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
              if (ok) runOnJS(finishTurn)('next');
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
              if (ok) runOnJS(finishTurn)('prev');
            }
          )
        );
      } else {
        dragX.set(withTiming(0, { duration: 170, easing: Easing.out(Easing.cubic) }));
      }
    });

  const tapGesture = Gesture.Tap()
    .maxDistance(10)
    .onEnd((e, success) => {
      if (success) {
        runOnJS(handleTapAtX)(e.x);
      }
    });

  const composedGesture = Gesture.Exclusive(panGesture, tapGesture);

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
    <GestureDetector gesture={composedGesture}>
      <View style={[styles.stage, { backgroundColor: theme.background }]}>
        {/* Layer 1: Next Page */}
        {nextPage && (
          <Animated.View
            style={[StyleSheet.absoluteFill, styles.clipLayer, nextOuterStyle]}
            pointerEvents="none">
            <PageSheet
              page={nextPage}
              theme={theme}
              fontSize={fontSize}
              lineHeight={lineHeight}
              horizontalPadding={horizontalPadding}
              width={width}
            />
          </Animated.View>
        )}

        {/* Layer 2: Current Page */}
        <Animated.View
          style={[StyleSheet.absoluteFill, styles.clipLayer, currentOuterStyle]}
          pointerEvents="none">
          <Animated.View style={[styles.fullHeight, { width }, currentInnerStyle]}>
            <PageSheet
              page={currentPage}
              theme={theme}
              fontSize={fontSize}
              lineHeight={lineHeight}
              horizontalPadding={horizontalPadding}
              width={width}
              ttsHighlight={ttsHighlight}
            />
          </Animated.View>

          {/* Curled paper back flap (curl mode only) */}
          <Animated.View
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
              <PageSheet
                page={prevPage}
                theme={theme}
                fontSize={fontSize}
                lineHeight={lineHeight}
                horizontalPadding={horizontalPadding}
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
        fontSize={props.fontSize}
        lineHeight={props.lineHeight}
        horizontalPadding={props.horizontalPadding}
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
  clipLayer: {
    overflow: 'hidden',
  },
  fullHeight: {
    flex: 1,
  },
  scrollContainer: {
    flex: 1,
  },
  sheet: {
    flex: 1,
    paddingTop: 6,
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
  bodyParagraph: {
    textAlign: 'justify',
  },
  scrollParagraph: {
    marginBottom: 14,
    textAlign: 'justify',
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
});
