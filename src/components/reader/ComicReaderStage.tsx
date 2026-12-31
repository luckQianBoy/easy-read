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
  AppState,
  FlatList,
  Platform,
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
import {
  buildComicSpreadGroups,
  clampWebtoonAspectRatio,
  type ComicSpreadGroup,
  findSpreadIndexForPage,
  formatSpreadPageLabel,
  getComicModeShortLabel,
  getComicModeToastHint,
  isComicDoubleSpreadActive,
  isComicPagedMode,
  isComicRtlMode,
  isWideSpreadAspectRatio,
  resolveComicPagedTapAction,
  resolveWebtoonPanelWidth,
  shouldAutoSliceUltraTallImage,
} from '@/utils/comicLayout';
import {
  type ComicImageSlice,
  sliceUltraTallComicImageToCache,
} from '@/utils/comicLongStripSlicer';
import { registerDesktopImageHeaders } from '@/utils/desktopBridge';

const MIN_ZOOM = 1;
const MAX_ZOOM = 3.8;
const DOUBLE_TAP_ZOOM = 2.2;
const DEFAULT_PANEL_RATIO = 1.38;
const FIRST_PANEL_BANNER_HEIGHT = 56;
const WEBTOON_GAP_PX = 8;

const COMIC_VIEWABILITY_CONFIG = {
  itemVisiblePercentThreshold: 25,
  minimumViewTime: 120,
};

let lastComicButtonPressAt = 0;
const panelAspectRatioCache = new Map<string, number>();
const wideSpreadUriCache = new Set<string>();

function ComicVerticalList({
  initialScrollIndex,
  scrollGesture,
  ...props
}: ComponentPropsWithRef<typeof FlatList<string>> & {
  scrollGesture?: ReturnType<typeof Gesture.Simultaneous>;
}) {
  // FlatList can act on a changed initialScrollIndex during a later content-size update.
  const [startIndex] = useState(initialScrollIndex);
  const listEl = <FlatList {...props} initialScrollIndex={startIndex} />;
  return scrollGesture ? <GestureDetector gesture={scrollGesture}>{listEl}</GestureDetector> : listEl;
}

function ComicPagedList({
  initialScrollIndex,
  ...props
}: ComponentPropsWithRef<typeof FlatList<ComicSpreadGroup>>) {
  const [startIndex] = useState(initialScrollIndex);
  return <FlatList {...props} initialScrollIndex={startIndex} />;
}

