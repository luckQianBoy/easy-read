import * as Speech from 'expo-speech';
import { router, useLocalSearchParams, usePreventRemove } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  LayoutChangeEvent,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ComicReaderStage } from '@/components/reader/ComicReaderStage';
import { PageTurnStage } from '@/components/reader/PageTurnStage';
import { type ActiveHudPanel, ReaderHud, type TtsStatus } from '@/components/reader/ReaderHud';
import { READER_THEMES } from '@/constants/reader-themes';
import { getBookById, getChaptersByBookId, markChapterCached } from '@/db/database';
import { readChapterContent, saveChapterContent } from '@/db/storage';
import { findMatchingChapterIndex } from '@/engine/chapterMatcher';
import { cleanBaseUrl, parseSourceHeaders } from '@/engine/httpClient';
import type { SearchBookCandidate } from '@/engine/legadoTypes';
import { purifyChapterContent } from '@/engine/purifier';
import {
  fetchBookInfoAndToc,
  fetchChapterContent,
  parseComicImages,
  parseRawLegadoSource,
  searchAllSources,
} from '@/engine/sourceRunner';
import {
  buildPageTtsSegments,
  mapNativeLayoutLinesToParagraphs,
  paginateChapter,
  splitParagraphs,
  type TtsSegment,
} from '@/parsers/paginator';
import { useLibraryStore } from '@/store/useLibraryStore';
import { useReaderStore } from '@/store/useReaderStore';
import type { Book, Chapter } from '@/types/models';
import { applyScreenOrientation } from '@/utils/orientation';

const SHELF_PROMPT_READING_MS = 5 * 60 * 1000;

