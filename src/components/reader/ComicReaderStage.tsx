import { Image } from 'expo-image';
import {
  memo,
  type ComponentPropsWithRef,
  type ComponentRef,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  Easing,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';

import type { ReaderThemeConfig } from '@/constants/reader-themes';
import { mergeHeadersCaseInsensitive } from '@/engine/httpClient';
import { DEFAULT_USER_AGENT } from '@/engine/jsRunner';
import { useVerticalChapterOverscroll } from '@/hooks/useVerticalChapterOverscroll';
import type { ComicReadMode } from '@/types/models';
import {
  descrambleComicImageToCache,
  parseJmScrambleTag,
} from '@/utils/comicImageDescrambler';

const MIN_ZOOM = 1;
const MAX_ZOOM = 3.8;
const DOUBLE_TAP_ZOOM = 2.2;
const DEFAULT_PANEL_RATIO = 1.38;
const FIRST_PANEL_BANNER_HEIGHT = 56;

const COMIC_VIEWABILITY_CONFIG = {
  itemVisiblePercentThreshold: 25,
  minimumViewTime: 120,
};

let lastComicButtonPressAt = 0;
const panelAspectRatioCache = new Map<string, number>();

function ComicImageList({
  initialScrollIndex,
  ...props
}: ComponentPropsWithRef<typeof FlatList<string>>) {
  // FlatList can act on a changed initialScrollIndex during a later content-size update.
  const [startIndex] = useState(initialScrollIndex);
  return <FlatList {...props} initialScrollIndex={startIndex} />;
}

export interface ComicReaderStageProps {
  theme: ReaderThemeConfig;
  width: number;
  height: number;
  readMode: ComicReadMode;
  chapterKey: string;
  chapterTitle: string;
  initialPageIndex: number;
  refererUrl: string;
  sourceHeaders?: Record<string, string>;
  imageUrls: string[];
  hasPrevChapter: boolean;
  hasNextChapter: boolean;
  onPrevChapter: () => void;
  onNextChapter: () => void;
  onPageIndexChange: (pageIndex: number) => void;
  onToggleHud: () => void;
}

const ComicPanelItem = memo(function ComicPanelItem({
  uri,
  index,
  width,
  imageHeight,
  isHorizontal,
  chapterTitle,
  totalImages,
  headers,
  onMarkButtonPress,
  onAspectRatioChange,
}: {
  uri: string;
  index: number;
  width: number;
  imageHeight: number;
  isHorizontal: boolean;
  chapterTitle: string;
  totalImages: number;
  headers: Record<string, string>;
  onMarkButtonPress: () => void;
  onAspectRatioChange: (uri: string, ratio: number) => void;
}) {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [retryCount, setRetryCount] = useState(0);

  const { rows: scrambleRows } = parseJmScrambleTag(uri);
  const needsDescramble = scrambleRows > 1;
  const [descrambleState, setDescrambleState] = useState<{
    key: string;
    resolvedUri: string | null;
    error: boolean;
  }>({ key: '', resolvedUri: null, error: false });

  const descrambleKey = `${uri}::${retryCount}`;

  useEffect(() => {
    if (!needsDescramble) return;
    let cancelled = false;
    void descrambleComicImageToCache(uri, headers)
      .then((localUri) => {
        if (!cancelled) {
          setDescrambleState({ key: descrambleKey, resolvedUri: localUri, error: false });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setDescrambleState({ key: descrambleKey, resolvedUri: null, error: true });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [needsDescramble, uri, headers, descrambleKey]);

  const effectiveDescramble =
    descrambleState.key === descrambleKey ? descrambleState : { key: '', resolvedUri: null, error: false };
  const isFailed = failed || (needsDescramble && effectiveDescramble.error);
  const isLocalFile = uri.startsWith('file://');
  const resolvedSource = needsDescramble
    ? effectiveDescramble.resolvedUri
      ? { uri: effectiveDescramble.resolvedUri }
      : null
    : isLocalFile
      ? { uri }
      : { uri, headers };

  const showTopBanner = !isHorizontal && index === 0;

  if (isFailed) {
    return (
      <View style={{ width, height: imageHeight + (showTopBanner ? FIRST_PANEL_BANNER_HEIGHT : 0) }}>
        {showTopBanner && (
          <View style={styles.chapterBanner}>
            <Text style={styles.chapterBannerText} numberOfLines={1}>
              {chapterTitle}
            </Text>
            <Text style={styles.chapterBannerSub}>
              共 {totalImages} 页 · 双指缩放 / 双击放大 · 轻点呼出菜单
            </Text>
          </View>
        )}
        <View
          style={[
            styles.errorPanel,
            { width, height: isHorizontal ? imageHeight : Math.min(imageHeight, 210) },
          ]}>
          <Text style={styles.errorPanelTitle}>第 {index + 1} 页图片加载失败</Text>
          <Text style={styles.errorPanelHint}>轻点空白处呼出菜单 / 换源</Text>
          <Pressable
            onPress={() => {
              onMarkButtonPress();
              setFailed(false);
              setLoaded(false);
              setRetryCount((c) => c + 1);
            }}
            style={styles.retryPill}>
            <Text style={styles.retryPillText}>重试加载</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  return (
    <View style={{ width }}>
      {showTopBanner && (
        <View style={styles.chapterBanner}>
          <Text style={styles.chapterBannerText} numberOfLines={1}>
            {chapterTitle}
          </Text>
          <Text style={styles.chapterBannerSub}>
            共 {totalImages} 页 · 双指缩放 / 双击放大 · 轻点呼出菜单
          </Text>
        </View>
      )}
      <View style={{ width, height: imageHeight, justifyContent: 'center', alignItems: 'center' }}>
        {!loaded && (
          <View style={[StyleSheet.absoluteFill, styles.placeholder]}>
            <ActivityIndicator size="small" color="#8E8E93" />
            <Text style={styles.placeholderText}>第 {index + 1} 页</Text>
          </View>
        )}
        {resolvedSource && (
          <Image
            key={`${uri}::${retryCount}::${resolvedSource.uri}`}
            source={resolvedSource}
            style={{ width, height: imageHeight }}
            contentFit="contain"
            cachePolicy="memory-disk"
            transition={120}
            onLoad={(e) => {
              const { width: w, height: h } = e.source;
              if (!isHorizontal && w > 0 && h > 0) {
                onAspectRatioChange(uri, Math.min(4.5, Math.max(0.35, h / w)));
              }
              setLoaded(true);
            }}
            onError={() => setFailed(true)}
          />
        )}
      </View>
    </View>
  );
});

export function ComicReaderStage(props: ComicReaderStageProps) {
  const {
    theme,
    width,
    height,
    readMode,
    chapterKey,
    chapterTitle,
    initialPageIndex,
    refererUrl,
    sourceHeaders,
    imageUrls,
    hasPrevChapter,
    hasNextChapter,
    onPrevChapter,
    onNextChapter,
    onPageIndexChange,
    onToggleHud,
  } = props;

  const isHorizontal = readMode === 'horizontal';
  const listRef = useRef<ComponentRef<typeof FlatList<string>>>(null);
  const clampedInitial = Math.min(
    Math.max(0, initialPageIndex),
    Math.max(0, imageUrls.length - 1)
  );

  const sessionKey = `${chapterKey}::${readMode}::${width}x${height}`;
  const [zoomState, setZoomState] = useState<{ key: string; level: number }>({
    key: sessionKey,
    level: 1,
  });
  const [pageState, setPageState] = useState<{ key: string; idx: number }>({
    key: sessionKey,
    idx: clampedInitial,
  });
  const [tapScrollTarget, setTapScrollTarget] = useState<{ seq: number; idx: number } | null>(
    null
  );
  const [measuredRatios, setMeasuredRatios] = useState<ReadonlyMap<string, number>>(() => new Map());

  const zoomDisplay = zoomState.key === sessionKey ? zoomState.level : 1;
  const currentPageIdx = pageState.key === sessionKey ? pageState.idx : clampedInitial;
  const isZoomed = zoomDisplay > 1.02;

  const {
    pullState: verticalPullState,
    onScrollBeginDrag: onVerticalScrollBeginDrag,
    onScroll: onVerticalScroll,
    onScrollEndDrag: onVerticalScrollEndDrag,
  } = useVerticalChapterOverscroll({
    enabled: !isHorizontal && !isZoomed,
    resetKey: `${chapterKey}:${readMode}`,
    hasPrevChapter,
    hasNextChapter,
    onPrevChapter,
    onNextChapter,
  });

  const onPageIndexChangeRef = useRef(onPageIndexChange);
  const isRestoringRef = useRef(false);
  const lastReportedIdxRef = useRef(-1);
  const restoreTargetRef = useRef(clampedInitial);

  useEffect(() => {
    onPageIndexChangeRef.current = onPageIndexChange;
  }, [onPageIndexChange]);

  useEffect(() => {
    restoreTargetRef.current = clampedInitial;
  }, [clampedInitial]);

  const setZoomDisplay = useCallback(
    (level: number) => {
      setZoomState({ key: sessionKey, level });
    },
    [sessionKey]
  );

  const setCurrentPageIdx = useCallback(
    (idx: number) => {
      setPageState({ key: sessionKey, idx });
    },
    [sessionKey]
  );

  const reportPageChange = useCallback((idx: number) => {
    if (idx < 0 || idx === lastReportedIdxRef.current) return;
    lastReportedIdxRef.current = idx;
    onPageIndexChangeRef.current(idx);
  }, []);

  const handleViewableItemsChanged = useCallback(
    ({ viewableItems }: { viewableItems: { isViewable: boolean; index?: number | null }[] }) => {
      if (isRestoringRef.current) return;
      let firstIdx: number | null = null;
      for (const token of viewableItems) {
        if (token.isViewable && typeof token.index === 'number') {
          if (firstIdx == null || token.index < firstIdx) {
            firstIdx = token.index;
          }
        }
      }
      if (firstIdx != null && firstIdx !== lastReportedIdxRef.current) {
        lastReportedIdxRef.current = firstIdx;
        onPageIndexChangeRef.current(firstIdx);
      }
    },
    []
  );

  const scale = useSharedValue(1);
  const savedScale = useSharedValue(1);
  const translateX = useSharedValue(0);
  const translateY = useSharedValue(0);
  const savedTranslateX = useSharedValue(0);
  const savedTranslateY = useSharedValue(0);
  const pinchStartFocalX = useSharedValue(0);
  const pinchStartFocalY = useSharedValue(0);
  const zoomLockedSent = useSharedValue(false);

  const markButtonPress = useCallback(() => {
    lastComicButtonPressAt = Date.now();
  }, []);

  const resetZoom = useCallback(
    (animated = true) => {
      if (animated) {
        const cfg = { duration: 180, easing: Easing.out(Easing.cubic) };
        scale.set(withTiming(1, cfg));
        translateX.set(withTiming(0, cfg));
        translateY.set(withTiming(0, cfg));
      } else {
        scale.set(1);
        translateX.set(0);
        translateY.set(0);
      }
      savedScale.set(1);
      savedTranslateX.set(0);
      savedTranslateY.set(0);
      zoomLockedSent.set(false);
      setZoomDisplay(1);
    },
    [
      scale,
      translateX,
      translateY,
      savedScale,
      savedTranslateX,
      savedTranslateY,
      zoomLockedSent,
      setZoomDisplay,
    ]
  );

  const handleAspectRatioChange = useCallback((uri: string, ratio: number) => {
    const cachedRatio = panelAspectRatioCache.get(uri);
    const nextRatio =
      cachedRatio != null && Math.abs(cachedRatio - ratio) <= 0.015 ? cachedRatio : ratio;
    panelAspectRatioCache.set(uri, nextRatio);
    setMeasuredRatios((previous) => {
      if (previous.get(uri) === nextRatio) return previous;
      return new Map(previous).set(uri, nextRatio);
    });
  }, []);

  // Rendered image boxes and virtualized spacers must use the same heights.
  const verticalItemLayouts = useMemo(() => {
    if (isHorizontal) return null;
    let runningOffset = 0;
    return imageUrls.map((uri, index) => {
      const ratio = measuredRatios.get(uri) ?? panelAspectRatioCache.get(uri) ?? DEFAULT_PANEL_RATIO;
      const imageHeight = Math.max(160, Math.round(width * ratio));
      const length = imageHeight + (index === 0 ? FIRST_PANEL_BANNER_HEIGHT : 0);
      const layout = { index, imageHeight, length, offset: runningOffset };
      runningOffset += length;
      return layout;
    });
  }, [isHorizontal, imageUrls, measuredRatios, width]);

  // Reset zoom and guard initial viewability callback when chapter/mode/orientation changes
  useEffect(() => {
    scale.set(1);
    translateX.set(0);
    translateY.set(0);
    savedScale.set(1);
    savedTranslateX.set(0);
    savedTranslateY.set(0);
    zoomLockedSent.set(false);

    if (imageUrls.length === 0) return;

    const targetIdx = Math.min(Math.max(0, restoreTargetRef.current), imageUrls.length - 1);
    lastReportedIdxRef.current = targetIdx;

    if (targetIdx <= 0) {
      isRestoringRef.current = false;
      return;
    }

    // Ignore transient viewability events while FlatList restores the saved page.
    isRestoringRef.current = true;
    const unlockTimer = setTimeout(() => {
      isRestoringRef.current = false;
    }, 260);

    return () => {
      clearTimeout(unlockTimer);
    };
  }, [
    chapterKey,
    readMode,
    width,
    height,
    imageUrls.length,
    scale,
    translateX,
    translateY,
    savedScale,
    savedTranslateX,
    savedTranslateY,
    zoomLockedSent,
  ]);

  const headers = useMemo(() => {
    const base: Record<string, string> = {
      'User-Agent': DEFAULT_USER_AGENT,
      ...(refererUrl ? { Referer: refererUrl } : {}),
    };
    return sourceHeaders ? mergeHeadersCaseInsensitive(base, sourceHeaders) : base;
  }, [refererUrl, sourceHeaders]);

  useEffect(() => {
    if (!tapScrollTarget || !isHorizontal) return;
    listRef.current?.scrollToIndex({ index: tapScrollTarget.idx, animated: true });
  }, [tapScrollTarget, isHorizontal]);

  const goToHorizontalPage = useCallback(
    (nextIdx: number) => {
      if (nextIdx < 0) {
        if (hasPrevChapter) onPrevChapter();
        return;
      }
      if (nextIdx >= imageUrls.length) {
        if (hasNextChapter) onNextChapter();
        return;
      }
      setCurrentPageIdx(nextIdx);
      onPageIndexChange(nextIdx);
      setTapScrollTarget((prev) => ({ seq: (prev?.seq ?? 0) + 1, idx: nextIdx }));
    },
    [
      imageUrls.length,
      hasPrevChapter,
      hasNextChapter,
      onPrevChapter,
      onNextChapter,
      setCurrentPageIdx,
      onPageIndexChange,
    ]
  );

  const handleSingleTapAtX = useCallback(
    (tapX: number) => {
      // Ignore taps that just hit an inner Pressable (retry / prev-next chapter / zoom reset)
      if (Date.now() - lastComicButtonPressAt < 220) return;

      if (isHorizontal && !isZoomed) {
        if (tapX < width * 0.25) {
          goToHorizontalPage(currentPageIdx - 1);
          return;
        }
        if (tapX > width * 0.75) {
          goToHorizontalPage(currentPageIdx + 1);
          return;
        }
      }
      onToggleHud();
    },
    [isHorizontal, isZoomed, width, currentPageIdx, goToHorizontalPage, onToggleHud]
  );

  const stageGesture = useMemo(() => {
    const pinchGesture = Gesture.Pinch()
      .onStart((e) => {
        savedScale.set(scale.get());
        savedTranslateX.set(translateX.get());
        savedTranslateY.set(translateY.get());
        pinchStartFocalX.set(e.focalX - width / 2);
        pinchStartFocalY.set(e.focalY - height / 2);
      })
      .onUpdate((e) => {
        const rawScale = savedScale.get() * e.scale;
        const nextScale = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, rawScale));
        scale.set(nextScale);

        const ratioDelta = nextScale / Math.max(1, savedScale.get()) - 1;
        const rawTx = savedTranslateX.get() - pinchStartFocalX.get() * ratioDelta;
        const rawTy = savedTranslateY.get() - pinchStartFocalY.get() * ratioDelta;
        const maxX = Math.max(0, ((nextScale - 1) * width) / 2);
        const maxY = Math.max(0, ((nextScale - 1) * height) / 2);

        translateX.set(Math.min(maxX, Math.max(-maxX, rawTx)));
        translateY.set(Math.min(maxY, Math.max(-maxY, rawTy)));

        if (nextScale > 1.03 && !zoomLockedSent.get()) {
          zoomLockedSent.set(true);
          runOnJS(setZoomDisplay)(Math.round(nextScale * 10) / 10);
        }
      })
      .onEnd(() => {
        const finalScale = scale.get();
        if (finalScale <= 1.05) {
          const cfg = { duration: 160, easing: Easing.out(Easing.cubic) };
          scale.set(withTiming(1, cfg));
          translateX.set(withTiming(0, cfg));
          translateY.set(withTiming(0, cfg));
          savedScale.set(1);
          savedTranslateX.set(0);
          savedTranslateY.set(0);
          zoomLockedSent.set(false);
          runOnJS(setZoomDisplay)(1);
        } else {
          savedScale.set(finalScale);
          savedTranslateX.set(translateX.get());
          savedTranslateY.set(translateY.get());
          runOnJS(setZoomDisplay)(Math.round(finalScale * 10) / 10);
        }
      });

    const panGesture = Gesture.Pan()
      .enabled(isZoomed)
      .minDistance(4)
      .onStart(() => {
        savedTranslateX.set(translateX.get());
        savedTranslateY.set(translateY.get());
      })
      .onUpdate((e) => {
        const curScale = scale.get();
        const maxX = Math.max(0, ((curScale - 1) * width) / 2);
        const maxY = Math.max(0, ((curScale - 1) * height) / 2);
        const nextTx = savedTranslateX.get() + e.translationX;
        const nextTy = savedTranslateY.get() + e.translationY;
        translateX.set(Math.min(maxX, Math.max(-maxX, nextTx)));
        translateY.set(Math.min(maxY, Math.max(-maxY, nextTy)));
      })
      .onEnd(() => {
        savedTranslateX.set(translateX.get());
        savedTranslateY.set(translateY.get());
      });

    const doubleTapGesture = Gesture.Tap()
      .numberOfTaps(2)
      .maxDuration(260)
      .onEnd((e, success) => {
        if (!success) return;
        const cfg = { duration: 200, easing: Easing.out(Easing.cubic) };
        if (scale.get() > 1.05) {
          scale.set(withTiming(1, cfg));
          translateX.set(withTiming(0, cfg));
          translateY.set(withTiming(0, cfg));
          savedScale.set(1);
          savedTranslateX.set(0);
          savedTranslateY.set(0);
          zoomLockedSent.set(false);
          runOnJS(setZoomDisplay)(1);
        } else {
          const target = DOUBLE_TAP_ZOOM;
          const focalX = e.x - width / 2;
          const focalY = e.y - height / 2;
          const maxX = Math.max(0, ((target - 1) * width) / 2);
          const maxY = Math.max(0, ((target - 1) * height) / 2);
          const nextTx = Math.min(maxX, Math.max(-maxX, -focalX * (target - 1)));
          const nextTy = Math.min(maxY, Math.max(-maxY, -focalY * (target - 1)));
          scale.set(withTiming(target, cfg));
          translateX.set(withTiming(nextTx, cfg));
          translateY.set(withTiming(nextTy, cfg));
          savedScale.set(target);
          savedTranslateX.set(nextTx);
          savedTranslateY.set(nextTy);
          zoomLockedSent.set(true);
          runOnJS(setZoomDisplay)(target);
        }
      });

    const singleTapGesture = Gesture.Tap()
      .numberOfTaps(1)
      .maxDuration(250)
      .onEnd((e, success) => {
        if (!success) return;
        runOnJS(handleSingleTapAtX)(e.x);
      });

    return Gesture.Simultaneous(
      pinchGesture,
      panGesture,
      Gesture.Exclusive(doubleTapGesture, singleTapGesture)
    );
  }, [
    isZoomed,
    width,
    height,
    scale,
    savedScale,
    translateX,
    translateY,
    savedTranslateX,
    savedTranslateY,
    pinchStartFocalX,
    pinchStartFocalY,
    zoomLockedSent,
    handleSingleTapAtX,
    setZoomDisplay,
  ]);

  const zoomAnimatedStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: translateX.get() },
      { translateY: translateY.get() },
      { scale: scale.get() },
    ],
  }));

  const stageBg = theme.isDark ? '#000000' : '#111113';

  if (imageUrls.length === 0) {
    return (
      <Pressable
        onPress={onToggleHud}
        style={[styles.emptyStage, { backgroundColor: stageBg }]}>
        <Text style={styles.errorPanelTitle}>本话暂无可显示的漫画图片</Text>
        <Text style={styles.errorPanelHint}>轻点屏幕任意位置呼出菜单或一键换源</Text>
      </Pressable>
    );
  }

  const comicBottomHint = !hasNextChapter
    ? '已经是最后一话喵，先歇会儿吧 (=^-ω-^=)'
    : verticalPullState === 'ready_next'
      ? '松手就翻到下一话喵 (=´∇｀=)'
      : '已经到底喵~ 继续上拉看下一话 (=^･ω･^=)';

  const comicTopHint =
    !isHorizontal &&
    hasPrevChapter &&
    (verticalPullState === 'pulling_prev' || verticalPullState === 'ready_prev')
      ? verticalPullState === 'ready_prev'
        ? '松手就回上一话喵 (=ﾟωﾟ)ﾉ'
        : '往下拉可以回上一话喵 (ﾐⓛᆽⓛﾐ)'
      : null;

  return (
    <View style={[styles.container, { backgroundColor: stageBg }]}>
      {comicTopHint && (
        <View
          pointerEvents="none"
          style={[
            styles.comicOverscrollTopPill,
            verticalPullState === 'ready_prev' && { backgroundColor: '#007AFF' },
          ]}>
          <Text style={styles.comicOverscrollTopText}>{comicTopHint}</Text>
        </View>
      )}
      <GestureDetector gesture={stageGesture}>
        <Animated.View style={[styles.zoomStage, zoomAnimatedStyle]}>
          <ComicImageList
            key={sessionKey}
            ref={listRef}
            data={imageUrls}
            horizontal={isHorizontal}
            pagingEnabled={isHorizontal}
            scrollEnabled={!isZoomed}
            bounces
            alwaysBounceVertical={!isHorizontal}
            scrollEventThrottle={16}
            onScrollBeginDrag={!isHorizontal ? onVerticalScrollBeginDrag : undefined}
            onScroll={!isHorizontal ? onVerticalScroll : undefined}
            onScrollEndDrag={!isHorizontal ? onVerticalScrollEndDrag : undefined}
            keyExtractor={(uri, idx) => `${idx}:${uri}`}
            style={styles.list}
            showsVerticalScrollIndicator={false}
            showsHorizontalScrollIndicator={false}
            initialScrollIndex={clampedInitial > 0 ? clampedInitial : undefined}
            initialNumToRender={isHorizontal ? 2 : 4}
            maxToRenderPerBatch={isHorizontal ? 2 : 4}
            windowSize={isHorizontal ? 3 : 5}
            removeClippedSubviews={false}
            maintainVisibleContentPosition={
              !isHorizontal ? { minIndexForVisible: 0 } : undefined
            }
            viewabilityConfig={COMIC_VIEWABILITY_CONFIG}
            onViewableItemsChanged={handleViewableItemsChanged}
            getItemLayout={(_, index) =>
              verticalItemLayouts?.[index] ?? { length: width, offset: width * index, index }
            }
            onMomentumScrollEnd={
              isHorizontal
                ? (e) => {
                    const idx = Math.round(e.nativeEvent.contentOffset.x / Math.max(1, width));
                    const clamped = Math.min(imageUrls.length - 1, Math.max(0, idx));
                    setCurrentPageIdx(clamped);
                    reportPageChange(clamped);
                  }
                : undefined
            }
            renderItem={({ item, index }) => (
              <ComicPanelItem
                uri={item}
                index={index}
                width={width}
                imageHeight={verticalItemLayouts?.[index].imageHeight ?? height}
                isHorizontal={isHorizontal}
                chapterTitle={chapterTitle}
                totalImages={imageUrls.length}
                headers={headers}
                onMarkButtonPress={markButtonPress}
                onAspectRatioChange={handleAspectRatioChange}
              />
            )}
            ListFooterComponent={
              !isHorizontal ? (
                <View style={styles.footerWrap}>
                  <Text
                    style={[
                      styles.footerPullHint,
                      verticalPullState === 'ready_next' && { color: '#0A84FF', fontWeight: '700' },
                    ]}>
                    {comicBottomHint}
                  </Text>
                </View>
              ) : undefined
            }
          />
        </Animated.View>
      </GestureDetector>

      {/* Horizontal mode floating page counter & quick chapter jump on last page */}
      {isHorizontal && (
        <View pointerEvents="box-none" style={styles.horizontalOverlay}>
          <View style={styles.pageCounterPill}>
            <Text style={styles.pageCounterText}>
              {Math.min(currentPageIdx + 1, imageUrls.length)} / {imageUrls.length}
            </Text>
          </View>
          {currentPageIdx >= imageUrls.length - 1 && hasNextChapter && (
            <Pressable
              onPress={() => {
                markButtonPress();
                setCurrentPageIdx(0);
                onNextChapter();
              }}
              style={styles.nextChapterFloatBtn}>
              <Text style={styles.nextChapterFloatText}>下一话 →</Text>
            </Pressable>
          )}
        </View>
      )}

      {/* Floating Zoom Reset Pill (shown only while zoomed in) */}
      {isZoomed && (
        <Pressable
          onPress={() => {
            markButtonPress();
            resetZoom(true);
          }}
          style={styles.zoomBadge}>
          <Text style={styles.zoomBadgeText}>{zoomDisplay.toFixed(1)}x · 还原</Text>
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, overflow: 'hidden' },
  zoomStage: { flex: 1 },
  list: { flex: 1 },
  chapterBanner: {
    height: FIRST_PANEL_BANNER_HEIGHT,
    paddingHorizontal: 18,
    justifyContent: 'center',
    alignItems: 'center',
  },
  chapterBannerText: {
    color: '#F2F2F7',
    fontSize: 15,
    fontWeight: '700',
    textAlign: 'center',
  },
  chapterBannerSub: {
    color: '#8E8E93',
    fontSize: 11,
    marginTop: 4,
  },
  placeholder: {
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#1A1A1E',
    gap: 6,
  },
  placeholderText: { color: '#8E8E93', fontSize: 12 },
  errorPanel: {
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#1C1C1E',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: '#2C2C2E',
  },
  emptyStage: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
  },
  errorPanelTitle: { color: '#F2F2F7', fontSize: 13, fontWeight: '600' },
  errorPanelHint: { color: '#8E8E93', fontSize: 11, marginTop: 6 },
  retryPill: {
    marginTop: 12,
    paddingHorizontal: 16,
    paddingVertical: 7,
    borderRadius: 16,
    backgroundColor: '#2C2C2E',
    borderWidth: 1,
    borderColor: '#3A3A3C',
  },
  retryPillText: { color: '#0A84FF', fontSize: 12, fontWeight: '600' },
  footerWrap: {
    paddingHorizontal: 18,
    paddingTop: 22,
    paddingBottom: 52,
    alignItems: 'center',
    justifyContent: 'center',
  },
  footerPullHint: {
    color: '#8E8E93',
    fontSize: 12,
    fontWeight: '500',
    textAlign: 'center',
  },
  comicOverscrollTopPill: {
    position: 'absolute',
    top: 14,
    alignSelf: 'center',
    zIndex: 25,
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 16,
    backgroundColor: 'rgba(28, 28, 30, 0.88)',
  },
  comicOverscrollTopText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '600',
  },
  horizontalOverlay: {
    position: 'absolute',
    left: 14,
    right: 14,
    bottom: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  pageCounterPill: {
    backgroundColor: 'rgba(0,0,0,0.58)',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 12,
  },
  pageCounterText: { color: '#F2F2F7', fontSize: 11, fontWeight: '600' },
  nextChapterFloatBtn: {
    backgroundColor: '#007AFF',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 14,
  },
  nextChapterFloatText: { color: '#FFFFFF', fontSize: 12, fontWeight: '700' },
  zoomBadge: {
    position: 'absolute',
    right: 14,
    top: 12,
    backgroundColor: 'rgba(0, 122, 255, 0.88)',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 16,
  },
  zoomBadgeText: { color: '#FFFFFF', fontSize: 12, fontWeight: '700' },
});