export interface ComicReaderStageProps {
  theme: ReaderThemeConfig;
  width: number;
  height: number;
  readMode: ComicReadMode;
  webtoonWidthPct?: number;
  webtoonGap?: boolean;
  coverStandalone?: boolean;
  chapterKey: string;
  chapterTitle: string;
  initialPageIndex: number;
  scrollInitialAnchor?: 'top' | 'bottom';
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

const ComicSingleImageSlot = memo(function ComicSingleImageSlot({
  uri,
  index,
  width,
  imageHeight,
  isPaged,
  alignToSpine,
  headers,
  onMarkButtonPress,
  onAspectRatioChange,
  onWideImageDetected,
}: {
  uri: string;
  index: number;
  width: number;
  imageHeight: number;
  isPaged: boolean;
  alignToSpine?: 'left' | 'right' | 'center';
  headers: Record<string, string>;
  onMarkButtonPress: () => void;
  onAspectRatioChange?: (uri: string, ratio: number) => void;
  onWideImageDetected?: (uri: string) => void;
}) {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [retryCount, setRetryCount] = useState(0);
  const [hdSlicesState, setHdSlicesState] = useState<{
    key: string;
    slices: ComicImageSlice[];
  } | null>(null);
  const sliceTriggeredKeyRef = useRef('');
  const reportedLoadKeyRef = useRef('');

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
    descrambleState.key === descrambleKey
      ? descrambleState
      : { key: '', resolvedUri: null, error: false };
  const isFailed = failed || (needsDescramble && effectiveDescramble.error);
  const isLocalFile = uri.startsWith('file://');
  const descrambledUri = effectiveDescramble.resolvedUri;

  // Keep source object identity stable across parent re-renders so expo-image never re-fades
  const resolvedSource = useMemo(() => {
    if (needsDescramble) {
      return descrambledUri ? { uri: descrambledUri } : null;
    }
    if (!isLocalFile) {
      registerDesktopImageHeaders(uri, headers);
    }
    return isLocalFile ? { uri } : { uri, headers };
  }, [needsDescramble, descrambledUri, isLocalFile, uri, headers]);

  const activeSlices =
    !isPaged && hdSlicesState && hdSlicesState.key === descrambleKey ? hdSlicesState.slices : null;

  const triggerHdSliceIfNeeded = useCallback(
    (naturalW: number, naturalH: number, targetUri: string) => {
      if (isPaged || Platform.OS === 'web') return;
      if (!shouldAutoSliceUltraTallImage(naturalW, naturalH)) return;
      if (sliceTriggeredKeyRef.current === descrambleKey) return;
      sliceTriggeredKeyRef.current = descrambleKey;
      void sliceUltraTallComicImageToCache(targetUri, headers).then((slices) => {
        if (slices && slices.length > 1) {
          setHdSlicesState({ key: descrambleKey, slices });
        }
      });
    },
    [isPaged, descrambleKey, headers]
  );

  if (isFailed) {
    return (
      <View
        style={[
          styles.errorPanel,
          { width, height: isPaged ? imageHeight : Math.min(imageHeight, 210) },
        ]}>
        <Text style={styles.errorPanelTitle}>第 {index + 1} 页图片加载失败</Text>
        <Text style={styles.errorPanelHint}>轻点空白处呼出菜单 / 换源</Text>
        <Pressable
          onPress={() => {
            onMarkButtonPress();
            sliceTriggeredKeyRef.current = '';
            reportedLoadKeyRef.current = '';
            setHdSlicesState(null);
            setFailed(false);
            setLoaded(false);
            setRetryCount((c) => c + 1);
          }}
          style={styles.retryPill}>
          <Text style={styles.retryPillText}>重试加载</Text>
        </Pressable>
      </View>
    );
  }

  const contentPosition =
    alignToSpine === 'right'
      ? 'right center'
      : alignToSpine === 'left'
        ? 'left center'
        : 'center';

  // Precompute crisp HD vertical slice heights (rendered overlaid on top of original to prevent swap flash)
  const sliceDisplayHeights: number[] | null = (() => {
    if (!activeSlices || activeSlices.length <= 1) return null;
    const totalSrcHeight = Math.max(
      1,
      activeSlices.reduce((sum, s) => sum + s.height, 0)
    );
    const heights: number[] = [];
    let accHeight = 0;
    for (let idx = 0; idx < activeSlices.length; idx++) {
      const isLast = idx === activeSlices.length - 1;
      const h = isLast
        ? Math.max(1, imageHeight - accHeight)
        : Math.max(1, Math.round((activeSlices[idx].height / totalSrcHeight) * imageHeight));
      accHeight += h;
      heights.push(h);
    }
    return heights;
  })();

  return (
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
          contentFit={isPaged ? 'contain' : 'fill'}
          contentPosition={isPaged ? contentPosition : 'center'}
          cachePolicy="memory-disk"
          transition={0}
          onLoad={(e) => {
            const { width: w, height: h } = e.source;
            if (w > 0 && h > 0 && reportedLoadKeyRef.current !== descrambleKey) {
              reportedLoadKeyRef.current = descrambleKey;
              const ratio = clampWebtoonAspectRatio(h, w);
              if (!isPaged) {
                onAspectRatioChange?.(uri, ratio);
                triggerHdSliceIfNeeded(w, h, resolvedSource.uri);
              } else if (isWideSpreadAspectRatio(h / w)) {
                onWideImageDetected?.(uri);
              }
            }
            setLoaded(true);
          }}
          onError={() => setFailed(true)}
        />
      )}
      {activeSlices && sliceDisplayHeights && (
        <View pointerEvents="none" style={[StyleSheet.absoluteFill, { overflow: 'hidden' }]}>
          {activeSlices.map((slice, idx) => (
            <Image
              key={`${slice.uri}::${idx}`}
              source={{ uri: slice.uri }}
              style={{ width, height: sliceDisplayHeights[idx] }}
              contentFit="fill"
              cachePolicy="memory-disk"
              transition={0}
            />
          ))}
        </View>
      )}
    </View>
  );
});