function pickUniqueSourceCandidates(
  aggregated: { title: string; candidates: SearchBookCandidate[] }[],
  bookTitle: string
): SearchBookCandidate[] {
  const exactCandidates = aggregated
    .filter((g) => g.title === bookTitle)
    .flatMap((g) => g.candidates);
  const raw =
    exactCandidates.length > 0 ? exactCandidates : aggregated.flatMap((g) => g.candidates);
  const seen = new Set<string>();
  const unique: SearchBookCandidate[] = [];
  for (const cand of raw) {
    const key = `${cand.sourceId}:${cand.bookUrl}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(cand);
  }
  return unique.sort((a, b) => a.latencyMs - b.latencyMs);
}

export default function ReaderScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const insets = useSafeAreaInsets();
  const windowDims = useWindowDimensions();

  const [promptReadyBookId, setPromptReadyBookId] = useState<string | null>(null);
  const promptingExitRef = useRef(false);

  const rules = useLibraryStore((s) => s.rules);
  const sources = useLibraryStore((s) => s.sources);
  const saveProgress = useLibraryStore((s) => s.saveProgress);
  const switchBookSource = useLibraryStore((s) => s.switchBookSource);
  const addBookToShelf = useLibraryStore((s) => s.addBookToShelf);
  const markBookOpened = useLibraryStore((s) => s.markBookOpened);

  const themeId = useReaderStore((s) => s.theme);
  const fontSize = useReaderStore((s) => s.fontSize);
  const lineHeight = useReaderStore((s) => s.lineHeight);
  const horizontalPadding = useReaderStore((s) => s.horizontalPadding);
  const pageTurnMode = useReaderStore((s) => s.pageTurnMode);
  const comicOrientation = useReaderStore((s) => s.comicOrientation);
  const comicReadMode = useReaderStore((s) => s.comicReadMode);
  const ttsRate = useReaderStore((s) => s.ttsRate);
  const setTheme = useReaderStore((s) => s.setTheme);
  const setFontSize = useReaderStore((s) => s.setFontSize);
  const setLineHeight = useReaderStore((s) => s.setLineHeight);
  const setPageTurnMode = useReaderStore((s) => s.setPageTurnMode);
  const setComicOrientation = useReaderStore((s) => s.setComicOrientation);
  const setComicReadMode = useReaderStore((s) => s.setComicReadMode);
  const setTtsRate = useReaderStore((s) => s.setTtsRate);

  const theme = READER_THEMES[themeId];

  const [book, setBook] = useState<Book | null>(null);
  const [chapters, setChapters] = useState<Chapter[]>([]);
  const [chapterIndex, setChapterIndex] = useState(0);
  const [pageIndex, setPageIndex] = useState(0);
  const [rawContent, setRawContent] = useState('');
  const [prevChapterRaw, setPrevChapterRaw] = useState('');
  const [nextChapterRaw, setNextChapterRaw] = useState('');
  const [loading, setLoading] = useState(true);
  const [chapterLoading, setChapterLoading] = useState(false);
  const [chapterError, setChapterError] = useState<string | null>(null);
  const [retryToken, setRetryToken] = useState(0);
  const [hudOpen, setHudOpen] = useState(false);
  const [activePanel, setActivePanel] = useState<ActiveHudPanel>(null);
  const [sourceCandidates, setSourceCandidates] = useState<SearchBookCandidate[]>([]);
  const [searchingSources, setSearchingSources] = useState(false);
  const [switchingSourceId, setSwitchingSourceId] = useState<string | null>(null);
  const [ttsStatus, setTtsStatus] = useState<TtsStatus>('idle');
  const [ttsHighlight, setTtsHighlight] = useState<TtsSegment | null>(null);
  const ttsSessionIdRef = useRef(0);
  const ttsNativePausedRef = useRef(false);
  const ttsPageIndexRef = useRef(0);
  const ttsSegmentsRef = useRef<TtsSegment[]>([]);
  const ttsSegmentIndexRef = useRef(0);
  const autoSpeakChapterRef = useRef<number | null>(null);
  const pagesRef = useRef<ReturnType<typeof paginateChapter>>([]);
  const chaptersRef = useRef<Chapter[]>([]);
  const chapterIndexRef = useRef(0);
  const ttsRateRef = useRef(ttsRate);
  const ttsStatusRef = useRef<TtsStatus>('idle');
  const [stageSize, setStageSize] = useState({
    width: windowDims.width,
    height: Math.max(360, windowDims.height),
  });
  const [measuredMap, setMeasuredMap] = useState<Record<string, string[][]>>({});

  const stopTts = useCallback(() => {
    ttsSessionIdRef.current += 1;
    autoSpeakChapterRef.current = null;
    ttsNativePausedRef.current = false;
    ttsSegmentsRef.current = [];
    ttsSegmentIndexRef.current = 0;
    ttsStatusRef.current = 'idle';
    setTtsStatus('idle');
    setTtsHighlight(null);
    void Speech.stop();
  }, []);

  // Load book metadata and chapter index list
  useEffect(() => {
    let active = true;
    async function load() {
      if (!id) return;
      setLoading(true);
      const [loadedBook, loadedChapters] = await Promise.all([
        getBookById(id),
        getChaptersByBookId(id),
      ]);
      if (!active) return;
      setBook(loadedBook);
      setChapters(loadedChapters);
      if (loadedBook) {
        const clampedChapter = Math.min(
          Math.max(0, loadedBook.currentChapterIndex),
          Math.max(0, loadedChapters.length - 1)
        );
        setChapterIndex(clampedChapter);
        setPageIndex(Math.max(0, loadedBook.currentPageIndex));
        void markBookOpened(loadedBook.id);
      }
      setLoading(false);
    }
    void load();
    return () => {
      active = false;
      ttsSessionIdRef.current += 1;
      autoSpeakChapterRef.current = null;
      ttsNativePausedRef.current = false;
      void Speech.stop();
    };
  }, [id, markBookOpened]);

  const activeSourceRecord = useMemo(
    () => (book?.sourceId ? sources.find((s) => s.id === book.sourceId) ?? null : null),
    [book, sources]
  );

  const loadOrFetchChapter = useCallback(
    async (targetBook: Book, ch: Chapter): Promise<string> => {
      const cached = await readChapterContent(targetBook.id, ch.chapterIndex, ch.localPath);
      if (cached) return cached;

      if (targetBook.origin !== 'online' || !ch.url || !activeSourceRecord) {
        return '';
      }

      const fetched = await fetchChapterContent(activeSourceRecord, ch.url);
      const localPath = await saveChapterContent(targetBook.id, ch.chapterIndex, fetched);
      await markChapterCached(targetBook.id, ch.chapterIndex, localPath, fetched.length);
      return fetched;
    },
    [activeSourceRecord]
  );

  // Load active chapter + adjacent chapters (fetching online chapters on demand & prefetching next 2)
  useEffect(() => {
    let active = true;
    async function loadChapterWindow() {
      if (!book || chapters.length === 0) return;
      const curCh = chapters[chapterIndex];
      const prevCh = chapterIndex > 0 ? chapters[chapterIndex - 1] : null;
      const nextCh = chapterIndex < chapters.length - 1 ? chapters[chapterIndex + 1] : null;
      const next2Ch = chapterIndex < chapters.length - 2 ? chapters[chapterIndex + 2] : null;
      if (!curCh) return;

      setChapterError(null);
      const curCached = await readChapterContent(book.id, curCh.chapterIndex, curCh.localPath);
      if (!active) return;

      if (curCached) {
        setRawContent(curCached);
        setChapterLoading(false);
      } else if (book.origin === 'online') {
        setChapterLoading(true);
        try {
          const fetched = await loadOrFetchChapter(book, curCh);
          if (!active) return;
          setRawContent(fetched);
        } catch (err) {
          if (!active) return;
          setChapterError(err instanceof Error ? err.message : '加载章节失败');
        } finally {
          if (active) setChapterLoading(false);
        }
      }

      // Load/prefetch previous and next 2 chapters silently in background
      const [prevText, nextText] = await Promise.all([
        prevCh
          ? readChapterContent(book.id, prevCh.chapterIndex, prevCh.localPath)
          : Promise.resolve(''),
        nextCh
          ? loadOrFetchChapter(book, nextCh).catch(() => '')
          : Promise.resolve(''),
      ]);
      if (!active) return;
      setPrevChapterRaw(prevText);
      setNextChapterRaw(nextText);

      // Silently warm chapterIndex + 2 on disk for instant continuous reading
      if (next2Ch && book.origin === 'online') {
        void loadOrFetchChapter(book, next2Ch).catch(() => '');
      }
    }
    void loadChapterWindow();
    return () => {
      active = false;
    };
  }, [book, chapters, chapterIndex, loadOrFetchChapter, retryToken]);

  const handleOpenSourceSwitcher = useCallback(() => {
    if (activePanel === 'source') {
      setActivePanel(null);
      return;
    }
    setActivePanel('source');
    if (!book) return;
    const enabled = sources.filter((s) => s.enabled && s.bookType === book.bookType);
    if (enabled.length === 0) {
      setSourceCandidates([]);
      return;
    }

    setSearchingSources(true);
    void searchAllSources(enabled, book.title, {
      concurrency: 12,
      timeoutMs: 4500,
      onProgress: (_done, _total, aggregated) => {
        setSourceCandidates(pickUniqueSourceCandidates(aggregated, book.title));
      },
    })
      .then((aggregated) => {
        setSourceCandidates(pickUniqueSourceCandidates(aggregated, book.title));
      })
      .finally(() => setSearchingSources(false));
  }, [activePanel, book, sources]);

  const handleSelectSourceCandidate = useCallback(
    async (candidate: SearchBookCandidate) => {
      if (!book) return;
      const targetSource = sources.find((s) => s.id === candidate.sourceId);
      if (!targetSource) return;

      setSwitchingSourceId(candidate.sourceId);
      stopTts();
      try {
        const tocRes = await fetchBookInfoAndToc(targetSource, candidate.bookUrl);
        if (tocRes.chapters.length === 0) {
          Alert.alert('换源失败', `书源「${targetSource.name}」未解析出有效目录`);
          return;
        }
        const curTitle = chapters[chapterIndex]?.title ?? '';
        const matchedIdx = findMatchingChapterIndex(tocRes.chapters, curTitle, chapterIndex);
        const newChapters = await switchBookSource(book.id, {
          sourceId: targetSource.id,
          sourceName: targetSource.name,
          bookUrl: candidate.bookUrl,
          latestChapterTitle:
            tocRes.latestChapter || tocRes.chapters[tocRes.chapters.length - 1]?.title || '',
          tocEntries: tocRes.chapters,
          matchedChapterIndex: matchedIdx,
        });

        setBook({
          ...book,
          origin: 'online',
          sourceId: targetSource.id,
          sourceName: targetSource.name,
          bookUrl: candidate.bookUrl,
          totalChapters: newChapters.length,
          currentChapterIndex: matchedIdx,
          currentPageIndex: 0,
        });
        setChapters(newChapters);
        setRawContent('');
        setPrevChapterRaw('');
        setNextChapterRaw('');
        setMeasuredMap({});
        setChapterIndex(matchedIdx);
        setPageIndex(0);
        setActivePanel(null);
        setHudOpen(false);
        setRetryToken((t) => t + 1);
      } catch (err) {
        Alert.alert('换源失败', err instanceof Error ? err.message : '无法拉取该书源目录');
      } finally {
        setSwitchingSourceId(null);
      }
    },
    [book, sources, chapters, chapterIndex, switchBookSource, stopTts]
  );

  const currentChapter = chapters[chapterIndex];
  const prevChapter = chapterIndex > 0 ? chapters[chapterIndex - 1] : null;
  const nextChapter = chapterIndex < chapters.length - 1 ? chapters[chapterIndex + 1] : null;

  const isComicBook = book?.bookType === 'comic';

  const immersiveIsDarkBg = isComicBook || theme.isDark;
  // iOS Expo Go ignores setHidden on Dynamic Island devices; during immersive reading (!hudOpen),
  // match status bar icon polarity to the background (dark-on-dark / light-on-light) so time,
  // battery, signal & wifi visually fade out, and restore normal contrast when HUD opens.
  const statusBarStyle: 'light' | 'dark' = hudOpen
    ? theme.isDark
      ? 'light'
      : 'dark'
    : immersiveIsDarkBg
      ? 'dark'
      : 'light';

  // Explicitly drive iOS status bar hide/dim with smooth fade (and restore on unmount)
  useEffect(() => {
    StatusBar.setStyle(statusBarStyle, true);
    StatusBar.setHidden(!hudOpen, 'fade');
  }, [statusBarStyle, hudOpen]);

  useEffect(() => {
    return () => {
      StatusBar.setHidden(false, 'fade');
      StatusBar.setStyle('auto', true);
    };
  }, []);

  // Sync physical screen orientation for comic reading (and restore portrait on exit)
  useEffect(() => {
    void applyScreenOrientation(isComicBook ? comicOrientation : 'portrait');
  }, [isComicBook, comicOrientation]);

  useEffect(() => {
    return () => {
      void applyScreenOrientation('portrait');
    };
  }, []);
  const comicImageUrls = useMemo(
    () => (isComicBook ? parseComicImages(rawContent) : []),
    [isComicBook, rawContent]
  );

  const comicSourceHeaders = useMemo(() => {
    if (!isComicBook || !activeSourceRecord) return undefined;
    const rawSource = parseRawLegadoSource(activeSourceRecord);
    if (!rawSource?.header) return undefined;
    return parseSourceHeaders(rawSource.header, cleanBaseUrl(activeSourceRecord.url));
  }, [isComicBook, activeSourceRecord]);

  const comicRefererUrl = useMemo(() => {
    const cleanSourceUrl = activeSourceRecord?.url ? cleanBaseUrl(activeSourceRecord.url) : '';
    const chapUrl = currentChapter?.url ?? '';
    // For API endpoints (`api.` or `/api/`), CDN image servers expect the website origin as Referer
    if (cleanSourceUrl && (!chapUrl || /\/\/api\.|\/api\//i.test(chapUrl))) {
      return cleanSourceUrl;
    }
    return chapUrl || cleanSourceUrl;
  }, [activeSourceRecord, currentChapter]);

  const purifiedContent = useMemo(
    () => (isComicBook ? '' : purifyChapterContent(rawContent, rules, book?.id)),
    [isComicBook, rawContent, rules, book?.id]
  );

  const prevPurified = useMemo(
    () => (prevChapter && prevChapterRaw ? purifyChapterContent(prevChapterRaw, rules, book?.id) : ''),
    [prevChapter, prevChapterRaw, rules, book?.id]
  );

  const nextPurified = useMemo(
    () => (nextChapter && nextChapterRaw ? purifyChapterContent(nextChapterRaw, rules, book?.id) : ''),
    [nextChapter, nextChapterRaw, rules, book?.id]
  );

  const usableWidth = Math.max(160, stageSize.width - horizontalPadding * 2);
  const linePx = Math.round(fontSize * lineHeight);
  const layoutSig = `${usableWidth}:${fontSize}:${linePx}`;

  const curMeasureKey = currentChapter ? `${currentChapter.id}:${layoutSig}` : '';
  const prevMeasureKey = prevChapter ? `${prevChapter.id}:${layoutSig}` : '';
  const nextMeasureKey = nextChapter ? `${nextChapter.id}:${layoutSig}` : '';

  const curParagraphs = useMemo(() => splitParagraphs(purifiedContent), [purifiedContent]);
  const prevParagraphs = useMemo(() => splitParagraphs(prevPurified), [prevPurified]);
  const nextParagraphs = useMemo(() => splitParagraphs(nextPurified), [nextPurified]);

  const pageMetrics = useMemo(
    () => ({
      width: stageSize.width,
      height: stageSize.height,
      fontSize,
      lineHeight,
      horizontalPadding,
    }),
    [stageSize.width, stageSize.height, fontSize, lineHeight, horizontalPadding]
  );

  const pages = useMemo(
    () =>
      paginateChapter(currentChapter?.title ?? '', purifiedContent, {
        ...pageMetrics,
        measuredParagraphs: curMeasureKey ? measuredMap[curMeasureKey] : null,
      }),
    [currentChapter?.title, purifiedContent, pageMetrics, curMeasureKey, measuredMap]
  );

  const prevChapterLastPage = useMemo(() => {
    if (!prevChapter || !prevPurified) return null;
    const prevPages = paginateChapter(prevChapter.title, prevPurified, {
      ...pageMetrics,
      measuredParagraphs: prevMeasureKey ? measuredMap[prevMeasureKey] : null,
    });
    return prevPages[prevPages.length - 1] ?? null;
  }, [prevChapter, prevPurified, pageMetrics, prevMeasureKey, measuredMap]);

  const nextChapterFirstPage = useMemo(() => {
    if (!nextChapter || !nextPurified) return null;
    const nextPages = paginateChapter(nextChapter.title, nextPurified, {
      ...pageMetrics,
      measuredParagraphs: nextMeasureKey ? measuredMap[nextMeasureKey] : null,
    });
    return nextPages[0] ?? null;
  }, [nextChapter, nextPurified, pageMetrics, nextMeasureKey, measuredMap]);

  const handleMeasuredLayout = useCallback(
    (key: string, paragraphs: string[], nativeLines: { text: string }[]) => {
      if (!key || paragraphs.length === 0) return;
      const mapped = mapNativeLayoutLinesToParagraphs(paragraphs, nativeLines);
      if (!mapped) return;
      setMeasuredMap((prev) => {
        if (prev[key]) return prev;
        return { ...prev, [key]: mapped };
      });
    },
    []
  );

  const safePageIndex = isComicBook
    ? comicImageUrls.length > 0
      ? Math.min(pageIndex, comicImageUrls.length - 1)
      : pageIndex
    : Math.min(pageIndex, Math.max(0, pages.length - 1));

  // Persist reading progress only after chapter content is loaded (avoid clobbering saved page with 0)
  useEffect(() => {
    if (!book || loading || chapterLoading || chapters.length === 0) return;
    if (isComicBook && comicImageUrls.length === 0) return;
    if (!isComicBook && !rawContent) return;
    void saveProgress(book.id, chapterIndex, safePageIndex);
  }, [
    book,
    loading,
    chapterLoading,
    chapters.length,
    isComicBook,
    comicImageUrls.length,
    rawContent,
    chapterIndex,
    safePageIndex,
    saveProgress,
  ]);

  useEffect(() => {
    pagesRef.current = pages;
    chaptersRef.current = chapters;
    chapterIndexRef.current = chapterIndex;
    ttsRateRef.current = ttsRate;
    ttsStatusRef.current = ttsStatus;
  }, [pages, chapters, chapterIndex, ttsRate, ttsStatus]);

  // Track active foreground reading duration; arm exit shelf prompt after 5 minutes
  useEffect(() => {
    if (!id) return;
    promptingExitRef.current = false;
    let accumulatedMs = 0;
    let activeStartMs: number | null = AppState.currentState === 'active' ? Date.now() : null;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const scheduleTimer = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      const remaining = Math.max(0, SHELF_PROMPT_READING_MS - accumulatedMs);
      timer = setTimeout(() => {
        setPromptReadyBookId(id);
      }, remaining);
    };

    if (activeStartMs != null) {
      scheduleTimer();
    }

    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        if (activeStartMs == null) {
          activeStartMs = Date.now();
          scheduleTimer();
        }
      } else {
        if (activeStartMs != null) {
          accumulatedMs += Date.now() - activeStartMs;
          activeStartMs = null;
        }
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
      }
    });

    return () => {
      if (timer) clearTimeout(timer);
      sub.remove();
    };
  }, [id]);

  // Prompt to add to bookshelf on exit (both back button & iOS swipe-back) after 5 min reading
  const shouldPromptShelf = Boolean(book && !book.inShelf && promptReadyBookId === book.id);
  usePreventRemove(shouldPromptShelf, ({ repeat }) => {
    if (!book || promptingExitRef.current) return;
    stopTts();
    promptingExitRef.current = true;
    Alert.alert(
      '加入书架',
      `你已阅读《${book.title}》超过 5 分钟，是否加入书架以便下次继续阅读？`,
      [
        {
          text: '暂不加入',
          style: 'cancel',
          onPress: () => {
            promptingExitRef.current = false;
            setPromptReadyBookId(null);
            repeat();
          },
        },
        {
          text: '加入书架',
          onPress: () => {
            void addBookToShelf(book.id).finally(() => {
              setBook((prev) => (prev ? { ...prev, inShelf: true } : prev));
              promptingExitRef.current = false;
              setPromptReadyBookId(null);
              repeat();
            });
          },
        },
      ],
      {
        cancelable: true,
        onDismiss: () => {
          promptingExitRef.current = false;
        },
      }
    );
  });

  const handleExitReader = useCallback(() => {
    stopTts();
    router.back();
  }, [stopTts]);

  const handleStageLayout = (e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    if (width > 100 && height > 120) {
      setStageSize((prev) =>
        Math.abs(prev.width - width) < 2 && Math.abs(prev.height - height) < 2
          ? prev
          : { width, height }
      );
    }
  };

  const goToChapter = useCallback(
    (targetIndex: number, startAtEnd = false, keepTts = false) => {
      if (targetIndex < 0 || targetIndex >= chapters.length) return;
      if (!keepTts) {
        stopTts();
      }
      // Swap preloaded adjacent chapter text synchronously in the same render batch
      // so there is zero frame showing old chapter text under the new chapter title.
      if (targetIndex === chapterIndex + 1 && nextChapterRaw) {
        setPrevChapterRaw(rawContent);
        setRawContent(nextChapterRaw);
        setNextChapterRaw('');
      } else if (targetIndex === chapterIndex - 1 && prevChapterRaw) {
        setNextChapterRaw(rawContent);
        setRawContent(prevChapterRaw);
        setPrevChapterRaw('');
      } else {
        setRawContent('');
        setPrevChapterRaw('');
        setNextChapterRaw('');
      }
      setChapterIndex(targetIndex);
      setPageIndex(startAtEnd ? Number.MAX_SAFE_INTEGER : 0);
    },
    [chapters.length, stopTts, chapterIndex, rawContent, nextChapterRaw, prevChapterRaw]
  );

  const speakPageAt = useCallback(
    async function speakPage(
      targetPageIndex: number,
      rate: number,
      segmentIndex = 0,
      interruptCurrent = true,
      existingSegments?: TtsSegment[]
    ) {
      const latestPages = pagesRef.current;
      if (latestPages.length === 0) {
        stopTts();
        return;
      }

      const clampedIdx = Math.max(0, Math.min(targetPageIndex, latestPages.length - 1));
      const segments =
        existingSegments && existingSegments.length > 0
          ? existingSegments
          : buildPageTtsSegments(latestPages[clampedIdx]);

      // Skip blank pages automatically and move to the next page / chapter
      if (segments.length === 0 || segmentIndex >= segments.length) {
        if (clampedIdx < latestPages.length - 1) {
          setPageIndex(clampedIdx + 1);
          void speakPage(clampedIdx + 1, rate, 0, interruptCurrent);
        } else if (chapterIndexRef.current < chaptersRef.current.length - 1) {
          const nextCh = chapterIndexRef.current + 1;
          autoSpeakChapterRef.current = nextCh;
          setTtsHighlight(null);
          goToChapter(nextCh, false, true);
        } else {
          stopTts();
        }
        return;
      }

      const safeSegIdx = Math.max(0, Math.min(segmentIndex, segments.length - 1));
      const seg = segments[safeSegIdx];

      const sessionId = ++ttsSessionIdRef.current;
      ttsNativePausedRef.current = false;
      ttsPageIndexRef.current = clampedIdx;
      ttsSegmentsRef.current = segments;
      ttsSegmentIndexRef.current = safeSegIdx;
      ttsStatusRef.current = 'playing';
      setTtsStatus('playing');
      setTtsHighlight(seg);

      if (interruptCurrent) {
        try {
          await Speech.stop();
        } catch {
          // Ignore stop errors before starting a fresh utterance
        }
        if (ttsSessionIdRef.current !== sessionId) return;
      }

      Speech.speak(seg.text, {
        language: 'zh-CN',
        rate,
        onDone: () => {
          if (ttsSessionIdRef.current !== sessionId) return;
          const nextSegIdx = safeSegIdx + 1;
          if (nextSegIdx < segments.length) {
            void speakPage(clampedIdx, ttsRateRef.current, nextSegIdx, false, segments);
            return;
          }
          const curPages = pagesRef.current;
          const nextPageIdx = clampedIdx + 1;
          if (nextPageIdx < curPages.length) {
            setPageIndex(nextPageIdx);
            void speakPage(nextPageIdx, ttsRateRef.current, 0, false);
          } else if (chapterIndexRef.current < chaptersRef.current.length - 1) {
            const nextCh = chapterIndexRef.current + 1;
            autoSpeakChapterRef.current = nextCh;
            setTtsHighlight(null);
            goToChapter(nextCh, false, true);
          } else {
            ttsStatusRef.current = 'idle';
            setTtsStatus('idle');
            setTtsHighlight(null);
          }
        },
        onStopped: () => {
          if (ttsSessionIdRef.current !== sessionId) return;
          ttsNativePausedRef.current = false;
          ttsStatusRef.current = 'idle';
          setTtsStatus('idle');
          setTtsHighlight(null);
        },
        onError: () => {
          if (ttsSessionIdRef.current !== sessionId) return;
          ttsNativePausedRef.current = false;
          ttsStatusRef.current = 'idle';
          setTtsStatus('idle');
          setTtsHighlight(null);
        },
      });
    },
    [goToChapter, stopTts]
  );

  // Continue TTS automatically once the next chapter finishes loading
  useEffect(() => {
    if (autoSpeakChapterRef.current !== chapterIndex) return;
    if (chapterLoading || isComicBook || !rawContent || pages.length === 0) return;
    autoSpeakChapterRef.current = null;
    pagesRef.current = pages;
    void speakPageAt(0, ttsRateRef.current, 0, false);
  }, [chapterIndex, chapterLoading, isComicBook, rawContent, pages, speakPageAt]);

  const handleNextPage = useCallback(
    (steps = 1) => {
      const targetPage = safePageIndex + steps;
      if (targetPage <= pages.length - 1) {
        setPageIndex(targetPage);
        if (ttsStatusRef.current === 'playing') {
          void speakPageAt(targetPage, ttsRateRef.current, 0);
        }
        return;
      }
      if (chapterIndex < chapters.length - 1) {
        const keepTts = ttsStatusRef.current === 'playing';
        if (keepTts) {
          autoSpeakChapterRef.current = chapterIndex + 1;
        }
        goToChapter(chapterIndex + 1, false, keepTts);
        return;
      }
      if (safePageIndex < pages.length - 1) {
        setPageIndex(pages.length - 1);
        if (ttsStatusRef.current === 'playing') {
          void speakPageAt(pages.length - 1, ttsRateRef.current, 0);
        }
        return;
      }
      Alert.alert('已到末尾', '已经是最后一页了。');
    },
    [safePageIndex, pages.length, chapterIndex, chapters.length, goToChapter, speakPageAt]
  );

  const handlePrevPage = useCallback(
    (steps = 1) => {
      const targetPage = safePageIndex - steps;
      if (targetPage >= 0) {
        setPageIndex(targetPage);
        if (ttsStatusRef.current === 'playing') {
          void speakPageAt(targetPage, ttsRateRef.current, 0);
        }
        return;
      }
      if (chapterIndex > 0) {
        goToChapter(chapterIndex - 1, true);
        return;
      }
      if (safePageIndex > 0) {
        setPageIndex(0);
        if (ttsStatusRef.current === 'playing') {
          void speakPageAt(0, ttsRateRef.current, 0);
        }
        return;
      }
      Alert.alert('已到开头', '已经是第一页了。');
    },
    [safePageIndex, chapterIndex, goToChapter, speakPageAt]
  );

  const handlePauseTts = useCallback(async () => {
    if (ttsStatusRef.current !== 'playing') return;
    if (Platform.OS === 'ios' || Platform.OS === 'web') {
      try {
        await Speech.pause();
        ttsNativePausedRef.current = true;
        ttsStatusRef.current = 'paused';
        setTtsStatus('paused');
        return;
      } catch {
        // Fallback to stop + resume-from-offset below
      }
    }
    ttsSessionIdRef.current += 1;
    ttsNativePausedRef.current = false;
    ttsStatusRef.current = 'paused';
    setTtsStatus('paused');
    void Speech.stop();
  }, []);

  const handleResumeTts = useCallback(async () => {
    if (ttsStatusRef.current !== 'paused') return;
    // If user flipped to another page while paused, start reading from the new current page
    if (safePageIndex !== ttsPageIndexRef.current) {
      void speakPageAt(safePageIndex, ttsRateRef.current, 0);
      return;
    }
    if (ttsNativePausedRef.current && (Platform.OS === 'ios' || Platform.OS === 'web')) {
      try {
        ttsNativePausedRef.current = false;
        ttsStatusRef.current = 'playing';
        setTtsStatus('playing');
        await Speech.resume();
        return;
      } catch {
        // Fall through to offset restart
      }
    }
    void speakPageAt(
      ttsPageIndexRef.current,
      ttsRateRef.current,
      ttsSegmentIndexRef.current,
      true,
      ttsSegmentsRef.current
    );
  }, [safePageIndex, speakPageAt]);

  const handleToggleTtsPlayPause = useCallback(() => {
    if (ttsStatusRef.current === 'playing') {
      void handlePauseTts();
      return;
    }
    if (ttsStatusRef.current === 'paused') {
      void handleResumeTts();
      return;
    }
    void speakPageAt(safePageIndex, ttsRateRef.current, 0, true);
  }, [handlePauseTts, handleResumeTts, safePageIndex, speakPageAt]);

  const handleCycleTtsRate = useCallback(() => {
    const next = ttsRate >= 1.8 ? 0.8 : Number((ttsRate + 0.2).toFixed(1));
    setTtsRate(next);
    ttsRateRef.current = next;
    if (ttsStatusRef.current === 'playing') {
      void speakPageAt(
        ttsPageIndexRef.current,
        next,
        ttsSegmentIndexRef.current,
        true,
        ttsSegmentsRef.current
      );
    } else if (ttsStatusRef.current === 'paused' && ttsNativePausedRef.current) {
      // Discard the old-rate native paused utterance so Resume applies the new rate on current sentence
      ttsSessionIdRef.current += 1;
      ttsNativePausedRef.current = false;
      void Speech.stop();
    }
  }, [ttsRate, setTtsRate, speakPageAt]);

  if (loading || !book) {
    return (
      <View style={[styles.center, { backgroundColor: theme.background }]}>
        <ActivityIndicator color={theme.accent} />
      </View>
    );
  }

  const currentPage = pages[safePageIndex] ?? pages[0];
  const prevPage = safePageIndex > 0 ? pages[safePageIndex - 1] : prevChapterLastPage;
  const nextPage = safePageIndex < pages.length - 1 ? pages[safePageIndex + 1] : nextChapterFirstPage;

  const statusBarScrimColor = isComicBook
    ? 'rgba(12, 12, 14, 0.82)'
    : theme.id === 'dark'
      ? 'rgba(18, 18, 20, 0.75)'
      : theme.id === 'sepia'
        ? 'rgba(247, 241, 227, 0.78)'
        : theme.id === 'green'
          ? 'rgba(227, 237, 224, 0.78)'
          : 'rgba(255, 255, 255, 0.82)';

  return (
    <View
      style={[
        styles.root,
        { backgroundColor: isComicBook ? (theme.isDark ? '#000000' : '#111113') : theme.background },
        !isComicBook && {
          paddingTop: Math.max(14, insets.top),
          paddingBottom: Math.max(12, insets.bottom),
        },
      ]}>
      <StatusBar
        style={statusBarStyle}
        hidden={!hudOpen}
        hideTransitionAnimation="fade"
        animated
      />

      {/* Offscreen native CoreText measurers for exact zero-error pagination */}
      <View pointerEvents="none" style={styles.hiddenMeasurerHost}>
        {curMeasureKey && !measuredMap[curMeasureKey] && curParagraphs.length > 0 && (
          <Text
            key={curMeasureKey}
            style={{
              width: usableWidth,
              fontSize,
              lineHeight: linePx,
              textAlign: 'justify',
            }}
            onTextLayout={(e) =>
              handleMeasuredLayout(curMeasureKey, curParagraphs, e.nativeEvent.lines)
            }>
            {curParagraphs.map((p) => `\u3000\u3000${p}`).join('\n')}
          </Text>
        )}
        {prevMeasureKey && !measuredMap[prevMeasureKey] && prevParagraphs.length > 0 && (
          <Text
            key={prevMeasureKey}
            style={{
              width: usableWidth,
              fontSize,
              lineHeight: linePx,
              textAlign: 'justify',
            }}
            onTextLayout={(e) =>
              handleMeasuredLayout(prevMeasureKey, prevParagraphs, e.nativeEvent.lines)
            }>
            {prevParagraphs.map((p) => `\u3000\u3000${p}`).join('\n')}
          </Text>
        )}
        {nextMeasureKey && !measuredMap[nextMeasureKey] && nextParagraphs.length > 0 && (
          <Text
            key={nextMeasureKey}
            style={{
              width: usableWidth,
              fontSize,
              lineHeight: linePx,
              textAlign: 'justify',
            }}
            onTextLayout={(e) =>
              handleMeasuredLayout(nextMeasureKey, nextParagraphs, e.nativeEvent.lines)
            }>
            {nextParagraphs.map((p) => `\u3000\u3000${p}`).join('\n')}
          </Text>
        )}
      </View>

      {/* Main Content Stage (immersive full-screen; exact inner layout measured via onLayout) */}
      <View style={styles.stageWrap} onLayout={handleStageLayout}>
        {chapterLoading ? (
          <Pressable
            onPress={() =>
              setHudOpen((open) => {
                if (open) setActivePanel(null);
                return !open;
              })
            }
            style={styles.center}>
            <ActivityIndicator color={theme.accent} />
            <Text style={{ color: theme.subText, fontSize: 13, marginTop: 10 }}>
              正在从书源加载正文…（轻点屏幕可呼出菜单）
            </Text>
          </Pressable>
        ) : chapterError ? (
          <Pressable
            onPress={() =>
              setHudOpen((open) => {
                if (open) setActivePanel(null);
                return !open;
              })
            }
            style={styles.errorBox}>
            <Text style={{ color: theme.text, fontSize: 15, fontWeight: '600' }}>正文加载失败</Text>
            <Text style={{ color: theme.subText, fontSize: 12, textAlign: 'center', marginTop: 6 }}>
              {chapterError}
            </Text>
            <Text style={{ color: theme.subText, fontSize: 11, marginTop: 6, opacity: 0.7 }}>
              轻点空白区域可呼出顶部与底部菜单
            </Text>
            <View style={styles.errorActions}>
              <Pressable
                onPress={handleExitReader}
                style={[styles.errorBtn, { borderColor: theme.border }]}>
                <Text style={{ color: theme.text, fontSize: 13, fontWeight: '600' }}>
                  {book.inShelf ? '返回书架' : '返回'}
                </Text>
              </Pressable>
              <Pressable
                onPress={() => setRetryToken((t) => t + 1)}
                style={[styles.errorBtn, { borderColor: theme.border }]}>
                <Text style={{ color: theme.text, fontSize: 13, fontWeight: '600' }}>重试</Text>
              </Pressable>
              <Pressable
                onPress={() => {
                  setHudOpen(true);
                  handleOpenSourceSwitcher();
                }}
                style={[styles.errorBtn, { backgroundColor: theme.accent, borderColor: theme.accent }]}>
                <Text style={{ color: '#FFFFFF', fontSize: 13, fontWeight: '600' }}>一键换源</Text>
              </Pressable>
            </View>
          </Pressable>
        ) : isComicBook ? (
          <ComicReaderStage
            theme={theme}
            width={stageSize.width}
            height={stageSize.height}
            readMode={comicReadMode}
            chapterKey={currentChapter?.id ?? book.id}
            chapterTitle={currentChapter?.title ?? book.title}
            initialPageIndex={safePageIndex}
            refererUrl={comicRefererUrl}
            sourceHeaders={comicSourceHeaders}
            imageUrls={comicImageUrls}
            hasPrevChapter={chapterIndex > 0}
            hasNextChapter={chapterIndex < chapters.length - 1}
            onPrevChapter={() => goToChapter(chapterIndex - 1, false)}
            onNextChapter={() => goToChapter(chapterIndex + 1, false)}
            onPageIndexChange={setPageIndex}
            onToggleHud={() => {
              setHudOpen((open) => {
                if (open) setActivePanel(null);
                return !open;
              });
            }}
          />
        ) : (
          <PageTurnStage
            mode={pageTurnMode}
            theme={theme}
            fontSize={fontSize}
            lineHeight={lineHeight}
            horizontalPadding={horizontalPadding}
            width={stageSize.width}
            height={stageSize.height}
            chapterTitle={currentChapter?.title ?? book.title}
            fullText={purifiedContent}
            currentPage={currentPage}
            prevPage={prevPage}
            nextPage={nextPage}
            hasPrevChapter={chapterIndex > 0}
            hasNextChapter={chapterIndex < chapters.length - 1}
            hudOpen={hudOpen}
            ttsHighlight={ttsHighlight}
            onNextPage={handleNextPage}
            onPrevPage={handlePrevPage}
            onNextChapter={() => goToChapter(chapterIndex + 1, false)}
            onPrevChapter={() => goToChapter(chapterIndex - 1, false)}
            onToggleHud={() => {
              setHudOpen((open) => {
                if (open) setActivePanel(null);
                return !open;
              });
            }}
          />
        )}
      </View>

      {/* Subtle semi-transparent top veil to soften the status-bar / notch zone during reading */}
      {!hudOpen && insets.top > 0 && (
        <View
          pointerEvents="none"
          style={[
            styles.statusBarScrim,
            { height: insets.top, backgroundColor: statusBarScrimColor },
          ]}
        />
      )}

      {/* Overlay Controls */}
      <ReaderHud
        visible={hudOpen}
        topInset={insets.top}
        bottomInset={insets.bottom}
        leftInset={insets.left}
        rightInset={insets.right}
        bookTitle={book.title}
        isComicBook={isComicBook}
        inShelf={book.inShelf}
        sourceId={book.sourceId}
        sourceName={book.sourceName}
        theme={theme}
        activePanel={activePanel}
        chapters={chapters}
        currentChapterIndex={chapterIndex}
        currentPageIndex={safePageIndex}
        totalPages={pages.length}
        fontSize={fontSize}
        lineHeight={lineHeight}
        pageTurnMode={pageTurnMode}
        comicOrientation={comicOrientation}
        comicReadMode={comicReadMode}
        ttsStatus={ttsStatus}
        ttsRate={ttsRate}
        sourceCandidates={sourceCandidates}
        searchingSources={searchingSources}
        switchingSourceId={switchingSourceId}
        onBack={handleExitReader}
        onAddToShelf={() => {
          void addBookToShelf(book.id).then(() => {
            setBook((prev) => (prev ? { ...prev, inShelf: true } : prev));
            Alert.alert('已加入书架', `《${book.title}》已保存到书架。`);
          });
        }}
        onSetPanel={setActivePanel}
        onOpenTtsPanel={() => {
          setHudOpen(true);
          setActivePanel('tts');
        }}
        onSelectChapter={(idx) => {
          goToChapter(idx, false);
          setActivePanel(null);
          setHudOpen(false);
        }}
        onPrevChapter={() => goToChapter(chapterIndex - 1, false)}
        onNextChapter={() => goToChapter(chapterIndex + 1, false)}
        onFontSizeChange={(delta) => setFontSize(fontSize + delta)}
        onLineHeightChange={(delta) => setLineHeight(lineHeight + delta)}
        onSelectTheme={setTheme}
        onSelectPageTurnMode={setPageTurnMode}
        onSelectComicOrientation={setComicOrientation}
        onSelectComicReadMode={setComicReadMode}
        onToggleTtsPlayPause={handleToggleTtsPlayPause}
        onStopTts={stopTts}
        onCycleTtsRate={handleCycleTtsRate}
        onOpenSourceSwitcher={handleOpenSourceSwitcher}
        onSelectSourceCandidate={(candidate) => void handleSelectSourceCandidate(candidate)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  stageWrap: { flex: 1 },
  errorBox: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
  },
  errorActions: {
    flexDirection: 'row',
    gap: 12,
    marginTop: 18,
  },
  errorBtn: {
    height: 38,
    paddingHorizontal: 18,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  hiddenMeasurerHost: {
    position: 'absolute',
    left: -9999,
    top: 0,
    opacity: 0,
  },
  statusBarScrim: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 15,
  },
});