const ComicPanelItem = memo(function ComicPanelItem({
  uri,
  index,
  stageWidth,
  width,
  imageHeight,
  topGap,
  chapterTitle,
  totalImages,
  headers,
  onMarkButtonPress,
  onAspectRatioChange,
}: {
  uri: string;
  index: number;
  stageWidth: number;
  width: number;
  imageHeight: number;
  topGap: number;
  chapterTitle: string;
  totalImages: number;
  headers: Record<string, string>;
  onMarkButtonPress: () => void;
  onAspectRatioChange: (uri: string, ratio: number) => void;
}) {
  const showTopBanner = index === 0;
  return (
    <View style={{ width: stageWidth, alignItems: 'center', paddingTop: topGap }}>
      {showTopBanner && (
        <View style={[styles.chapterBanner, { width }]}>
          <Text style={styles.chapterBannerText} numberOfLines={1}>
            {chapterTitle}
          </Text>
          <Text style={styles.chapterBannerSub}>
            共 {totalImages} 页 · 条漫无缝模式 · 双指缩放 / 轻点呼出菜单
          </Text>
        </View>
      )}
      <ComicSingleImageSlot
        uri={uri}
        index={index}
        width={width}
        imageHeight={imageHeight}
        isPaged={false}
        headers={headers}
        onMarkButtonPress={onMarkButtonPress}
        onAspectRatioChange={onAspectRatioChange}
      />
    </View>
  );
});

const ComicSpreadItem = memo(function ComicSpreadItem({
  group,
  imageUrls,
  width,
  height,
  isRtl,
  headers,
  onMarkButtonPress,
  onWideImageDetected,
}: {
  group: ComicSpreadGroup;
  imageUrls: string[];
  width: number;
  height: number;
  isRtl: boolean;
  headers: Record<string, string>;
  onMarkButtonPress: () => void;
  onWideImageDetected: (uri: string) => void;
}) {
  if (group.pageIndexes.length === 2) {
    // RTL Japanese manga spread: reading order is pageIndexes[0] on RIGHT, pageIndexes[1] on LEFT.
    const leftIdx = isRtl ? group.pageIndexes[1] : group.pageIndexes[0];
    const rightIdx = isRtl ? group.pageIndexes[0] : group.pageIndexes[1];
    const halfWidth = Math.floor(width / 2);
    const rightWidth = width - halfWidth;

    return (
      <View style={[styles.spreadRow, { width, height }]}>
        <ComicSingleImageSlot
          uri={imageUrls[leftIdx]}
          index={leftIdx}
          width={halfWidth}
          imageHeight={height}
          isPaged
          alignToSpine="right"
          headers={headers}
          onMarkButtonPress={onMarkButtonPress}
          onWideImageDetected={onWideImageDetected}
        />
        <View pointerEvents="none" style={styles.spreadSpineLine} />
        <ComicSingleImageSlot
          uri={imageUrls[rightIdx]}
          index={rightIdx}
          width={rightWidth}
          imageHeight={height}
          isPaged
          alignToSpine="left"
          headers={headers}
          onMarkButtonPress={onMarkButtonPress}
          onWideImageDetected={onWideImageDetected}
        />
      </View>
    );
  }

  const idx = group.pageIndexes[0];
  return (
    <View style={{ width, height, justifyContent: 'center', alignItems: 'center' }}>
      <ComicSingleImageSlot
        uri={imageUrls[idx]}
        index={idx}
        width={width}
        imageHeight={height}
        isPaged
        alignToSpine="center"
        headers={headers}
        onMarkButtonPress={onMarkButtonPress}
        onWideImageDetected={onWideImageDetected}
      />
    </View>
  );
});

export function ComicReaderStage(props: ComicReaderStageProps) {
  const {
    theme,
    width,
    height,
    readMode,
    webtoonWidthPct = 0,
    webtoonGap = false,
    coverStandalone = true,
    chapterKey,
    chapterTitle,
    initialPageIndex,
    scrollInitialAnchor = 'top',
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

  const isPaged = isComicPagedMode(readMode);
  const isRtl = isComicRtlMode(readMode);
  const isDoubleSpread = isComicDoubleSpreadActive(readMode, width);

  const verticalListRef = useRef<ComponentRef<typeof FlatList<string>>>(null);
  const pagedListRef = useRef<ComponentRef<typeof FlatList<ComicSpreadGroup>>>(null);

  const clampedInitialPage = Math.min(
    Math.max(0, initialPageIndex),
    Math.max(0, imageUrls.length - 1)
  );

  const [wideVersion, setWideVersion] = useState(0);
  const widePageIndexes = useMemo(() => {
    void wideVersion;
    const set = new Set<number>();
    imageUrls.forEach((uri, idx) => {
      if (wideSpreadUriCache.has(uri)) set.add(idx);
    });
    return set;
  }, [imageUrls, wideVersion]);

  const spreadGroups = useMemo(
    () =>
      buildComicSpreadGroups(imageUrls.length, {
        doublePage: isDoubleSpread,
        coverStandalone,
        widePageIndexes,
      }),
    [imageUrls.length, isDoubleSpread, coverStandalone, widePageIndexes]
  );

  const displaySpreadGroups = useMemo(
    () => (isRtl ? [...spreadGroups].reverse() : spreadGroups),
    [spreadGroups, isRtl]
  );

  const initialLogicalSpreadIdx = findSpreadIndexForPage(spreadGroups, clampedInitialPage);

  const sessionKey = `${chapterKey}::${readMode}::${width}x${height}::${
    coverStandalone ? 1 : 0
  }::${webtoonWidthPct}::${webtoonGap ? 1 : 0}`;

  const [zoomState, setZoomState] = useState<{ key: string; level: number }>({
    key: sessionKey,
    level: 1,
  });
  const [spreadState, setSpreadState] = useState<{ key: string; idx: number }>({
    key: sessionKey,
    idx: initialLogicalSpreadIdx,
  });
  const [tapScrollTarget, setTapScrollTarget] = useState<{ seq: number; listIdx: number } | null>(
    null
  );
  const [measuredRatios, setMeasuredRatios] = useState<ReadonlyMap<string, number>>(
    () => new Map()
  );
  const [modeToast, setModeToast] = useState<string | null>(null);
  const prevReadModeRef = useRef<ComicReadMode>(readMode);

  useEffect(() => {
    if (prevReadModeRef.current === readMode) return;
    prevReadModeRef.current = readMode;
    setModeToast(getComicModeToastHint(readMode));
    const timer = setTimeout(() => {
      setModeToast(null);
    }, 2000);
    return () => clearTimeout(timer);
  }, [readMode]);

  const zoomDisplay = zoomState.key === sessionKey ? zoomState.level : 1;
  const currentSpreadIdx = Math.min(
    Math.max(0, spreadState.key === sessionKey ? spreadState.idx : initialLogicalSpreadIdx),
    Math.max(0, spreadGroups.length - 1)
  );
  const isZoomed = zoomDisplay > 1.02;

  const {
    pullState: verticalPullState,
    onViewportLayout: onVerticalViewportLayout,
    onContentHeightChange: onVerticalContentHeightChange,
    onScrollBeginDrag: onVerticalScrollBeginDrag,
    onScroll: onVerticalScroll,
    onScrollEndDrag: onVerticalScrollEndDrag,
    beginEdgeTracking: beginVerticalEdgeTracking,
    updateEdgeTracking: updateVerticalEdgeTracking,
    endEdgeTracking: endVerticalEdgeTracking,
    syncScrollOffset: syncVerticalScrollOffset,
    shouldIgnoreTap: shouldIgnoreVerticalTap,
  } = useVerticalChapterOverscroll({
    enabled: !isPaged && !isZoomed,
    resetKey: `${chapterKey}:${readMode}`,
    hasPrevChapter,
    hasNextChapter,
    onPrevChapter,
    onNextChapter,
  });

  const onPageIndexChangeRef = useRef(onPageIndexChange);
  const isRestoringRef = useRef(false);
  const lastReportedIdxRef = useRef(-1);
  const restoreTargetRef = useRef(clampedInitialPage);

  useEffect(() => {
    onPageIndexChangeRef.current = onPageIndexChange;
  }, [onPageIndexChange]);

  useEffect(() => {
    restoreTargetRef.current = clampedInitialPage;
  }, [clampedInitialPage]);

  const setZoomDisplay = useCallback(
    (level: number) => {
      setZoomState({ key: sessionKey, level });
    },
    [sessionKey]
  );

  const setCurrentSpreadIdx = useCallback(
    (idx: number) => {
      setSpreadState({ key: sessionKey, idx });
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

  const pendingRatiosRef = useRef<Map<string, number>>(new Map());
  const ratioFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (ratioFlushTimerRef.current) {
        clearTimeout(ratioFlushTimerRef.current);
        ratioFlushTimerRef.current = null;
      }
    };
  }, []);

  const handleAspectRatioChange = useCallback((uri: string, ratio: number) => {
    const cachedRatio = panelAspectRatioCache.get(uri);
    if (cachedRatio != null && Math.abs(cachedRatio - ratio) <= 0.015) {
      return;
    }
    panelAspectRatioCache.set(uri, ratio);
    pendingRatiosRef.current.set(uri, ratio);
    if (ratioFlushTimerRef.current) return;
    ratioFlushTimerRef.current = setTimeout(() => {
      ratioFlushTimerRef.current = null;
      const batch = pendingRatiosRef.current;
      if (batch.size === 0) return;
      const entries = Array.from(batch.entries());
      batch.clear();
      setMeasuredRatios((previous) => {
        let changed = false;
        const next = new Map(previous);
        for (const [k, v] of entries) {
          if (next.get(k) !== v) {
            next.set(k, v);
            changed = true;
          }
        }
        return changed ? next : previous;
      });
    }, 120);
  }, []);

  const handleWideImageDetected = useCallback((uri: string) => {
    if (wideSpreadUriCache.has(uri)) return;
    wideSpreadUriCache.add(uri);
    setWideVersion((v) => v + 1);
  }, []);

  const panelWidth = isPaged ? width : resolveWebtoonPanelWidth(width, webtoonWidthPct);
  const panelGap = !isPaged && webtoonGap ? WEBTOON_GAP_PX : 0;

  // Rendered image boxes and virtualized spacers must use the same heights.
  const verticalItemLayouts = useMemo(() => {
    if (isPaged) return null;
    let runningOffset = 0;
    return imageUrls.map((uri, index) => {
      const ratio =
        measuredRatios.get(uri) ?? panelAspectRatioCache.get(uri) ?? DEFAULT_PANEL_RATIO;
      const imageHeight = Math.max(160, Math.round(panelWidth * ratio));
      const topGap = index > 0 ? panelGap : 0;
      const length = imageHeight + topGap + (index === 0 ? FIRST_PANEL_BANNER_HEIGHT : 0);
      const layout = { index, imageHeight, topGap, length, offset: runningOffset };
      runningOffset += length;
      return layout;
    });
  }, [isPaged, imageUrls, measuredRatios, panelWidth, panelGap]);

  const verticalItemLayoutsRef = useRef(verticalItemLayouts);
  useEffect(() => {
    verticalItemLayoutsRef.current = verticalItemLayouts;
  }, [verticalItemLayouts]);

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

    if (!isPaged && verticalItemLayoutsRef.current?.[targetIdx]) {
      syncVerticalScrollOffset(verticalItemLayoutsRef.current[targetIdx].offset);
    }

    const bottomTimers: ReturnType<typeof setTimeout>[] = [];
    if (!isPaged && scrollInitialAnchor === 'bottom') {
      const jumpEnd = () => {
        verticalListRef.current?.scrollToEnd({ animated: false });
      };
      requestAnimationFrame(jumpEnd);
      bottomTimers.push(setTimeout(jumpEnd, 80));
      bottomTimers.push(setTimeout(jumpEnd, 220));
    }

    if (targetIdx <= 0) {
      isRestoringRef.current = false;
      return () => {
        bottomTimers.forEach(clearTimeout);
      };
    }

    // Ignore transient viewability events while FlatList restores the saved page.
    isRestoringRef.current = true;
    const unlockTimer = setTimeout(() => {
      isRestoringRef.current = false;
    }, 260);

    return () => {
      clearTimeout(unlockTimer);
      bottomTimers.forEach(clearTimeout);
    };
  }, [
    chapterKey,
    readMode,
    isPaged,
    scrollInitialAnchor,
    width,
    height,
    coverStandalone,
    webtoonWidthPct,
    webtoonGap,
    imageUrls.length,
    syncVerticalScrollOffset,
    scale,
    translateX,
    translateY,
    savedScale,
    savedTranslateX,
    savedTranslateY,
    zoomLockedSent,
  ]);

  const sourceHeadersKey = sourceHeaders
    ? JSON.stringify(
        Object.keys(sourceHeaders)
          .sort()
          .map((k) => [k, sourceHeaders[k]])
      )
    : '';

  const headers = useMemo(() => {
    const base: Record<string, string> = {
      'User-Agent': DEFAULT_USER_AGENT,
      ...(refererUrl ? { Referer: refererUrl } : {}),
    };
    if (!sourceHeadersKey) return base;
    const parsed = JSON.parse(sourceHeadersKey) as [string, string][];
    const extra: Record<string, string> = {};
    for (const [k, v] of parsed) extra[k] = v;
    return mergeHeadersCaseInsensitive(base, extra);
  }, [refererUrl, sourceHeadersKey]);

  useEffect(() => {
    if (!tapScrollTarget || !isPaged) return;
    pagedListRef.current?.scrollToIndex({
      index: Math.max(0, Math.min(displaySpreadGroups.length - 1, tapScrollTarget.listIdx)),
      animated: true,
    });
  }, [tapScrollTarget, isPaged, displaySpreadGroups.length]);

  const goToPagedSpread = useCallback(
    (nextLogicalIdx: number) => {
      if (nextLogicalIdx < 0) {
        if (hasPrevChapter) onPrevChapter();
        return;
      }
      if (nextLogicalIdx >= spreadGroups.length) {
        if (hasNextChapter) onNextChapter();
        return;
      }
      const group = spreadGroups[nextLogicalIdx];
      const pageIdx = group?.pageIndexes[0] ?? 0;
      const listIdx = isRtl ? spreadGroups.length - 1 - nextLogicalIdx : nextLogicalIdx;
      setCurrentSpreadIdx(nextLogicalIdx);
      onPageIndexChange(pageIdx);
      setTapScrollTarget((prev) => ({ seq: (prev?.seq ?? 0) + 1, listIdx }));
    },
    [
      spreadGroups,
      isRtl,
      hasPrevChapter,
      hasNextChapter,
      onPrevChapter,
      onNextChapter,
      setCurrentSpreadIdx,
      onPageIndexChange,
    ]
  );

  const handleSingleTapAtX = useCallback(
    (tapX: number) => {
      // Ignore taps that just hit an inner Pressable (retry / prev-next chapter / zoom reset)
      if (Date.now() - lastComicButtonPressAt < 220) return;
      if (!isPaged && shouldIgnoreVerticalTap()) return;

      if (isPaged && !isZoomed) {
        const action = resolveComicPagedTapAction(tapX, width, readMode);
        if (action === 'prev_page') {
          goToPagedSpread(currentSpreadIdx - 1);
          return;
        }
        if (action === 'next_page') {
          goToPagedSpread(currentSpreadIdx + 1);
          return;
        }
      }
      onToggleHud();
    },
    [
      isPaged,
      isZoomed,
      width,
      readMode,
      currentSpreadIdx,
      goToPagedSpread,
      onToggleHud,
      shouldIgnoreVerticalTap,
    ]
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
      .maxDuration(280)
      .maxDistance(28)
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
      .maxDuration(320)
      .maxDistance(24)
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

  // Pair Gesture.Native() with passive non-activating Gesture.Manual() directly on FlatList's
  // internal ScrollView (via renderScrollComponent), so Android's ReactScrollView delivers touches
  // inside RNGH's `passingTouch` pass and NEVER cancels our edge pull observer mid-drag.
  const verticalScrollGesture = useMemo(() => {
    const nativeScroll = Gesture.Native()
      .enabled(!isPaged && !isZoomed)
      .shouldCancelWhenOutside(false);
    const edgeObserver = Gesture.Manual()
      .enabled(!isPaged && !isZoomed)
      .runOnJS(true)
      .onTouchesDown((e) => {
        if (e.numberOfTouches > 1) {
          endVerticalEdgeTracking(undefined, undefined, true);
          return;
        }
        const t = e.changedTouches[0] ?? e.allTouches[0];
        if (t) beginVerticalEdgeTracking(t.absoluteX, t.absoluteY);
      })
      .onTouchesMove((e) => {
        if (e.numberOfTouches > 1) {
          endVerticalEdgeTracking(undefined, undefined, true);
          return;
        }
        const t = e.changedTouches[0] ?? e.allTouches[0];
        if (t) updateVerticalEdgeTracking(t.absoluteX, t.absoluteY);
      })
      .onTouchesUp((e) => {
        const t = e.changedTouches[0] ?? e.allTouches[0];
        endVerticalEdgeTracking(t?.absoluteX, t?.absoluteY, false);
      })
      .onTouchesCancelled(() => {
        endVerticalEdgeTracking(undefined, undefined, true);
      });
    return Gesture.Simultaneous(nativeScroll, edgeObserver);
  }, [
    isPaged,
    isZoomed,
    beginVerticalEdgeTracking,
    updateVerticalEdgeTracking,
    endVerticalEdgeTracking,
  ]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState !== 'active') {
        endVerticalEdgeTracking(undefined, undefined, true);
      }
    });
    return () => sub.remove();
  }, [endVerticalEdgeTracking]);

  const zoomAnimatedStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: translateX.get() },
      { translateY: translateY.get() },
      { scale: scale.get() },
    ],
  }));

  const initialPagedListIndex =
    displaySpreadGroups.length > 0
      ? isRtl
        ? displaySpreadGroups.length - 1 - initialLogicalSpreadIdx
        : initialLogicalSpreadIdx
      : 0;

  // Ensure RTL paged FlatList reliably lands at the right-most initial index on mount / mode switch
  useEffect(() => {
    if (!isPaged || displaySpreadGroups.length === 0) return;
    const targetOffset = initialPagedListIndex * width;
    const raf = requestAnimationFrame(() => {
      pagedListRef.current?.scrollToOffset({ offset: targetOffset, animated: false });
    });
    return () => cancelAnimationFrame(raf);
    // Only run when sessionKey resets (chapter / mode / layout / coverStandalone change)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionKey, isPaged]);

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
    !isPaged &&
    hasPrevChapter &&
    (verticalPullState === 'pulling_prev' || verticalPullState === 'ready_prev')
      ? verticalPullState === 'ready_prev'
        ? '松手就回上一话喵 (=ﾟωﾟ)ﾉ'
        : '往下拉可以回上一话喵 (ﾐⓛᆽⓛﾐ)'
      : null;

  const comicBottomBanner =
    !isPaged &&
    hasNextChapter &&
    (verticalPullState === 'pulling_next' || verticalPullState === 'ready_next')
      ? verticalPullState === 'ready_next'
        ? '松手就翻到下一话喵 (=´∇｀=)'
        : '继续上拉翻到下一话喵 (=^･ω･^=)'
      : null;

  const activeSpreadGroup = spreadGroups[currentSpreadIdx];
  const modeShortLabel = getComicModeShortLabel(readMode, isDoubleSpread);
  const spreadPageLabel = formatSpreadPageLabel(activeSpreadGroup, imageUrls.length);
  const isAtLastSpread = currentSpreadIdx >= spreadGroups.length - 1;

  return (
    <View
      style={[styles.container, { backgroundColor: stageBg }]}
      onLayout={!isPaged ? onVerticalViewportLayout : undefined}>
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
      {comicBottomBanner && (
        <View
          pointerEvents="none"
          style={[
            styles.comicOverscrollBottomPill,
            verticalPullState === 'ready_next' && { backgroundColor: '#007AFF' },
          ]}>
          <Text style={styles.comicOverscrollTopText}>{comicBottomBanner}</Text>
        </View>
      )}
      {modeToast && (
        <View pointerEvents="none" style={styles.modeToastPill}>
          <Text style={styles.modeToastText}>{modeToast}</Text>
        </View>
      )}

      <GestureDetector gesture={stageGesture}>
        <Animated.View style={[styles.zoomStage, zoomAnimatedStyle]}>
          {isPaged ? (
            <ComicPagedList
              key={sessionKey}
              ref={pagedListRef}
              data={displaySpreadGroups}
              horizontal
              pagingEnabled
              scrollEnabled={!isZoomed}
              bounces
              scrollEventThrottle={16}
              keyExtractor={(item) => item.id}
              style={styles.list}
              showsHorizontalScrollIndicator={false}
              initialScrollIndex={initialPagedListIndex > 0 ? initialPagedListIndex : undefined}
              onScrollToIndexFailed={({ index }) => {
                pagedListRef.current?.scrollToOffset({ offset: index * width, animated: false });
              }}
              initialNumToRender={2}
              maxToRenderPerBatch={2}
              windowSize={3}
              removeClippedSubviews={false}
              getItemLayout={(_, index) => ({ length: width, offset: width * index, index })}
              onMomentumScrollEnd={(e) => {
                const rawListIdx = Math.round(e.nativeEvent.contentOffset.x / Math.max(1, width));
                const clampedListIdx = Math.min(
                  displaySpreadGroups.length - 1,
                  Math.max(0, rawListIdx)
                );
                const logicalIdx = isRtl
                  ? displaySpreadGroups.length - 1 - clampedListIdx
                  : clampedListIdx;
                setCurrentSpreadIdx(logicalIdx);
                const pageIdx = spreadGroups[logicalIdx]?.pageIndexes[0] ?? 0;
                reportPageChange(pageIdx);
              }}
              renderItem={({ item }) => (
                <ComicSpreadItem
                  group={item}
                  imageUrls={imageUrls}
                  width={width}
                  height={height}
                  isRtl={isRtl}
                  headers={headers}
                  onMarkButtonPress={markButtonPress}
                  onWideImageDetected={handleWideImageDetected}
                />
              )}
            />
          ) : (
            <ComicVerticalList
              key={sessionKey}
              ref={verticalListRef}
              scrollGesture={Platform.OS === 'android' ? verticalScrollGesture : undefined}
              data={imageUrls}
              horizontal={false}
              scrollEnabled={!isZoomed}
              bounces
              alwaysBounceVertical
              overScrollMode={Platform.OS === 'android' ? 'never' : 'auto'}
              scrollEventThrottle={16}
              onScrollBeginDrag={onVerticalScrollBeginDrag}
              onScroll={onVerticalScroll}
              onScrollEndDrag={onVerticalScrollEndDrag}
              onMomentumScrollEnd={onVerticalScroll}
              onContentSizeChange={(_w, h) => onVerticalContentHeightChange(h)}
              keyExtractor={(uri, idx) => `${idx}:${uri}`}
              style={styles.list}
              showsVerticalScrollIndicator={false}
              initialScrollIndex={clampedInitialPage > 0 ? clampedInitialPage : undefined}
              initialNumToRender={4}
              maxToRenderPerBatch={4}
              windowSize={5}
              removeClippedSubviews={false}
              viewabilityConfig={COMIC_VIEWABILITY_CONFIG}
              onViewableItemsChanged={handleViewableItemsChanged}
              getItemLayout={(_, index) =>
                verticalItemLayouts?.[index] ?? { length: width, offset: width * index, index }
              }
              renderItem={({ item, index }) => (
                <ComicPanelItem
                  uri={item}
                  index={index}
                  stageWidth={width}
                  width={panelWidth}
                  imageHeight={verticalItemLayouts?.[index].imageHeight ?? height}
                  topGap={verticalItemLayouts?.[index].topGap ?? 0}
                  chapterTitle={chapterTitle}
                  totalImages={imageUrls.length}
                  headers={headers}
                  onMarkButtonPress={markButtonPress}
                  onAspectRatioChange={handleAspectRatioChange}
                />
              )}
              ListFooterComponent={
                <View style={styles.footerWrap}>
                  <Text
                    style={[
                      styles.footerPullHint,
                      verticalPullState === 'ready_next' && { color: '#0A84FF', fontWeight: '700' },
                    ]}>
                    {comicBottomHint}
                  </Text>
                  {(hasPrevChapter || hasNextChapter) && (
                    <View style={styles.comicFooterBtnRow}>
                      <Pressable
                        disabled={!hasPrevChapter}
                        onPress={() => {
                          markButtonPress();
                          if (hasPrevChapter) onPrevChapter();
                        }}
                        style={[styles.comicFooterBtn, !hasPrevChapter && { opacity: 0.35 }]}>
                        <Text style={styles.comicFooterBtnText}>上一话</Text>
                      </Pressable>
                      <Pressable
                        disabled={!hasNextChapter}
                        onPress={() => {
                          markButtonPress();
                          if (hasNextChapter) onNextChapter();
                        }}
                        style={[
                          styles.comicFooterBtn,
                          hasNextChapter && styles.comicFooterBtnPrimary,
                          !hasNextChapter && { opacity: 0.35 },
                        ]}>
                        <Text style={styles.comicFooterBtnText}>下一话</Text>
                      </Pressable>
                    </View>
                  )}
                </View>
              }
            />
          )}
        </Animated.View>
      </GestureDetector>

      {/* Paged mode floating page counter & quick chapter jump on last page/spread */}
      {isPaged && (
        <View
          pointerEvents="box-none"
          style={[styles.horizontalOverlay, isRtl && styles.horizontalOverlayRtl]}>
          <View style={styles.pageCounterPill}>
            <Text style={styles.pageCounterText}>
              {isRtl ? `${modeShortLabel} · ${spreadPageLabel}` : `${modeShortLabel} · ${spreadPageLabel} →`}
            </Text>
          </View>
          {isAtLastSpread && hasNextChapter && (
            <Pressable
              onPress={() => {
                markButtonPress();
                setCurrentSpreadIdx(0);
                onNextChapter();
              }}
              style={styles.nextChapterFloatBtn}>
              <Text style={styles.nextChapterFloatText}>
                {isRtl ? '← 下一话' : '下一话 →'}
              </Text>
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
  spreadRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
  },
  spreadSpineLine: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: '50%',
    width: StyleSheet.hairlineWidth,
    backgroundColor: 'rgba(255,255,255,0.12)',
    zIndex: 4,
  },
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
  comicOverscrollBottomPill: {
    position: 'absolute',
    bottom: 18,
    alignSelf: 'center',
    zIndex: 25,
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 16,
    backgroundColor: 'rgba(28, 28, 30, 0.88)',
  },
  comicFooterBtnRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
    marginTop: 14,
  },
  comicFooterBtn: {
    minWidth: 100,
    height: 36,
    paddingHorizontal: 16,
    borderRadius: 18,
    backgroundColor: '#2C2C2E',
    alignItems: 'center',
    justifyContent: 'center',
  },
  comicFooterBtnPrimary: {
    backgroundColor: '#007AFF',
  },
  comicFooterBtnText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '600',
  },
  comicOverscrollTopText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '600',
  },
  modeToastPill: {
    position: 'absolute',
    top: 48,
    alignSelf: 'center',
    zIndex: 28,
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 18,
    backgroundColor: 'rgba(0, 122, 255, 0.92)',
  },
  modeToastText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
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
  horizontalOverlayRtl: {
    flexDirection: 'row-reverse',
  },
  pageCounterPill: {
    backgroundColor: 'rgba(0,0,0,0.62)',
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
