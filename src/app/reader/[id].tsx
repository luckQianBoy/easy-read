import {
  type AudioPlayer,
  createAudioPlayer,
} from 'expo-audio';
import * as Speech from 'expo-speech';
import { router, Stack, useLocalSearchParams, usePreventRemove } from 'expo-router';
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
import {
  ReaderBottomStatusFooter,
  ReaderTopChapterHeader,
} from '@/components/reader/ReaderChromeBars';
import {
  type ActiveHudPanel,
  ReaderHud,
  type SystemVoiceOption,
  type TtsStatus,
} from '@/components/reader/ReaderHud';
import { SmartPurifySheet } from '@/components/reader/SmartPurifySheet';
import { TtsSleepTimerSheet } from '@/components/reader/TtsSleepTimerSheet';
import { READER_THEMES } from '@/constants/reader-themes';
import {
  clearOnlineBookCache,
  getBookById,
  getChaptersByBookId,
  recordReadingStatsDelta,
} from '@/db/database';
import { getBooksChapterCacheSizeBytes, readChapterContent } from '@/db/storage';
import {
  ensureTtsAudioMode,
  prefetchAzureSentences,
  releaseTtsAudioSession,
  synthesizeAzureSentenceToFile,
} from '@/engine/azureTts';
import { getAzureVoicePreset, resolveSupportedStyle } from '@/engine/azureTtsConfig';
import {
  type BookCacheMode,
  type BookCacheProgress,
  cancelBookCacheTask,
  clearBookCacheTaskState,
  ensureChapterCached,
  getBookCacheTask,
  PREFETCH_AHEAD_CHAPTERS,
  startBookCacheTask,
  subscribeBookCache,
} from '@/engine/chapterCacheManager';
import { findSourceSwitchChapterIndex } from '@/engine/chapterMatcher';
import {
  clearEdgePlaybackQueue,
  prefetchEdgeSentences,
  synthesizeEdgeSentenceToFile,
  warmEdgeTtsSession,
} from '@/engine/edgeTts';
import {
  isUsableSystemVoiceId,
  loadUsableChineseSystemVoices,
} from '@/engine/systemVoices';
import {
  cleanBaseUrl,
  mergeHeadersCaseInsensitive,
  parseSourceHeaders,
} from '@/engine/httpClient';
import type { SearchBookCandidate } from '@/engine/legadoTypes';
import { purifyChapterContent } from '@/engine/purifier';
import {
  fetchBookInfoAndToc,
  parseComicImageHeaders,
  parseComicImages,
  parseRawLegadoSource,
  searchAllSources,
} from '@/engine/sourceRunner';
import {
  buildChapterTtsSegments,
  findFirstSegmentIndexForPage,
  findFirstSegmentIndexForParagraph,
  findPageIndexForSegment,
  mapNativeLayoutLinesToParagraphs,
  paginateChapter,
  resolveHighlightForPage,
  splitParagraphs,
  type ChapterTtsSegment,
} from '@/parsers/paginator';
import { useLibraryStore } from '@/store/useLibraryStore';
import { useReaderStore } from '@/store/useReaderStore';
import type { Book, Chapter, ComicOrientation, ComicReadMode, TtsEngineId } from '@/types/models';
import {
  buildChapterTtsTimeline,
  computeChapterElapsedSeconds,
  findSegmentIndexAtChapterTime,
  pickLockScreenLyricAtProgress,
  splitLockScreenLyricLines,
  type ChapterTtsTimeline,
} from '@/utils/lockScreenLyrics';
import {
  applyDefaultAppOrientation,
  applyScreenOrientation,
  isTabletDevice,
} from '@/utils/orientation';
import { mergeStableSourceCandidates } from '@/utils/sourceCandidateMerge';
import { getReaderHorizontalPadding } from '@/utils/tabletLayout';
import { resolveReaderFontFamily } from '@/utils/readerFonts';
import { toLocalDateKey } from '@/utils/readingStats';
import {
  consumeChapterForSleepTimer,
  createChapterSleepTimer,
  createTimeSleepTimer,
  extendTimeSleepTimer,
  formatSleepTimerShortLabel,
  markSleepTimerWaitingSentenceEnd,
  pauseSleepTimer,
  resumeSleepTimer,
  SLEEP_TIMER_OFF,
  type SleepTimerChapterPresetId,
  type SleepTimerState,
  type SleepTimerTimePresetId,
} from '@/utils/sleepTimer';
import {
  addEasyNowPlayingListener,
  clearEasyNowPlaying,
  isEasyNowPlayingAvailable,
  isViewControllerStatusBarSupported,
  setEasyNowPlayingKeepAlive,
  setEasyVolumeKeyTurnEnabled,
  updateEasyNowPlaying,
} from '../../../modules/easy-now-playing';

const SHELF_PROMPT_READING_MS = 5 * 60 * 1000;
const TTS_PAGE_TURN_DELAY_MS = 250;

interface TtsNavigation {
  chapterIndex: number;
  pageIndex: number;
  resumeAt: number;
  playbackStopped: Promise<void>;
}

function normalizeTitleLoose(t: string): string {
  return String(t ?? '')
    .replace(/[\s\u3000《》【】()（）·:：\-_.,，。！？!?'"]/g, '')
    .toLowerCase();
}

function sanitizeSourceCandidate(cand: SearchBookCandidate): SearchBookCandidate {
  return {
    ...cand,
    sourceId: String(cand.sourceId ?? ''),
    sourceName: String(cand.sourceName ?? '未知书源'),
    title: String(cand.title ?? ''),
    author: String(cand.author ?? ''),
    bookUrl: String(cand.bookUrl ?? ''),
    latestChapter: String(cand.latestChapter ?? ''),
    intro: String(cand.intro ?? ''),
    kind: String(cand.kind ?? ''),
    latencyMs: Number.isFinite(cand.latencyMs) ? cand.latencyMs : 0,
  };
}

function extractMatchingSourceCandidates(
  aggregated: { title: string; candidates: SearchBookCandidate[] }[],
  bookTitle: string,
  allowFuzzyFallback: boolean
): SearchBookCandidate[] {
  const safeTitle = String(bookTitle ?? '');
  const normBook = normalizeTitleLoose(safeTitle);
  const exactCandidates = aggregated
    .filter((g) => g.title === safeTitle || normalizeTitleLoose(g.title) === normBook)
    .flatMap((g) => (Array.isArray(g.candidates) ? g.candidates : []));

  const raw =
    exactCandidates.length > 0
      ? exactCandidates
      : allowFuzzyFallback
        ? aggregated.flatMap((g) => (Array.isArray(g.candidates) ? g.candidates : []))
        : [];

  const seen = new Set<string>();
  const unique: SearchBookCandidate[] = [];
  for (const item of raw) {
    if (!item || !item.sourceId || !item.bookUrl) continue;
    const cand = sanitizeSourceCandidate(item);
    const key = `${cand.sourceId}:${cand.bookUrl}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(cand);
  }
  return unique;
}

function buildCurrentSourceCandidate(book: Book): SearchBookCandidate | null {
  if (!book.sourceId || !book.bookUrl) return null;
  return {
    sourceId: book.sourceId,
    sourceName: book.sourceName || '当前书源',
    bookType: book.bookType,
    title: book.title,
    author: book.author,
    bookUrl: book.bookUrl,
    coverUrl: book.coverUrl,
    intro: book.intro,
    latestChapter: book.latestChapterTitle,
    kind: '',
    latencyMs: 0,
  };
}

export default function ReaderScreen() {
  const { id, shelfChapterId } = useLocalSearchParams<{ id: string; shelfChapterId?: string }>();
  const preserveShelfPosition = Boolean(shelfChapterId);
  const insets = useSafeAreaInsets();
  const windowDims = useWindowDimensions();

  const [promptReadyBookId, setPromptReadyBookId] = useState<string | null>(null);
  const promptingExitRef = useRef(false);
  const sourceSearchAbortRef = useRef<AbortController | null>(null);
  const sourceCandidatesBookIdRef = useRef<string | null>(null);
  const sourceCandidatesRef = useRef<SearchBookCandidate[]>([]);

  const rules = useLibraryStore((s) => s.rules);
  const addRule = useLibraryStore((s) => s.addRule);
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
  const comicWebtoonWidthPct = useReaderStore((s) => s.comicWebtoonWidthPct);
  const comicWebtoonGap = useReaderStore((s) => s.comicWebtoonGap);
  const comicCoverStandalone = useReaderStore((s) => s.comicCoverStandalone);
  const ttsRate = useReaderStore((s) => s.ttsRate);
  const ttsEngine = useReaderStore((s) => s.ttsEngine);
  const ttsSystemVoice = useReaderStore((s) => s.ttsSystemVoice);
  const edgeVoice = useReaderStore((s) => s.edgeVoice);
  const azureSpeechKey = useReaderStore((s) => s.azureSpeechKey);
  const azureSpeechRegion = useReaderStore((s) => s.azureSpeechRegion);
  const azureVoice = useReaderStore((s) => s.azureVoice);
  const azureStyle = useReaderStore((s) => s.azureStyle);
  const ttsSleepFinishSentence = useReaderStore((s) => s.ttsSleepFinishSentence);
  const ttsSleepCustomMinutes = useReaderStore((s) => s.ttsSleepCustomMinutes);
  const readerBrightness = useReaderStore((s) => s.readerBrightness);
  const readerBrightnessFollowSystem = useReaderStore((s) => s.readerBrightnessFollowSystem);
  const readerFont = useReaderStore((s) => s.readerFont);
  const volumeKeyPageTurn = useReaderStore((s) => s.volumeKeyPageTurn);
  const setTheme = useReaderStore((s) => s.setTheme);
  const setFontSize = useReaderStore((s) => s.setFontSize);
  const setLineHeight = useReaderStore((s) => s.setLineHeight);
  const setPageTurnMode = useReaderStore((s) => s.setPageTurnMode);
  const setComicOrientation = useReaderStore((s) => s.setComicOrientation);
  const setComicReadMode = useReaderStore((s) => s.setComicReadMode);
  const setComicWebtoonWidthPct = useReaderStore((s) => s.setComicWebtoonWidthPct);
  const setComicWebtoonGap = useReaderStore((s) => s.setComicWebtoonGap);
  const setComicCoverStandalone = useReaderStore((s) => s.setComicCoverStandalone);
  const setTtsRate = useReaderStore((s) => s.setTtsRate);
  const setTtsEngine = useReaderStore((s) => s.setTtsEngine);
  const setTtsSystemVoice = useReaderStore((s) => s.setTtsSystemVoice);
  const setEdgeVoice = useReaderStore((s) => s.setEdgeVoice);
  const setAzureConfig = useReaderStore((s) => s.setAzureConfig);
  const setTtsSleepFinishSentence = useReaderStore((s) => s.setTtsSleepFinishSentence);
  const setTtsSleepCustomMinutes = useReaderStore((s) => s.setTtsSleepCustomMinutes);
  const setReaderBrightness = useReaderStore((s) => s.setReaderBrightness);
  const setReaderBrightnessFollowSystem = useReaderStore((s) => s.setReaderBrightnessFollowSystem);
  const setReaderFont = useReaderStore((s) => s.setReaderFont);
  const setVolumeKeyPageTurn = useReaderStore((s) => s.setVolumeKeyPageTurn);

  const theme = READER_THEMES[themeId];
  const resolvedFontFamily = useMemo(
    () => resolveReaderFontFamily(readerFont, Platform.OS),
    [readerFont]
  );

  const [book, setBook] = useState<Book | null>(null);
  const [chapters, setChapters] = useState<Chapter[]>([]);
  const [chapterIndex, setChapterIndex] = useState(0);
  const [pageIndex, setPageIndex] = useState(0);
  const [scrollChapterAnchor, setScrollChapterAnchor] = useState<'top' | 'bottom'>('top');
  const [rawContent, setRawContent] = useState('');
  const [prevChapterRaw, setPrevChapterRaw] = useState('');
  const [nextChapterRaw, setNextChapterRaw] = useState('');
  const rawContentRef = useRef('');
  const prevChapterRawRef = useRef('');
  const nextChapterRawRef = useRef('');
  const nextChapterRetryingForRef = useRef<number | null>(null);
  const nextChapterAudioPrefetchedKeyRef = useRef('');
  const [loading, setLoading] = useState(true);
  const [chapterLoading, setChapterLoading] = useState(false);
  const [chapterError, setChapterError] = useState<string | null>(null);
  const [retryToken, setRetryToken] = useState(0);
  const [hudOpen, setHudOpen] = useState(false);
  const [activePanel, setActivePanel] = useState<ActiveHudPanel>(null);
  const [autoLandscapeForDouble, setAutoLandscapeForDouble] = useState(false);
  const prevAutoLandscapeRef = useRef(false);
  const [sourceCandidates, setSourceCandidates] = useState<SearchBookCandidate[]>([]);
  const [searchingSources, setSearchingSources] = useState(false);
  const [sourceScanProgress, setSourceScanProgress] = useState<{
    completed: number;
    total: number;
  } | null>(null);
  const [switchingSourceId, setSwitchingSourceId] = useState<string | null>(null);
  const [cacheProgress, setCacheProgress] = useState<BookCacheProgress | null>(null);
  const [purifyTargetText, setPurifyTargetText] = useState<string | null>(null);
  const [bookCacheSizeBytes, setBookCacheSizeBytes] = useState(0);
  const [ttsStatus, setTtsStatus] = useState<TtsStatus>('idle');
  const [activeTtsSegment, setActiveTtsSegment] = useState<ChapterTtsSegment | null>(null);
  const [ttsNotice, setTtsNotice] = useState<string | null>(null);
  const [sleepTimer, setSleepTimer] = useState<SleepTimerState>(SLEEP_TIMER_OFF);
  const sleepTimerRef = useRef<SleepTimerState>(SLEEP_TIMER_OFF);
  const [sleepTimerSheetVisible, setSleepTimerSheetVisible] = useState(false);
  const [sleepTimerNowMs, setSleepTimerNowMs] = useState(() => Date.now());
  const ttsSleepFinishSentenceRef = useRef(ttsSleepFinishSentence);
  const [systemVoices, setSystemVoices] = useState<SystemVoiceOption[]>([]);
  const systemVoicesRef = useRef<SystemVoiceOption[]>([]);
  const ttsSessionIdRef = useRef(0);
  const ttsNativePausedRef = useRef(false);
  const ttsPageIndexRef = useRef(0);
  const pageIndexRef = useRef(0);
  const scrollVisibleParaRef = useRef(0);
  const pageTurnModeRef = useRef(pageTurnMode);
  const chapterTtsSegmentsRef = useRef<ChapterTtsSegment[]>([]);
  const nextChapterTtsSegmentsRef = useRef<ChapterTtsSegment[]>([]);
  const chapterTtsTimelineRef = useRef<ChapterTtsTimeline>({
    totalSeconds: 1,
    segStarts: [],
    segDurations: [],
  });
  const ttsSegmentIndexRef = useRef(0);
  const [ttsNavigation, setTtsNavigation] = useState<TtsNavigation | null>(null);
  const ttsNavigationRef = useRef<TtsNavigation | null>(null);
  const activeTtsBackendRef = useRef<'none' | 'system' | 'audio'>('none');
  const azurePlayerRef = useRef<AudioPlayer | null>(null);
  const azurePlayerSubRef = useRef<{ remove: () => void } | null>(null);
  const azureFinishHandlerRef = useRef<(() => void) | null>(null);
  const azureErrorHandlerRef = useRef<((msg: string) => void) | null>(null);
  const lockScreenMetaKeyRef = useRef('');
  const activeLyricLinesRef = useRef<string[]>([]);
  const activeLyricLineRef = useRef('');
  const lastSegProgressRef = useRef(0);
  const lastAudioCurrentTimeRef = useRef(-1);
  const lastAudioProgressAtRef = useRef(0);
  const awaitingAudioPlayStartRef = useRef(false);
  const lastAutoKickAtRef = useRef(0);
  const ttsWatchdogTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const ttsSynthesizingRef = useRef(false);
  const ttsInterruptedWhilePlayingRef = useRef(false);
  const ttsInterruptedAtRef = useRef(0);
  const chapterRetryCountRef = useRef(0);
  const nextChapterRetrySegRef = useRef(-1);
  const bookRef = useRef<Book | null>(null);
  const ttsConfigRef = useRef({
    ttsEngine,
    ttsSystemVoice,
    edgeVoice,
    azureSpeechKey,
    azureSpeechRegion,
    azureVoice,
    azureStyle,
  });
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

  const clearTtsWatchdog = useCallback(() => {
    if (ttsWatchdogTimerRef.current) {
      clearInterval(ttsWatchdogTimerRef.current);
      ttsWatchdogTimerRef.current = null;
    }
  }, []);

  const pauseAzurePlayer = useCallback(() => {
    clearTtsWatchdog();
    awaitingAudioPlayStartRef.current = false;
    azureFinishHandlerRef.current = null;
    azureErrorHandlerRef.current = null;
    try {
      azurePlayerRef.current?.pause();
    } catch {
      // Ignore pause errors on inactive player
    }
  }, [clearTtsWatchdog]);

  const interruptTtsPlayback = useCallback(async () => {
    clearEdgePlaybackQueue();
    pauseAzurePlayer();
    try {
      await Speech.stop();
    } catch {
      // Ignore stop errors before starting a fresh utterance
    }
  }, [pauseAzurePlayer]);

  const clearTtsNavigation = useCallback(() => {
    ttsNavigationRef.current = null;
    setTtsNavigation(null);
  }, []);

  const applySleepTimer = useCallback((next: SleepTimerState) => {
    sleepTimerRef.current = next;
    setSleepTimer(next);
    setSleepTimerNowMs(Date.now());
  }, []);

  const queueTtsNavigation = useCallback(
    (chapterIndex: number, pageIndex: number, delayMs = TTS_PAGE_TURN_DELAY_MS) => {
      const previous = ttsNavigationRef.current;
      if (!previous) {
        ttsSessionIdRef.current += 1;
        ttsNativePausedRef.current = false;
        ttsSynthesizingRef.current = false;
        activeTtsBackendRef.current = 'none';
        setActiveTtsSegment(null);
        setTtsNotice(null);
      }
      const navigation = {
        chapterIndex,
        pageIndex,
        resumeAt: Date.now() + delayMs,
        playbackStopped: previous?.playbackStopped ?? interruptTtsPlayback(),
      };
      ttsNavigationRef.current = navigation;
      setTtsNavigation(navigation);
    },
    [interruptTtsPlayback]
  );

  const destroyAzurePlayer = useCallback(() => {
    clearTtsWatchdog();
    awaitingAudioPlayStartRef.current = false;
    azureFinishHandlerRef.current = null;
    azureErrorHandlerRef.current = null;
    lockScreenMetaKeyRef.current = '';
    activeLyricLinesRef.current = [];
    activeLyricLineRef.current = '';
    lastSegProgressRef.current = 0;
    azurePlayerSubRef.current?.remove();
    azurePlayerSubRef.current = null;
    if (isEasyNowPlayingAvailable) {
      setEasyNowPlayingKeepAlive(false);
      clearEasyNowPlaying();
    }
    const player = azurePlayerRef.current;
    azurePlayerRef.current = null;
    if (!player) return;
    try {
      player.clearLockScreenControls();
    } catch {
      // Ignore lock screen cleanup errors
    }
    try {
      player.pause();
      player.remove();
    } catch {
      // Ignore audio player cleanup errors
    }
  }, [clearTtsWatchdog]);

  const syncLockScreenMetadata = useCallback(
    (
      player: AudioPlayer | null,
      lyricLine?: string,
      intraSegmentRatio = 0,
      isPlayingOverride?: boolean,
      forceUpdate = false
    ) => {
      if (Platform.OS === 'web') return;
      const curBook = bookRef.current;
      const curChap = chaptersRef.current[chapterIndexRef.current];
      const cleanLyric = lyricLine?.trim() ?? '';
      if (cleanLyric) {
        activeLyricLineRef.current = cleanLyric;
      }
      const title = cleanLyric || curChap?.title || curBook?.title || '闪耀之书听书';
      const artist =
        curBook?.title && curChap?.title
          ? `${curBook.title} · ${curChap.title}`
          : curBook?.title || curChap?.title || '闪耀之书';
      const artworkUrl =
        curBook?.coverUrl && /^https?:\/\//i.test(curBook.coverUrl)
          ? curBook.coverUrl
          : undefined;
      const isPlaying = isPlayingOverride ?? ttsStatusRef.current === 'playing';
      const segIdx = ttsSegmentIndexRef.current;
      const totalSegs = chapterTtsSegmentsRef.current.length;
      const hasPrevious = segIdx > 0 || chapterIndexRef.current > 0;
      const hasNext =
        segIdx + 1 < totalSegs || chapterIndexRef.current < chaptersRef.current.length - 1;

      if (isEasyNowPlayingAvailable) {
        const timeline = chapterTtsTimelineRef.current;
        const elapsedSeconds = computeChapterElapsedSeconds(timeline, segIdx, intraSegmentRatio);
        const metaKey = `np|${title}|${artist}|${artworkUrl ?? ''}|${isPlaying ? 1 : 0}|${segIdx}|${timeline.totalSeconds}`;
        if (!forceUpdate && lockScreenMetaKeyRef.current === metaKey) return;
        lockScreenMetaKeyRef.current = metaKey;
        updateEasyNowPlaying({
          title,
          artist,
          albumTitle: '闪耀之书',
          artworkUrl,
          durationSeconds: timeline.totalSeconds,
          elapsedSeconds,
          isPlaying,
          hasPrevious,
          hasNext,
        });
        return;
      }

      if (!player) return;
      const metaKey = `${title}|${artist}|${artworkUrl ?? ''}`;
      if (!forceUpdate && lockScreenMetaKeyRef.current === metaKey) return;
      const metadata = {
        title,
        artist,
        albumTitle: '闪耀之书',
        ...(artworkUrl ? { artworkUrl } : {}),
      };
      try {
        if (!lockScreenMetaKeyRef.current) {
          player.setActiveForLockScreen(true, metadata, {
            isLiveStream: false,
            showSeekForward: false,
            showSeekBackward: false,
            showNextTrack: false,
            showPreviousTrack: false,
          });
        } else {
          player.updateLockScreenMetadata(metadata);
        }
        lockScreenMetaKeyRef.current = metaKey;
      } catch {
        // Non-fatal on unsupported runtimes
      }
    },
    []
  );

  const getOrCreateAzurePlayer = useCallback((): AudioPlayer => {
    if (azurePlayerRef.current) return azurePlayerRef.current;
    const player = createAudioPlayer(null, {
      keepAudioSessionActive: true,
      updateInterval: 250,
    });
    azurePlayerSubRef.current = player.addListener('playbackStatusUpdate', (status) => {
      if (status.didJustFinish) {
        awaitingAudioPlayStartRef.current = false;
        clearTtsWatchdog();
        lastSegProgressRef.current = 1;
        const handler = azureFinishHandlerRef.current;
        azureFinishHandlerRef.current = null;
        azureErrorHandlerRef.current = null;
        handler?.();
        return;
      }
      if (status.error) {
        awaitingAudioPlayStartRef.current = false;
        clearTtsWatchdog();
        const errHandler = azureErrorHandlerRef.current;
        azureFinishHandlerRef.current = null;
        azureErrorHandlerRef.current = null;
        errHandler?.(status.error);
        return;
      }
      if (status.playing) {
        awaitingAudioPlayStartRef.current = false;
      } else if (
        awaitingAudioPlayStartRef.current &&
        status.isLoaded &&
        ttsStatusRef.current === 'playing' &&
        !ttsNativePausedRef.current &&
        !ttsSynthesizingRef.current &&
        !ttsInterruptedWhilePlayingRef.current
      ) {
        // On iOS AVPlayer, calling play() right after replace() on a paused item can be swallowed
        // before AVPlayerItem reaches .readyToPlay. Kick playback immediately upon isLoaded!
        const now = Date.now();
        if (now - lastAutoKickAtRef.current >= 160) {
          lastAutoKickAtRef.current = now;
          try {
            player.play();
          } catch {
            // Watchdog below remains as fallback
          }
        }
      }
      if (status.playing && status.duration > 0) {
        if (Math.abs(status.currentTime - lastAudioCurrentTimeRef.current) > 0.05) {
          lastAudioCurrentTimeRef.current = status.currentTime;
          lastAudioProgressAtRef.current = Date.now();
        }
        const ratio = Math.max(0, Math.min(0.999, status.currentTime / status.duration));
        lastSegProgressRef.current = ratio;
        if (activeLyricLinesRef.current.length > 1) {
          const currentLine = pickLockScreenLyricAtProgress(activeLyricLinesRef.current, ratio);
          if (currentLine) {
            syncLockScreenMetadata(player, currentLine, ratio, true, false);
          }
        }
      }
    });
    azurePlayerRef.current = player;
    return player;
  }, [syncLockScreenMetadata, clearTtsWatchdog]);

  const armPlaybackWatchdog = useCallback(
    (sessionId: number, player: AudioPlayer, onStuckRecover: () => void) => {
      clearTtsWatchdog();
      const startedAt = Date.now();
      lastAudioCurrentTimeRef.current = -1;
      lastAudioProgressAtRef.current = startedAt;
      let playKickCount = 0;

      ttsWatchdogTimerRef.current = setInterval(() => {
        if (
          ttsSessionIdRef.current !== sessionId ||
          ttsStatusRef.current !== 'playing' ||
          ttsNativePausedRef.current ||
          ttsSynthesizingRef.current
        ) {
          clearTtsWatchdog();
          return;
        }
        const now = Date.now();
        const stalledMs = now - lastAudioProgressAtRef.current;
        // If AVPlayer missed initial play() right after replace(), nudge play() quickly (~500ms)
        // instead of waiting 3+ seconds in silence.
        const kickThresholds = [500, 1_200, 2_200];
        if (
          playKickCount < kickThresholds.length &&
          stalledMs >= kickThresholds[playKickCount] &&
          player.paused &&
          !player.isBuffering
        ) {
          playKickCount += 1;
          lastAutoKickAtRef.current = now;
          try {
            player.play();
          } catch {
            // Ignore nudge errors; full stall recovery runs below if still stuck
          }
          return;
        }
        // If no playback progress for 12s (e.g. dropped didJustFinish or wedged item), recover automatically
        if (stalledMs >= 12_000) {
          awaitingAudioPlayStartRef.current = false;
          clearTtsWatchdog();
          azureFinishHandlerRef.current = null;
          azureErrorHandlerRef.current = null;
          onStuckRecover();
        }
      }, 500);
    },
    [clearTtsWatchdog]
  );

  const stopTts = useCallback(() => {
    ttsSessionIdRef.current += 1;
    clearTtsNavigation();
    ttsNativePausedRef.current = false;
    ttsSynthesizingRef.current = false;
    ttsInterruptedWhilePlayingRef.current = false;
    chapterRetryCountRef.current = 0;
    nextChapterAudioPrefetchedKeyRef.current = '';
    nextChapterRetryingForRef.current = null;
    nextChapterRetrySegRef.current = -1;
    activeTtsBackendRef.current = 'none';
    ttsSegmentIndexRef.current = 0;
    ttsStatusRef.current = 'idle';
    setTtsStatus('idle');
    setActiveTtsSegment(null);
    setTtsNotice(null);
    applySleepTimer(SLEEP_TIMER_OFF);
    setSleepTimerSheetVisible(false);
    if (isEasyNowPlayingAvailable) {
      setEasyNowPlayingKeepAlive(false);
    }
    clearEdgePlaybackQueue();
    destroyAzurePlayer();
    void Speech.stop();
    void releaseTtsAudioSession();
  }, [clearTtsNavigation, applySleepTimer, destroyAzurePlayer]);

  const pauseForSleepTimer = useCallback(
    (noticeMessage: string) => {
      ttsSessionIdRef.current += 1;
      clearTtsNavigation();
      ttsSynthesizingRef.current = false;
      ttsInterruptedWhilePlayingRef.current = false;
      ttsNativePausedRef.current = false;
      applySleepTimer(SLEEP_TIMER_OFF);
      if (isEasyNowPlayingAvailable) {
        setEasyNowPlayingKeepAlive(false);
      }
      clearEdgePlaybackQueue();
      pauseAzurePlayer();
      void Speech.stop();
      ttsStatusRef.current = 'paused';
      setTtsStatus('paused');
      setTtsNotice(noticeMessage);
      syncLockScreenMetadata(
        azurePlayerRef.current,
        activeLyricLineRef.current,
        lastSegProgressRef.current,
        false,
        true
      );
      void releaseTtsAudioSession();
    },
    [clearTtsNavigation, applySleepTimer, pauseAzurePlayer, syncLockScreenMetadata]
  );

  // Discover usable iOS/system Chinese voices (excluding super-compact catalog IDs)
  useEffect(() => {
    let active = true;
    void loadUsableChineseSystemVoices().then((zh) => {
      if (!active) return;
      systemVoicesRef.current = zh;
      setSystemVoices(zh);
    });
    return () => {
      active = false;
    };
  }, []);

  // Warm Edge TTS DNS/TLS/clock silently when opening a novel reader
  useEffect(() => {
    if (!book || book.bookType === 'comic' || ttsEngine !== 'edge') return;
    warmEdgeTtsSession();
  }, [book, ttsEngine]);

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
      bookRef.current = loadedBook;
      setBook(loadedBook);
      chaptersRef.current = loadedChapters;
      setChapters(loadedChapters);
      setCacheProgress(loadedBook ? getBookCacheTask(loadedBook.id) : null);
      if (loadedBook) {
        const selectedChapter = shelfChapterId
          ? loadedChapters.find((chapter) => chapter.id === shelfChapterId)
          : undefined;
        const clampedChapter = Math.min(
          Math.max(0, loadedBook.currentChapterIndex),
          Math.max(0, loadedChapters.length - 1)
        );
        const initialChapter = selectedChapter?.chapterIndex ?? clampedChapter;
        chapterIndexRef.current = initialChapter;
        setChapterIndex(initialChapter);
        setPageIndex(selectedChapter ? 0 : Math.max(0, loadedBook.currentPageIndex));
        void markBookOpened(loadedBook.id, preserveShelfPosition);
      }
      setLoading(false);
    }
    void load();
    return () => {
      active = false;
      sourceSearchAbortRef.current?.abort();
      sourceSearchAbortRef.current = null;
      ttsSessionIdRef.current += 1;
      ttsNavigationRef.current = null;
      ttsNativePausedRef.current = false;
      ttsSynthesizingRef.current = false;
      destroyAzurePlayer();
      void Speech.stop();
      void releaseTtsAudioSession();
    };
  }, [id, markBookOpened, destroyAzurePlayer, shelfChapterId, preserveShelfPosition]);

  const activeSourceRecord = useMemo(
    () => (book?.sourceId ? sources.find((s) => s.id === book.sourceId) ?? null : null),
    [book, sources]
  );
  const activeSourceRecordRef = useRef<typeof activeSourceRecord>(activeSourceRecord);
  useEffect(() => {
    activeSourceRecordRef.current = activeSourceRecord;
  }, [activeSourceRecord]);

  // Subscribe to background caching progress & chapter-cached events for this book
  useEffect(() => {
    const bookId = book?.id;
    if (!bookId) return;
    setCacheProgress(getBookCacheTask(bookId));
    void getBooksChapterCacheSizeBytes([bookId]).then(setBookCacheSizeBytes);
    return subscribeBookCache(bookId, {
      onProgress: (progress) => {
        setCacheProgress(progress);
        if (progress.status === 'done' || progress.status === 'cancelled') {
          void getBooksChapterCacheSizeBytes([bookId]).then(setBookCacheSizeBytes);
        }
      },
      onChapterCached: (ev) => {
        void getBooksChapterCacheSizeBytes([bookId]).then(setBookCacheSizeBytes);
        setChapters((prev) => {
          const target = prev[ev.chapterIndex];
          if (bookRef.current?.sourceId !== ev.sourceId || !target ||
            target.url !== ev.url || target.title !== ev.title ||
            (target.isCached && target.localPath === ev.localPath)) {
            return prev;
          }
          const next = [...prev];
          next[ev.chapterIndex] = {
            ...target,
            isCached: true,
            localPath: ev.localPath,
            wordCount: ev.wordCount,
          };
          chaptersRef.current = next;
          return next;
        });
      },
    });
  }, [book?.id]);

  const loadOrFetchChapter = useCallback(
    async (targetBook: Book, ch: Chapter, retryOnce = false): Promise<string> => {
      if (targetBook.origin !== 'online') {
        return readChapterContent(targetBook.id, ch.chapterIndex, ch.localPath);
      }
      return ensureChapterCached(targetBook.id, ch, activeSourceRecordRef.current, {
        retryOnce,
        // Keep comic episodes marked cached only when panel images are actually downloaded offline
        skipPersistForComic: targetBook.bookType === 'comic',
      });
    },
    []
  );

  const handleStartCache = useCallback(
    (mode: BookCacheMode, selectedIndexes?: number[]) => {
      if (!book || book.origin !== 'online') return;
      if (!activeSourceRecord) {
        Alert.alert('无法缓存', '当前书籍对应的书源配置不存在或已被删除，请先换源。');
        return;
      }
      const list = chaptersRef.current;
      const isComic = book.bookType === 'comic';
      const unit = isComic ? '话' : '章';
      const uncachedInScope =
        mode === 'selected'
          ? (selectedIndexes ?? []).filter((idx) => {
              const c = list[idx];
              return Boolean(c && !c.isCached && c.url);
            }).length
          : mode === 'ahead10'
            ? list
                .slice(chapterIndex, Math.min(list.length, chapterIndex + 11))
                .filter((c) => !c.isCached && c.url).length
            : mode === 'ahead50'
              ? list
                  .slice(chapterIndex, Math.min(list.length, chapterIndex + 51))
                  .filter((c) => !c.isCached && c.url).length
              : list.filter((c) => !c.isCached && c.url).length;

      if (uncachedInScope === 0) {
        Alert.alert(
          '已全部缓存',
          mode === 'ahead10'
            ? '后续 10 话均已离线缓存到本地。'
            : mode === 'ahead50'
              ? '后续 50 章均已缓存到本地。'
              : `全书所有${unit}均已缓存到本地。`
        );
        return;
      }

      const startNow = () => {
        const progress = startBookCacheTask({
          bookId: book.id,
          chapters: list,
          sourceRecord: activeSourceRecord,
          startIndex: chapterIndex,
          mode,
          selectedIndexes,
          isComic,
          concurrency: isComic ? 2 : 4,
        });
        setCacheProgress(progress);
      };

      if (mode === 'all' && ((isComic && uncachedInScope >= 30) || (!isComic && uncachedInScope >= 300))) {
        Alert.alert(
          isComic ? '漫画整本离线确认' : '缓存全文确认',
          isComic
            ? `剩余 ${uncachedInScope} 话尚未离线，下载高清漫图会占用较多存储空间与流量，确定开始后台缓存吗？`
            : `剩余 ${uncachedInScope} 章尚未缓存，将按 4 线程在后台依次缓存（优先从当前章往后缓），期间可随时关闭菜单继续阅读或停止。`,
          [
            { text: '取消', style: 'cancel' },
            { text: '开始缓存', onPress: startNow },
          ]
        );
        return;
      }

      startNow();
    },
    [book, activeSourceRecord, chapterIndex]
  );

  const handleCancelCache = useCallback(() => {
    if (!book) return;
    cancelBookCacheTask(book.id);
  }, [book]);

  const handleClearBookCache = useCallback(() => {
    if (!book || book.origin !== 'online') return;
    const cachedCount = chaptersRef.current.filter((c) => c.isCached).length;
    if (cachedCount === 0) return;
    Alert.alert(
      '清空本书缓存',
      `确定清空《${book.title}》已缓存的 ${cachedCount} 章本地文本吗？（阅读进度和书架记录会保留）`,
      [
        { text: '取消', style: 'cancel' },
        {
          text: '清空',
          style: 'destructive',
          onPress: () => {
            clearBookCacheTaskState(book.id);
            void clearOnlineBookCache(book.id).then(() => {
              const cleared = chaptersRef.current.map((c) => ({
                ...c,
                localPath: null,
                wordCount: 0,
                isCached: false,
              }));
              chaptersRef.current = cleared;
              setChapters(cleared);
              setCacheProgress(null);
              setBookCacheSizeBytes(0);
            });
          },
        },
      ]
    );
  }, [book]);

  // Load active chapter + adjacent chapters, and smoothly prefetch next 5 chapters ahead on disk
  const bookId = book?.id ?? null;
  const bookOrigin = book?.origin ?? null;
  const chapterCount = chapters.length;
  useEffect(() => {
    let active = true;
    const isCurrentChapter = () =>
      active && chapterIndexRef.current === chapterIndex && bookRef.current === book;
    async function loadChapterWindow() {
      if (!book || !bookId || chapterCount === 0) return;
      const allChapters = chaptersRef.current;
      const curCh = allChapters[chapterIndex];
      const prevCh = chapterIndex > 0 ? allChapters[chapterIndex - 1] : null;
      const nextCh = chapterIndex < allChapters.length - 1 ? allChapters[chapterIndex + 1] : null;
      if (!curCh) return;

      setChapterError(null);
      const curCached = book.origin !== 'online' || curCh.localPath
        ? await readChapterContent(book.id, curCh.chapterIndex, curCh.localPath)
        : '';
      if (!isCurrentChapter()) return;

      if (curCached) {
        chapterRetryCountRef.current = 0;
        if (rawContentRef.current !== curCached) {
          rawContentRef.current = curCached;
          setRawContent(curCached);
        }
        setChapterLoading(false);
      } else if (book.origin === 'online') {
        const alreadySwapped = Boolean(rawContentRef.current);
        if (!alreadySwapped) {
          setChapterLoading(true);
        }
        try {
          let fetched: string;
          try {
            fetched = await loadOrFetchChapter(book, curCh, true);
          } catch (firstErr) {
            if (ttsNavigationRef.current?.chapterIndex === chapterIndex) {
              await new Promise((r) => setTimeout(r, 1200));
              if (!isCurrentChapter()) return;
              fetched = await loadOrFetchChapter(book, curCh, true);
            } else {
              throw firstErr;
            }
          }
          if (!isCurrentChapter()) return;
          chapterRetryCountRef.current = 0;
          if (rawContentRef.current !== fetched) {
            rawContentRef.current = fetched;
            setRawContent(fetched);
          }
        } catch (err) {
          if (!isCurrentChapter()) return;
          if (!alreadySwapped) {
            setChapterError(err instanceof Error ? err.message : '加载章节失败');
          }
        } finally {
          if (isCurrentChapter()) setChapterLoading(false);
        }
      }

      // Load previous (disk only) + immediate next chapter (for instant zero-delay page turn)
      const [prevText, nextText] = await Promise.all([
        prevCh && (book.origin !== 'online' || prevCh.localPath)
          ? readChapterContent(book.id, prevCh.chapterIndex, prevCh.localPath)
          : Promise.resolve(''),
        nextCh
          ? loadOrFetchChapter(book, nextCh, true).catch(() => '')
          : Promise.resolve(''),
      ]);
      if (!isCurrentChapter()) return;
      prevChapterRawRef.current = prevText;
      nextChapterRawRef.current = nextText;
      setPrevChapterRaw(prevText);
      setNextChapterRaw(nextText);

      // Smoothly prefetch chapters +2 .. +PREFETCH_AHEAD_CHAPTERS (5 chapters ahead total)
      if (book.origin === 'online') {
        const aheadTargets: Chapter[] = [];
        const maxAhead = Math.min(allChapters.length - 1, chapterIndex + PREFETCH_AHEAD_CHAPTERS);
        for (let i = chapterIndex + 2; i <= maxAhead; i++) {
          const ch = allChapters[i];
          if (ch && ch.url && !ch.isCached) {
            aheadTargets.push(ch);
          }
        }
        if (aheadTargets.length > 0) {
          let cursor = 0;
          const workerCount = Math.min(2, aheadTargets.length);
          const runPrefetchWorker = async () => {
            while (active) {
              const idx = cursor++;
              if (idx >= aheadTargets.length) break;
              await loadOrFetchChapter(book, aheadTargets[idx], true).catch(() => '');
            }
          };
          void Promise.all(Array.from({ length: workerCount }, () => runPrefetchWorker()));
        }
      }
    }
    void loadChapterWindow();
    return () => {
      active = false;
    };
  }, [book, bookId, bookOrigin, chapterCount, chapterIndex, loadOrFetchChapter, retryToken]);

  useEffect(() => {
    sourceCandidatesRef.current = sourceCandidates;
  }, [sourceCandidates]);

  const startSourceCandidateScan = useCallback(
    (targetBook: Book) => {
      const targetBookType = targetBook.bookType || 'novel';
      const enabled = sources.filter(
        (s) => s.enabled && (s.bookType || 'novel') === targetBookType
      );
      const currentSeed = buildCurrentSourceCandidate(targetBook);
      const initialList = currentSeed ? [currentSeed] : [];
      sourceCandidatesBookIdRef.current = targetBook.id;

      if (enabled.length === 0 || !String(targetBook.title || '').trim()) {
        setSourceCandidates(initialList);
        setSearchingSources(false);
        return;
      }

      sourceSearchAbortRef.current?.abort();
      const controller = new AbortController();
      sourceSearchAbortRef.current = controller;

      setSourceCandidates(initialList);
      setSourceScanProgress(null);
      setSearchingSources(true);
      void searchAllSources(enabled, String(targetBook.title), {
        concurrency: Platform.OS === 'android' ? 4 : 10,
        timeoutMs: 4000,
        signal: controller.signal,
        onProgress: (done, total, aggregated) => {
          if (controller.signal.aborted) return;
          setSourceScanProgress({ completed: done, total });
          try {
            const incoming = extractMatchingSourceCandidates(
              aggregated,
              targetBook.title,
              false
            );
            setSourceCandidates((prev) => {
              try {
                return mergeStableSourceCandidates(prev, incoming);
              } catch {
                return prev;
              }
            });
          } catch {
            // Never allow malformed source data to crash the reader UI
          }
        },
      })
        .then((aggregated) => {
          if (controller.signal.aborted) return;
          try {
            const finalIncoming = extractMatchingSourceCandidates(
              aggregated,
              targetBook.title,
              true
            );
            setSourceCandidates((prev) => {
              try {
                return mergeStableSourceCandidates(prev, finalIncoming);
              } catch {
                return prev;
              }
            });
          } catch {
            // Ignore malformed candidate merge errors
          }
        })
        .catch(() => {
          // Swallow aborted/failed aggregate searches cleanly instead of unhandled rejection
        })
        .finally(() => {
          if (sourceSearchAbortRef.current === controller) {
            sourceSearchAbortRef.current = null;
            setSearchingSources(false);
            setSourceScanProgress(null);
          }
        });
    },
    [sources]
  );

  const handleOpenSourceSwitcher = useCallback(() => {
    if (activePanel === 'source') {
      sourceSearchAbortRef.current?.abort();
      sourceSearchAbortRef.current = null;
      setSearchingSources(false);
      setActivePanel(null);
      return;
    }
    setActivePanel('source');
    if (!book) return;

    // Reuse already-scanned list for the same book so reopening "换源" is instant,
    // keeps exact row order, and auto-scrolls directly to the currently active source!
    if (
      sourceCandidatesBookIdRef.current === book.id &&
      sourceCandidatesRef.current.length > 1
    ) {
      const currentSeed = buildCurrentSourceCandidate(book);
      if (currentSeed) {
        setSourceCandidates((prev) => {
          if (prev.some((c) => c.sourceId === currentSeed.sourceId)) return prev;
          return [currentSeed, ...prev];
        });
      }
      return;
    }

    startSourceCandidateScan(book);
  }, [activePanel, book, startSourceCandidateScan]);

  const handleRefreshSourceCandidates = useCallback(() => {
    if (!book) return;
    startSourceCandidateScan(book);
  }, [book, startSourceCandidateScan]);

  useEffect(() => {
    if (activePanel !== 'source' && sourceSearchAbortRef.current) {
      sourceSearchAbortRef.current.abort();
      sourceSearchAbortRef.current = null;
      setSearchingSources(false);
    }
  }, [activePanel]);

  const handleSelectSourceCandidate = useCallback(
    async (candidate: SearchBookCandidate) => {
      if (!book) return;
      const targetSource = sources.find((s) => s.id === candidate.sourceId);
      if (!targetSource) return;

      sourceSearchAbortRef.current?.abort();
      sourceSearchAbortRef.current = null;
      setSearchingSources(false);
      setSwitchingSourceId(candidate.sourceId);
      stopTts();
      try {
        const tocRes = await fetchBookInfoAndToc(targetSource, candidate.bookUrl, undefined, candidate.latestChapter);
        if (tocRes.chapters.length === 0) {
          Alert.alert('换源失败', `书源「${targetSource.name}」未解析出有效目录`);
          return;
        }
        const matchedIdx = findSourceSwitchChapterIndex(
          chapters,
          chapterIndex,
          tocRes.chapters,
          book.bookType === 'novel' ? candidate.latestChapter || book.latestChapterTitle : undefined
        );
        const latestChapterTitle = tocRes.latestChapter || tocRes.chapters.at(-1)?.title || '';
        const newChapters = await switchBookSource(book.id, {
          sourceId: targetSource.id,
          sourceName: targetSource.name,
          bookUrl: candidate.bookUrl,
          latestChapterTitle,
          tocEntries: tocRes.chapters,
          matchedChapterIndex: matchedIdx,
        });

        const nextBook: Book = {
          ...book,
          origin: 'online',
          sourceId: targetSource.id,
          sourceName: targetSource.name,
          bookUrl: candidate.bookUrl,
          totalChapters: newChapters.length,
          latestChapterTitle,
          currentChapterIndex: matchedIdx,
          currentPageIndex: 0,
        };
        bookRef.current = nextBook;
        chapterIndexRef.current = matchedIdx;
        rawContentRef.current = '';
        setBook(nextBook);
        chaptersRef.current = newChapters;
        setChapters(newChapters);
        setCacheProgress(null);
        setRawContent('');
        setPrevChapterRaw('');
        setNextChapterRaw('');
        setMeasuredMap({});
        setScrollChapterAnchor('top');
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

  const effectiveComicOrientation: ComicOrientation =
    autoLandscapeForDouble && comicReadMode === 'double_rtl' ? 'landscape' : comicOrientation;

  const handleSelectComicReadMode = useCallback(
    (nextMode: ComicReadMode) => {
      setComicReadMode(nextMode);
      if (nextMode === 'double_rtl') {
        if (
          !isTabletDevice() &&
          comicOrientation !== 'landscape' &&
          windowDims.width < windowDims.height
        ) {
          setAutoLandscapeForDouble(true);
        }
      } else {
        setAutoLandscapeForDouble(false);
      }
    },
    [setComicReadMode, comicOrientation, windowDims.width, windowDims.height]
  );

  const handleSelectComicOrientation = useCallback(
    (nextOrientation: ComicOrientation) => {
      setAutoLandscapeForDouble(false);
      setComicOrientation(nextOrientation);
    },
    [setComicOrientation]
  );

  // Sync physical screen orientation: tablets stay freely rotatable for novels,
  // while comics honor the user's explicit preference or temporary double-page landscape.
  useEffect(() => {
    const leavingAutoLandscape = prevAutoLandscapeRef.current && !autoLandscapeForDouble;
    prevAutoLandscapeRef.current = autoLandscapeForDouble;
    if (isComicBook) {
      void applyScreenOrientation(effectiveComicOrientation, {
        snapPortraitBeforeUnlock: leavingAutoLandscape && effectiveComicOrientation === 'auto',
      });
    } else {
      void applyDefaultAppOrientation();
    }
  }, [isComicBook, effectiveComicOrientation, autoLandscapeForDouble]);

  useEffect(() => {
    return () => {
      void applyDefaultAppOrientation();
    };
  }, []);
  const comicImageUrls = useMemo(
    () => (isComicBook ? parseComicImages(rawContent) : []),
    [isComicBook, rawContent]
  );

  const activeSourceHeaderRaw = useMemo(() => {
    if (!activeSourceRecord) return '';
    return parseRawLegadoSource(activeSourceRecord)?.header ?? '';
  }, [activeSourceRecord]);
  const activeSourceCleanUrl = activeSourceRecord?.url ? cleanBaseUrl(activeSourceRecord.url) : '';

  const comicSourceHeaders = useMemo(() => {
    if (!isComicBook) return undefined;
    const chapterHeaders = parseComicImageHeaders(rawContent);
    const sourceLvl = activeSourceHeaderRaw
      ? parseSourceHeaders(activeSourceHeaderRaw, activeSourceCleanUrl)
      : undefined;
    if (sourceLvl && chapterHeaders) {
      return mergeHeadersCaseInsensitive(sourceLvl, chapterHeaders);
    }
    return chapterHeaders ?? sourceLvl;
  }, [isComicBook, rawContent, activeSourceHeaderRaw, activeSourceCleanUrl]);

  const comicRefererUrl = useMemo(() => {
    const cleanSourceUrl = activeSourceCleanUrl;
    const chapUrl = currentChapter?.url ?? '';
    // Never send internal `venera://` pseudo-URIs or GitHub CDN script URLs as HTTP Referer
    const isHttpChap = /^https?:\/\//i.test(chapUrl);
    const isHttpSource =
      /^https?:\/\//i.test(cleanSourceUrl) &&
      !/cdn\.jsdelivr\.net|raw\.githubusercontent\.com|github\.com/i.test(cleanSourceUrl);
    if (isHttpSource && (!isHttpChap || /\/\/api\.|\/api\//i.test(chapUrl))) {
      return cleanSourceUrl;
    }
    if (isHttpChap) return chapUrl;
    return isHttpSource ? cleanSourceUrl : '';
  }, [activeSourceCleanUrl, currentChapter]);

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

  const effectiveHorizontalPadding = useMemo(
    () => getReaderHorizontalPadding(stageSize.width, horizontalPadding),
    [stageSize.width, horizontalPadding]
  );

  const usableWidth = Math.max(160, stageSize.width - effectiveHorizontalPadding * 2);
  const linePx = Math.round(fontSize * lineHeight);
  const layoutSig = `${usableWidth}:${fontSize}:${linePx}:${readerFont}`;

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
      horizontalPadding: effectiveHorizontalPadding,
    }),
    [stageSize.width, stageSize.height, fontSize, lineHeight, effectiveHorizontalPadding]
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

  const chapterTtsSegments = useMemo(
    () =>
      isComicBook
        ? []
        : buildChapterTtsSegments(currentChapter?.title ?? '', purifiedContent),
    [isComicBook, currentChapter?.title, purifiedContent]
  );

  const chapterTtsTimeline = useMemo(
    () => buildChapterTtsTimeline(chapterTtsSegments, ttsRate),
    [chapterTtsSegments, ttsRate]
  );

  const nextChapterTtsSegments = useMemo(
    () =>
      isComicBook || !nextChapter || !nextPurified
        ? []
        : buildChapterTtsSegments(nextChapter.title, nextPurified),
    [isComicBook, nextChapter, nextPurified]
  );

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

  const currentPage = pages[safePageIndex] ?? pages[0];
  const prevPage = safePageIndex > 0 ? pages[safePageIndex - 1] : prevChapterLastPage;
  const nextPage = safePageIndex < pages.length - 1 ? pages[safePageIndex + 1] : nextChapterFirstPage;
  const ttsHighlight = useMemo(
    () => resolveHighlightForPage(activeTtsSegment, currentPage),
    [activeTtsSegment, currentPage]
  );

  // Persist reading progress only after chapter content is loaded (avoid clobbering saved page with 0)
  useEffect(() => {
    if (!book || loading || chapterLoading || chapters.length === 0) return;
    if (isComicBook && comicImageUrls.length === 0) return;
    if (!isComicBook && !rawContent) return;
    void saveProgress(book.id, chapterIndex, safePageIndex, preserveShelfPosition);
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
    preserveShelfPosition,
    saveProgress,
  ]);

  useEffect(() => {
    bookRef.current = book;
    rawContentRef.current = rawContent;
    prevChapterRawRef.current = prevChapterRaw;
    nextChapterRawRef.current = nextChapterRaw;
    pagesRef.current = pages;
    pageIndexRef.current = safePageIndex;
    pageTurnModeRef.current = pageTurnMode;
    chapterTtsSegmentsRef.current = chapterTtsSegments;
    nextChapterTtsSegmentsRef.current = nextChapterTtsSegments;
    chapterTtsTimelineRef.current = chapterTtsTimeline;
    chaptersRef.current = chapters;
    chapterIndexRef.current = chapterIndex;
    ttsRateRef.current = ttsRate;
    ttsStatusRef.current = ttsStatus;
    ttsSleepFinishSentenceRef.current = ttsSleepFinishSentence;
    ttsConfigRef.current = {
      ttsEngine,
      ttsSystemVoice,
      edgeVoice,
      azureSpeechKey,
      azureSpeechRegion,
      azureVoice,
      azureStyle,
    };
  }, [
    book,
    rawContent,
    prevChapterRaw,
    nextChapterRaw,
    pages,
    safePageIndex,
    pageTurnMode,
    chapterTtsSegments,
    nextChapterTtsSegments,
    chapterTtsTimeline,
    chapters,
    chapterIndex,
    ttsRate,
    ttsStatus,
    ttsSleepFinishSentence,
    ttsEngine,
    ttsSystemVoice,
    edgeVoice,
    azureSpeechKey,
    azureSpeechRegion,
    azureVoice,
    azureStyle,
  ]);

  // Pre-synthesize the starting 2 segments when the user opens the TTS panel (before hitting Play)
  // so tapping "开始听书" starts instantaneously in the chosen Edge voice without cold-connect fallback.
  useEffect(() => {
    if (
      activePanel !== 'tts' ||
      ttsStatus !== 'idle' ||
      isComicBook ||
      ttsEngine !== 'edge' ||
      chapterTtsSegments.length === 0
    ) {
      return;
    }
    warmEdgeTtsSession();
    const startIdx =
      pageTurnMode === 'scroll' && scrollVisibleParaRef.current > 0
        ? findFirstSegmentIndexForParagraph(chapterTtsSegments, scrollVisibleParaRef.current)
        : findFirstSegmentIndexForPage(pages, chapterTtsSegments, safePageIndex);
    const previewTexts = chapterTtsSegments
      .slice(startIdx, startIdx + 2)
      .map((s) => s.text);
    if (previewTexts.length > 0) {
      prefetchEdgeSentences(
        previewTexts.map((t) => ({
          text: t,
          voice: edgeVoice,
          rate: ttsRate,
        }))
      );
    }
  }, [
    activePanel,
    ttsStatus,
    isComicBook,
    ttsEngine,
    chapterTtsSegments,
    pageTurnMode,
    pages,
    safePageIndex,
    edgeVoice,
    ttsRate,
  ]);

  // Proactively pre-buffer opening 5 audio clips of the next chapter on disk while listening
  // so chapter-to-chapter handoff has ZERO network latency even on spotty 5G/Wi-Fi.
  useEffect(() => {
    if (
      ttsStatus !== 'playing' ||
      ttsNavigation ||
      isComicBook ||
      nextChapterTtsSegments.length === 0
    ) {
      return;
    }
    const nextChId = nextChapter?.id ?? String(chapterIndex + 1);
    const key = `${nextChId}|${ttsEngine}|${edgeVoice}|${azureVoice}|${azureStyle}|${ttsRate.toFixed(2)}`;
    if (nextChapterAudioPrefetchedKeyRef.current === key) return;
    nextChapterAudioPrefetchedKeyRef.current = key;

    const openingTexts = nextChapterTtsSegments.slice(0, 5).map((s) => s.text);
    if (ttsEngine === 'edge') {
      prefetchEdgeSentences(
        openingTexts.map((t) => ({
          text: t,
          voice: edgeVoice,
          rate: ttsRate,
        }))
      );
    } else if (
      ttsEngine === 'azure' &&
      azureSpeechKey.trim().length > 0 &&
      azureSpeechRegion.trim().length > 0
    ) {
      const resolvedStyle = resolveSupportedStyle(azureVoice, azureStyle);
      prefetchAzureSentences(
        openingTexts.map((t) => ({
          text: t,
          key: azureSpeechKey,
          region: azureSpeechRegion,
          voice: azureVoice,
          style: resolvedStyle,
          rate: ttsRate,
        }))
      );
    }
  }, [
    ttsStatus,
    ttsNavigation,
    isComicBook,
    nextChapter?.id,
    chapterIndex,
    nextChapterTtsSegments,
    ttsEngine,
    edgeVoice,
    azureSpeechKey,
    azureSpeechRegion,
    azureVoice,
    azureStyle,
    ttsRate,
  ]);

  // Keep iOS background audio pipeline continuously alive while listening (including
  // chapter transitions and Edge reconnects) so iOS never suspends the app mid-session.
  useEffect(() => {
    if (!isEasyNowPlayingAvailable) return;
    setEasyNowPlayingKeepAlive(ttsStatus === 'playing');
  }, [ttsStatus]);

  // Enable hardware volume-key page turning only during active novel reading when TTS is idle
  // and menus are closed (automatically yields volume keys back to iOS during TTS playback).
  useEffect(() => {
    if (!isEasyNowPlayingAvailable) return;
    const shouldIntercept =
      volumeKeyPageTurn && !isComicBook && ttsStatus === 'idle' && !hudOpen && !sleepTimerSheetVisible;
    setEasyVolumeKeyTurnEnabled(shouldIntercept);
    return () => {
      setEasyVolumeKeyTurnEnabled(false);
    };
  }, [volumeKeyPageTurn, isComicBook, ttsStatus, hudOpen, sleepTimerSheetVisible]);

  // Silently record foreground reading & background/foreground TTS listening duration to SQLite
  useEffect(() => {
    if (!book?.id) return;
    let lastTickAt = Date.now();
    let appActive = AppState.currentState === 'active';
    let pendingReadSec = 0;
    let pendingTtsSec = 0;

    const sampleDelta = () => {
      const now = Date.now();
      const elapsedSec = Math.max(0, Math.min(90, Math.round((now - lastTickAt) / 1000)));
      lastTickAt = now;
      if (elapsedSec <= 0) return;
      if (ttsStatusRef.current === 'playing') {
        pendingTtsSec += elapsedSec;
      } else if (appActive) {
        pendingReadSec += elapsedSec;
      }
    };

    const flush = () => {
      sampleDelta();
      const curBook = bookRef.current;
      if (!curBook || (pendingReadSec <= 0 && pendingTtsSec <= 0)) return;
      const r = pendingReadSec;
      const t = pendingTtsSec;
      pendingReadSec = 0;
      pendingTtsSec = 0;
      void recordReadingStatsDelta({
        dateKey: toLocalDateKey(),
        bookId: curBook.id,
        bookTitle: curBook.title,
        bookType: curBook.bookType,
        readSeconds: r,
        ttsSeconds: t,
      });
    };

    const timer = setInterval(flush, 15_000);
    const appSub = AppState.addEventListener('change', (nextState) => {
      sampleDelta();
      appActive = nextState === 'active';
      if (nextState !== 'active') {
        flush();
      }
    });

    return () => {
      clearInterval(timer);
      appSub.remove();
      flush();
    };
  }, [book?.id]);

  // 1-second sleep timer tick & accurate expiration check (works even while screen is locked)
  useEffect(() => {
    if (
      sleepTimer.mode !== 'time' ||
      sleepTimer.pausedRemainingMs !== null ||
      sleepTimer.waitingSentenceEnd
    ) {
      return;
    }
    const tick = () => {
      const now = Date.now();
      setSleepTimerNowMs(now);
      const current = sleepTimerRef.current;
      if (current.mode !== 'time' || current.pausedRemainingMs !== null || current.waitingSentenceEnd) {
        return;
      }
      if (now < current.endAtMs) return;
      if (
        ttsSleepFinishSentenceRef.current &&
        ttsStatusRef.current === 'playing' &&
        !ttsNavigationRef.current &&
        !ttsSynthesizingRef.current
      ) {
        applySleepTimer(markSleepTimerWaitingSentenceEnd(current));
        setTtsNotice('🌙 定时已到，正在播完当前这一句...');
        return;
      }
      pauseForSleepTimer('🌙 定时时间到，已为你自动暂停听书');
    };
    tick();
    const timer = setInterval(tick, 1_000);
    return () => clearInterval(timer);
  }, [sleepTimer, applySleepTimer, pauseForSleepTimer]);

  // Auto-retry transient chapter fetch errors during background TTS instead of stalling forever.
  useEffect(() => {
    if (!chapterError || ttsStatus !== 'playing' || isComicBook || chapterLoading) return;
    const retryDelaysMs = [2_000, 4_000, 6_000, 10_000, 15_000];
    const attempt = chapterRetryCountRef.current;
    if (attempt >= retryDelaysMs.length) return;
    chapterRetryCountRef.current = attempt + 1;
    const delay = retryDelaysMs[attempt];
    setTtsNotice(`章节网络波动，${Math.round(delay / 1000)} 秒后自动重试（${attempt + 1}/${retryDelaysMs.length}）...`);
    const timer = setTimeout(() => {
      if (ttsStatusRef.current === 'playing') {
        setRetryToken((t) => t + 1);
      }
    }, delay);
    return () => clearTimeout(timer);
  }, [chapterError, ttsStatus, isComicBook, chapterLoading]);

  // Sync in-app TTS status with native audio player when returning from Lock Screen / background.
  // Because explicit Lock Screen pauses already update ttsStatusRef via EasyNowPlaying, an unexpected
  // paused AVPlayer while ttsStatusRef is still 'playing' indicates a background stall — gently nudge it!
  useEffect(() => {
    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState !== 'active') return;
      if (
        activeTtsBackendRef.current !== 'audio' ||
        ttsSynthesizingRef.current ||
        ttsNavigationRef.current !== null ||
        ttsInterruptedWhilePlayingRef.current
      ) {
        return;
      }
      const player = azurePlayerRef.current;
      if (!player) return;
      if (ttsStatusRef.current === 'playing' && player.paused && !player.isBuffering) {
        if (!isEasyNowPlayingAvailable) {
          ttsNativePausedRef.current = true;
          ttsStatusRef.current = 'paused';
          setTtsStatus('paused');
        } else if (Date.now() - lastAudioProgressAtRef.current >= 1_500) {
          void ensureTtsAudioMode().then(() => {
            if (
              ttsStatusRef.current === 'playing' &&
              !ttsNativePausedRef.current &&
              !ttsSynthesizingRef.current &&
              azurePlayerRef.current === player &&
              player.paused
            ) {
              try {
                player.play();
              } catch {
                // Watchdog will recover if play() cannot resume
              }
            }
          });
        }
      } else if (ttsStatusRef.current === 'paused' && player.playing) {
        ttsNativePausedRef.current = false;
        ttsStatusRef.current = 'playing';
        setTtsStatus('playing');
      }
    });
    return () => {
      sub.remove();
    };
  }, []);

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
    (
      targetIndex: number,
      startAtEnd = false,
      ttsTransition: 'manual' | 'immediate' | 'seamless' = 'manual'
    ) => {
      const curIdx = chapterIndexRef.current;
      const total = chaptersRef.current.length;
      if (targetIndex < 0 || targetIndex >= total || targetIndex === curIdx) return;
      const keepListening =
        ttsStatusRef.current !== 'idle' && bookRef.current?.bookType !== 'comic';
      if (ttsTransition !== 'seamless') {
        if (keepListening) {
          ttsSegmentIndexRef.current = 0;
          ttsPageIndexRef.current = 0;
          queueTtsNavigation(targetIndex, 0, ttsTransition === 'manual' ? TTS_PAGE_TURN_DELAY_MS : 0);
        } else {
          stopTts();
        }
      }
      // Read live refs instead of state closures so long-running TTS callbacks ALWAYS
      // pick up preloaded adjacent chapter text with zero reload flash or stall!
      const curRaw = rawContentRef.current;
      const nextRaw = nextChapterRawRef.current;
      const prevRaw = prevChapterRawRef.current;

      if (targetIndex === curIdx + 1 && nextRaw) {
        prevChapterRawRef.current = curRaw;
        rawContentRef.current = nextRaw;
        nextChapterRawRef.current = '';
        setPrevChapterRaw(curRaw);
        setRawContent(nextRaw);
        setNextChapterRaw('');
      } else if (targetIndex === curIdx - 1 && prevRaw) {
        nextChapterRawRef.current = curRaw;
        rawContentRef.current = prevRaw;
        prevChapterRawRef.current = '';
        setNextChapterRaw(curRaw);
        setRawContent(prevRaw);
        setPrevChapterRaw('');
      } else {
        rawContentRef.current = '';
        prevChapterRawRef.current = '';
        nextChapterRawRef.current = '';
        setRawContent('');
        setPrevChapterRaw('');
        setNextChapterRaw('');
      }
      chapterIndexRef.current = targetIndex;
      const shouldStartAtEnd = startAtEnd && !keepListening;
      const targetPage = shouldStartAtEnd ? Number.MAX_SAFE_INTEGER : 0;
      pageIndexRef.current = targetPage;
      nextChapterRetryingForRef.current = null;
      nextChapterRetrySegRef.current = -1;
      chapterRetryCountRef.current = 0;
      setScrollChapterAnchor(shouldStartAtEnd ? 'bottom' : 'top');
      setChapterIndex(targetIndex);
      setPageIndex(targetPage);
    },
    [queueTtsNavigation, stopTts]
  );

  const ensureNextChapterPreloaded = useCallback(() => {
    const curBook = bookRef.current;
    if (!curBook || curBook.origin !== 'online') return;
    if (nextChapterRawRef.current) return;
    const nextIdx = chapterIndexRef.current + 1;
    const nextCh = chaptersRef.current[nextIdx];
    if (!nextCh || nextChapterRetryingForRef.current === nextIdx) return;
    nextChapterRetryingForRef.current = nextIdx;
    void loadOrFetchChapter(curBook, nextCh, true)
      .then((fetched) => {
        if (chapterIndexRef.current + 1 !== nextIdx) return;
        if (fetched) {
          nextChapterRawRef.current = fetched;
          setNextChapterRaw(fetched);
        } else {
          nextChapterRetryingForRef.current = null;
        }
      })
      .catch(() => {
        if (nextChapterRetryingForRef.current === nextIdx) {
          nextChapterRetryingForRef.current = null;
        }
      });
  }, [loadOrFetchChapter]);

  const speakSegmentAt = useCallback(
    async function speakSegment(
      segmentIndex: number,
      rate: number,
      interruptCurrent = true,
      startPageIndex?: number
    ) {
      if (ttsNavigationRef.current) return;
      const segments = chapterTtsSegmentsRef.current;
      if (segments.length === 0) {
        stopTts();
        return;
      }

      const handoffToNextChapter = () => {
        if (sleepTimerRef.current.mode === 'chapters') {
          const { nextState, shouldStopNow } = consumeChapterForSleepTimer(sleepTimerRef.current);
          if (shouldStopNow) {
            pauseForSleepTimer('🌙 本章已播完，已为你自动暂停听书');
            return;
          }
          applySleepTimer(nextState);
        }
        if (chapterIndexRef.current >= chaptersRef.current.length - 1) {
          stopTts();
          return;
        }
        const nextCh = chapterIndexRef.current + 1;
        const preloadedNextSegs = nextChapterTtsSegmentsRef.current;
        if (nextChapterRawRef.current && preloadedNextSegs.length > 0) {
          // Seamless zero-wait handoff: swap preloaded text + segments synchronously and
          // immediately launch segment 0 (already pre-buffered on disk!) without pausing audio!
          chapterTtsSegmentsRef.current = preloadedNextSegs;
          chapterTtsTimelineRef.current = buildChapterTtsTimeline(
            preloadedNextSegs,
            ttsRateRef.current
          );
          nextChapterTtsSegmentsRef.current = [];
          goToChapter(nextCh, false, 'seamless');
          void speakSegment(0, ttsRateRef.current, false);
          return;
        }
        goToChapter(nextCh, false, 'immediate');
      };

      if (segmentIndex >= segments.length) {
        handoffToNextChapter();
        return;
      }

      const safeSegIdx = Math.max(0, Math.min(segmentIndex, segments.length - 1));
      const seg = segments[safeSegIdx];

      // Proactively retry fetching next chapter text early (from segment 3 onward, retrying every 6 segments)
      // so the next chapter's text & opening 5 audio clips are cached on disk well before chapter end.
      if (
        !nextChapterRawRef.current &&
        (safeSegIdx >= 2 || segments.length - safeSegIdx <= 6) &&
        (nextChapterRetrySegRef.current < 0 ||
          safeSegIdx - nextChapterRetrySegRef.current >= 6 ||
          segments.length - safeSegIdx <= 4)
      ) {
        nextChapterRetrySegRef.current = safeSegIdx;
        ensureNextChapterPreloaded();
      }

      const sessionId = ++ttsSessionIdRef.current;
      ttsNativePausedRef.current = false;
      ttsInterruptedWhilePlayingRef.current = false;
      ttsSegmentIndexRef.current = safeSegIdx;
      ttsStatusRef.current = 'playing';
      if (isEasyNowPlayingAvailable) {
        setEasyNowPlayingKeepAlive(true);
      }
      setTtsStatus('playing');
      setActiveTtsSegment(seg);

      // Sync visible page to the spoken segment (monotonically turns pages in paged modes)
      const targetPage = startPageIndex ?? findPageIndexForSegment(pagesRef.current, seg);
      ttsPageIndexRef.current = targetPage;
      if (targetPage !== pageIndexRef.current) {
        pageIndexRef.current = targetPage;
        setPageIndex(targetPage);
      }

      const advanceAfterSegment = () => {
        if (ttsSessionIdRef.current !== sessionId) return;
        const curTimer = sleepTimerRef.current;
        if (
          curTimer.mode === 'time' &&
          (curTimer.waitingSentenceEnd ||
            (curTimer.pausedRemainingMs === null && Date.now() >= curTimer.endAtMs))
        ) {
          pauseForSleepTimer('🌙 当前句已播完，定时已为你自动暂停听书');
          return;
        }
        const nextSegIdx = safeSegIdx + 1;
        if (nextSegIdx < chapterTtsSegmentsRef.current.length) {
          void speakSegment(nextSegIdx, ttsRateRef.current, false);
          return;
        }
        handoffToNextChapter();
      };

      const cfg = ttsConfigRef.current;
      const useEdge = cfg.ttsEngine === 'edge';
      const useAzure =
        cfg.ttsEngine === 'azure' &&
        cfg.azureSpeechKey.trim().length > 0 &&
        cfg.azureSpeechRegion.trim().length > 0;

      if (interruptCurrent) {
        await interruptTtsPlayback();
        if (ttsSessionIdRef.current !== sessionId) return;
      }

      const collectUpcomingTexts = (count: number): string[] => {
        const upcomingTexts: string[] = [];
        for (let i = safeSegIdx + 1; i < segments.length && upcomingTexts.length < count; i++) {
          upcomingTexts.push(segments[i].text);
        }
        const nextChapSegs = nextChapterTtsSegmentsRef.current;
        for (let i = 0; i < nextChapSegs.length && upcomingTexts.length < count; i++) {
          upcomingTexts.push(nextChapSegs[i].text);
        }
        return upcomingTexts;
      };

      if (useEdge) {
        // Request current semantic segment at high priority FIRST, then prefetch next 6
        // (~35-50s of audio buffer, spanning pages & next chapter) at low priority
        // so background transitions & 5G jitter never interrupt playback!
        ttsSynthesizingRef.current = true;
        const currentPromise = synthesizeEdgeSentenceToFile(
          {
            text: seg.text,
            voice: cfg.edgeVoice,
            rate,
          },
          'high'
        );

        const upcomingTexts = collectUpcomingTexts(8);
        upcomingTexts.forEach((text) => {
          if (!text.trim()) return;
          void synthesizeEdgeSentenceToFile(
            {
              text,
              voice: cfg.edgeVoice,
              rate,
            },
            'low'
          ).catch(() => {
            // Ignore background prefetch errors
          });
        });

        try {
          const [uri] = await Promise.all([currentPromise, ensureTtsAudioMode()]);
          if (ttsSessionIdRef.current !== sessionId) return;
          ttsSynthesizingRef.current = false;
          activeTtsBackendRef.current = 'audio';
          setTtsNotice(null);
          let player = getOrCreateAzurePlayer();
          const lyricLines = splitLockScreenLyricLines(seg.text);
          activeLyricLinesRef.current = lyricLines;
          lastSegProgressRef.current = 0;
          syncLockScreenMetadata(player, lyricLines[0] ?? seg.text, 0, true, true);
          azureFinishHandlerRef.current = advanceAfterSegment;
          azureErrorHandlerRef.current = () => {
            if (ttsSessionIdRef.current === sessionId) {
              advanceAfterSegment();
            }
          };
          awaitingAudioPlayStartRef.current = true;
          lastAutoKickAtRef.current = Date.now();
          try {
            player.replace({ uri });
            player.play();
          } catch {
            // Recreate native AVPlayer cleanly once if the existing instance entered a bad state
            destroyAzurePlayer();
            player = getOrCreateAzurePlayer();
            syncLockScreenMetadata(player, lyricLines[0] ?? seg.text, 0, true, true);
            azureFinishHandlerRef.current = advanceAfterSegment;
            azureErrorHandlerRef.current = () => {
              if (ttsSessionIdRef.current === sessionId) {
                advanceAfterSegment();
              }
            };
            awaitingAudioPlayStartRef.current = true;
            lastAutoKickAtRef.current = Date.now();
            player.replace({ uri });
            player.play();
          }
          armPlaybackWatchdog(sessionId, player, advanceAfterSegment);
          return;
        } catch (err) {
          if (ttsSessionIdRef.current === sessionId) {
            ttsSynthesizingRef.current = false;
          } else {
            return;
          }
          const msg = err instanceof Error ? err.message : 'Edge 语音暂不可用';
          setTtsNotice(`${msg}，已自动切回系统离线语音`);
        }
      } else if (useAzure) {
        ttsSynthesizingRef.current = true;
        const resolvedStyle = resolveSupportedStyle(cfg.azureVoice, cfg.azureStyle);
        const voiceOptions = {
          key: cfg.azureSpeechKey,
          region: cfg.azureSpeechRegion,
          voice: cfg.azureVoice,
          style: resolvedStyle,
          rate,
        };

        try {
          const [uri] = await Promise.all([
            synthesizeAzureSentenceToFile({ text: seg.text, ...voiceOptions }),
            ensureTtsAudioMode(),
          ]);
          if (ttsSessionIdRef.current !== sessionId) return;
          ttsSynthesizingRef.current = false;
          activeTtsBackendRef.current = 'audio';
          setTtsNotice(null);
          let player = getOrCreateAzurePlayer();
          const lyricLines = splitLockScreenLyricLines(seg.text);
          activeLyricLinesRef.current = lyricLines;
          lastSegProgressRef.current = 0;
          syncLockScreenMetadata(player, lyricLines[0] ?? seg.text, 0, true, true);
          azureFinishHandlerRef.current = advanceAfterSegment;
          azureErrorHandlerRef.current = () => {
            if (ttsSessionIdRef.current === sessionId) {
              advanceAfterSegment();
            }
          };
          awaitingAudioPlayStartRef.current = true;
          lastAutoKickAtRef.current = Date.now();
          try {
            player.replace({ uri });
            player.play();
          } catch {
            destroyAzurePlayer();
            player = getOrCreateAzurePlayer();
            syncLockScreenMetadata(player, lyricLines[0] ?? seg.text, 0, true, true);
            azureFinishHandlerRef.current = advanceAfterSegment;
            azureErrorHandlerRef.current = () => {
              if (ttsSessionIdRef.current === sessionId) {
                advanceAfterSegment();
              }
            };
            awaitingAudioPlayStartRef.current = true;
            lastAutoKickAtRef.current = Date.now();
            player.replace({ uri });
            player.play();
          }
          armPlaybackWatchdog(sessionId, player, advanceAfterSegment);
          collectUpcomingTexts(5).forEach((text) => {
            if (!text.trim()) return;
            void synthesizeAzureSentenceToFile({ text, ...voiceOptions }).catch(() => {
              // Ignore background prefetch errors
            });
          });
          return;
        } catch (err) {
          if (ttsSessionIdRef.current === sessionId) {
            ttsSynthesizingRef.current = false;
          } else {
            return;
          }
          const msg = err instanceof Error ? err.message : 'Azure 语音暂不可用';
          setTtsNotice(`${msg}，已自动切回系统离线语音`);
        }
      } else {
        setTtsNotice(null);
        destroyAzurePlayer();
      }

      // Ensure background .playback AVAudioSession is active for iOS system AVSpeechSynthesizer too
      await ensureTtsAudioMode();
      if (ttsSessionIdRef.current !== sessionId) return;

      activeTtsBackendRef.current = 'system';
      const systemLyricLines = splitLockScreenLyricLines(seg.text);
      activeLyricLinesRef.current = systemLyricLines;
      lastSegProgressRef.current = 0;
      syncLockScreenMetadata(null, systemLyricLines[0] ?? seg.text, 0, true, true);
      const chosenVoice = (() => {
        if (isUsableSystemVoiceId(cfg.ttsSystemVoice)) {
          return cfg.ttsSystemVoice;
        }
        // When falling back to system offline voice, prefer a Chinese system voice matching the
        // user's selected Edge/Azure voice gender (e.g. Tingting female for 晓晓/晓伊) instead of
        // letting iOS pick an unexpected default male voice.
        const desiredGender =
          cfg.ttsEngine === 'edge'
            ? getAzureVoicePreset(cfg.edgeVoice).gender
            : cfg.ttsEngine === 'azure'
              ? getAzureVoicePreset(cfg.azureVoice).gender
              : null;
        if (desiredGender && systemVoicesRef.current.length > 0) {
          const femaleRe = /tingting|meijia|sinji|lili|shanshan|yu-shu|female|女/i;
          const maleRe = /kangkang|yunjian|yunxi|male|男/i;
          const matched = systemVoicesRef.current.find((v) => {
            if (!v.identifier) return false;
            const hay = `${v.identifier} ${v.name}`;
            return desiredGender === 'female' ? femaleRe.test(hay) : maleRe.test(hay);
          });
          if (matched?.identifier) return matched.identifier;
        }
        return undefined;
      })();

      const isFallbackSystem = useEdge || useAzure;
      Speech.speak(seg.text, {
        language: 'zh-CN',
        ...(chosenVoice ? { voice: chosenVoice } : {}),
        rate,
        useApplicationAudioSession: true,
        onDone: advanceAfterSegment,
        onStopped: () => {
          if (ttsSessionIdRef.current !== sessionId) return;
          // In iOS background, AVSpeechSynthesizer occasionally fires spurious onStopped when
          // temporarily falling back from Edge/Azure. Advance to the next segment (retrying Edge)
          // instead of permanently killing the multi-chapter listening session!
          if (isFallbackSystem && ttsStatusRef.current === 'playing' && !ttsNativePausedRef.current) {
            setTimeout(() => {
              if (
                ttsSessionIdRef.current === sessionId &&
                ttsStatusRef.current === 'playing' &&
                !ttsNativePausedRef.current
              ) {
                advanceAfterSegment();
              }
            }, 500);
            return;
          }
          ttsNativePausedRef.current = false;
          activeTtsBackendRef.current = 'none';
          ttsStatusRef.current = 'idle';
          setTtsStatus('idle');
          setActiveTtsSegment(null);
        },
        onError: () => {
          if (ttsSessionIdRef.current !== sessionId) return;
          // Never permanently kill a multi-chapter listening session on a single transient speech error
          setTimeout(() => {
            if (ttsSessionIdRef.current === sessionId && ttsStatusRef.current === 'playing') {
              advanceAfterSegment();
            }
          }, 400);
        },
      });
    },
    [
      goToChapter,
      ensureNextChapterPreloaded,
      stopTts,
      pauseForSleepTimer,
      applySleepTimer,
      interruptTtsPlayback,
      destroyAzurePlayer,
      getOrCreateAzurePlayer,
      syncLockScreenMetadata,
      armPlaybackWatchdog,
    ]
  );

  const speakFromPage = useCallback(
    (targetPageIndex: number, rate: number, interruptCurrent = true) => {
      const currentPages = pagesRef.current;
      const startPageIndex = Math.max(0, Math.min(targetPageIndex, currentPages.length - 1));
      const segIdx = findFirstSegmentIndexForPage(
        currentPages,
        chapterTtsSegmentsRef.current,
        startPageIndex
      );
      void speakSegmentAt(segIdx, rate, interruptCurrent, startPageIndex);
    },
    [speakSegmentAt]
  );

  // Coalesce manual page and chapter turns into one playback start.
  useEffect(() => {
    if (
      ttsNavigation?.chapterIndex !== chapterIndex ||
      ttsStatus !== 'playing' ||
      chapterLoading ||
      chapterError ||
      isComicBook ||
      !rawContent ||
      chapterTtsSegments.length === 0
    ) {
      return;
    }
    let active = true;
    const resume = async () => {
      await ttsNavigation.playbackStopped;
      if (
        !active ||
        ttsNavigationRef.current !== ttsNavigation ||
        ttsStatusRef.current !== 'playing'
      ) {
        return;
      }
      clearTtsNavigation();
      speakFromPage(ttsNavigation.pageIndex, ttsRateRef.current, false);
    };
    const delayMs = ttsNavigation.resumeAt - Date.now();
    const timer = delayMs > 0 ? setTimeout(() => void resume(), delayMs) : null;
    if (timer === null) void resume();
    return () => {
      active = false;
      if (timer !== null) clearTimeout(timer);
    }
  }, [
    chapterIndex,
    chapterLoading,
    chapterError,
    isComicBook,
    rawContent,
    chapterTtsSegments,
    ttsNavigation,
    ttsStatus,
    clearTtsNavigation,
    speakFromPage,
  ]);

  const closeReaderHud = useCallback(() => {
    setHudOpen(false);
    setActivePanel(null);
  }, []);

  const toggleReaderHud = useCallback(() => {
    setHudOpen((open) => {
      if (open) setActivePanel(null);
      return !open;
    });
  }, []);

  const handleComicPrevChapter = useCallback(() => {
    goToChapter(chapterIndexRef.current - 1, true);
  }, [goToChapter]);

  const handleComicNextChapter = useCallback(() => {
    goToChapter(chapterIndexRef.current + 1, false);
  }, [goToChapter]);

  const handleSpeakParagraph = useCallback(
    (paraIndex: number) => {
      if (ttsStatusRef.current === 'idle' || chapterIndexRef.current !== chapterIndex) return;
      const segmentIndex = chapterTtsSegmentsRef.current.findIndex(
        (segment) => !segment.isTitle && segment.paraIndex === paraIndex
      );
      if (segmentIndex < 0) return;
      closeReaderHud();
      clearTtsNavigation();
      void speakSegmentAt(segmentIndex, ttsRateRef.current, true);
    },
    [chapterIndex, clearTtsNavigation, closeReaderHud, speakSegmentAt]
  );

  const goToPage = useCallback(
    (targetPage: number) => {
      closeReaderHud();
      pageIndexRef.current = targetPage;
      setPageIndex(targetPage);
      if (ttsStatusRef.current === 'playing' || ttsNavigationRef.current) {
        queueTtsNavigation(chapterIndexRef.current, targetPage);
      }
    },
    [closeReaderHud, queueTtsNavigation]
  );

  const handleNextPage = useCallback(
    (steps = 1) => {
      if (chapterIndexRef.current !== chapterIndex) return;
      const currentPageIndex = Math.min(pageIndexRef.current, pages.length - 1);
      const targetPage = currentPageIndex + steps;
      if (targetPage <= pages.length - 1) {
        goToPage(targetPage);
        return;
      }
      if (chapterIndex < chapters.length - 1) {
        closeReaderHud();
        goToChapter(chapterIndex + 1);
        return;
      }
      if (currentPageIndex < pages.length - 1) {
        goToPage(pages.length - 1);
        return;
      }
      Alert.alert('已到末尾', '已经是最后一页了。');
    },
    [pages.length, chapterIndex, chapters.length, goToChapter, goToPage, closeReaderHud]
  );

  const handlePrevPage = useCallback(
    (steps = 1) => {
      if (chapterIndexRef.current !== chapterIndex) return;
      const currentPageIndex = Math.min(pageIndexRef.current, pages.length - 1);
      const targetPage = currentPageIndex - steps;
      if (targetPage >= 0) {
        goToPage(targetPage);
        return;
      }
      if (chapterIndex > 0) {
        closeReaderHud();
        goToChapter(chapterIndex - 1, true);
        return;
      }
      if (currentPageIndex > 0) {
        goToPage(0);
        return;
      }
      Alert.alert('已到开头', '已经是第一页了。');
    },
    [pages.length, chapterIndex, goToChapter, goToPage, closeReaderHud]
  );

  // Desktop keyboard navigation (ArrowLeft / ArrowRight / Space / PageUp / PageDown / Escape)
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || target?.isContentEditable) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        toggleReaderHud();
        return;
      }
      if (isComicBook) {
        if (e.key === 'ArrowRight' || e.key === 'PageDown') {
          e.preventDefault();
          handleComicNextChapter();
        } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
          e.preventDefault();
          handleComicPrevChapter();
        }
        return;
      }
      if (e.key === 'ArrowRight' || e.key === ' ' || e.key === 'PageDown') {
        e.preventDefault();
        if (pageTurnModeRef.current === 'scroll') {
          goToChapter(chapterIndexRef.current + 1, false);
        } else {
          handleNextPage(1);
        }
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        e.preventDefault();
        if (pageTurnModeRef.current === 'scroll') {
          goToChapter(chapterIndexRef.current - 1, true);
        } else {
          handlePrevPage(1);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    isComicBook,
    toggleReaderHud,
    handleComicNextChapter,
    handleComicPrevChapter,
    goToChapter,
    handleNextPage,
    handlePrevPage,
  ]);

  const handlePauseTts = useCallback(async () => {
    if (ttsStatusRef.current !== 'playing') return;
    ttsInterruptedWhilePlayingRef.current = false;
    if (sleepTimerRef.current.mode === 'time') {
      applySleepTimer(pauseSleepTimer(sleepTimerRef.current, Date.now()));
    }
    if (isEasyNowPlayingAvailable) {
      setEasyNowPlayingKeepAlive(false);
    }
    if (ttsNavigationRef.current || ttsSynthesizingRef.current) {
      if (ttsSynthesizingRef.current) {
        ttsSessionIdRef.current += 1;
        ttsSynthesizingRef.current = false;
        activeTtsBackendRef.current = 'none';
        clearEdgePlaybackQueue();
      }
      ttsStatusRef.current = 'paused';
      setTtsStatus('paused');
      return;
    }
    if (activeTtsBackendRef.current === 'audio') {
      try {
        azurePlayerRef.current?.pause();
      } catch {
        // Ignore pause error
      }
      clearTtsWatchdog();
      awaitingAudioPlayStartRef.current = false;
      ttsNativePausedRef.current = true;
      ttsStatusRef.current = 'paused';
      setTtsStatus('paused');
      syncLockScreenMetadata(
        azurePlayerRef.current,
        activeLyricLineRef.current,
        lastSegProgressRef.current,
        false,
        true
      );
      return;
    }
    const sessionId = ttsSessionIdRef.current;
    if (Platform.OS === 'ios' || Platform.OS === 'web') {
      try {
        await Speech.pause();
        if (ttsSessionIdRef.current !== sessionId) return;
        ttsNativePausedRef.current = true;
        ttsStatusRef.current = 'paused';
        setTtsStatus('paused');
        syncLockScreenMetadata(null, activeLyricLineRef.current, lastSegProgressRef.current, false, true);
        return;
      } catch {
        // Fallback to stop + resume-from-sentence below
      }
    }
    if (ttsSessionIdRef.current !== sessionId) return;
    ttsSessionIdRef.current += 1;
    ttsNativePausedRef.current = false;
    ttsStatusRef.current = 'paused';
    setTtsStatus('paused');
    syncLockScreenMetadata(null, activeLyricLineRef.current, lastSegProgressRef.current, false, true);
    void Speech.stop();
  }, [syncLockScreenMetadata, clearTtsWatchdog, applySleepTimer]);

  const handleResumeTts = useCallback(async () => {
    if (ttsStatusRef.current !== 'paused') return;
    if (sleepTimerRef.current.mode === 'time') {
      applySleepTimer(resumeSleepTimer(sleepTimerRef.current, Date.now()));
    }
    if (ttsNavigationRef.current) {
      ttsStatusRef.current = 'playing';
      setTtsStatus('playing');
      return;
    }
    const sessionId = ttsSessionIdRef.current;
    // If user flipped to another page while paused in paged mode, start from that page
    if (pageTurnModeRef.current !== 'scroll' && safePageIndex !== ttsPageIndexRef.current) {
      speakFromPage(safePageIndex, ttsRateRef.current, true);
      return;
    }
    if (activeTtsBackendRef.current === 'audio' && ttsNativePausedRef.current && azurePlayerRef.current) {
      try {
        await ensureTtsAudioMode();
        if (ttsSessionIdRef.current !== sessionId || ttsStatusRef.current !== 'paused') return;
        ttsNativePausedRef.current = false;
        ttsInterruptedWhilePlayingRef.current = false;
        ttsStatusRef.current = 'playing';
        if (isEasyNowPlayingAvailable) {
          setEasyNowPlayingKeepAlive(true);
        }
        setTtsStatus('playing');
        azurePlayerRef.current.play();
        armPlaybackWatchdog(sessionId, azurePlayerRef.current, () => {
          if (ttsSessionIdRef.current === sessionId && ttsStatusRef.current === 'playing') {
            void speakSegmentAt(ttsSegmentIndexRef.current + 1, ttsRateRef.current, false);
          }
        });
        syncLockScreenMetadata(
          azurePlayerRef.current,
          activeLyricLineRef.current,
          lastSegProgressRef.current,
          true,
          true
        );
        return;
      } catch {
        // Fall through to re-speak current segment
      }
    }
    if (
      activeTtsBackendRef.current === 'system' &&
      ttsNativePausedRef.current &&
      (Platform.OS === 'ios' || Platform.OS === 'web')
    ) {
      try {
        ttsNativePausedRef.current = false;
        ttsStatusRef.current = 'playing';
        setTtsStatus('playing');
        await Speech.resume();
        if (ttsSessionIdRef.current !== sessionId) return;
        syncLockScreenMetadata(null, activeLyricLineRef.current, lastSegProgressRef.current, true, true);
        return;
      } catch {
        // Fall through to segment restart
      }
    }
    if (ttsSessionIdRef.current !== sessionId) return;
    void speakSegmentAt(ttsSegmentIndexRef.current, ttsRateRef.current, true);
  }, [
    safePageIndex,
    speakFromPage,
    speakSegmentAt,
    syncLockScreenMetadata,
    armPlaybackWatchdog,
    applySleepTimer,
  ]);

  const handleToggleTtsPlayPause = useCallback(() => {
    if (ttsStatusRef.current === 'playing') {
      void handlePauseTts();
      return;
    }
    if (ttsStatusRef.current === 'paused') {
      void handleResumeTts();
      return;
    }
    if (pageTurnModeRef.current === 'scroll' && scrollVisibleParaRef.current > 0) {
      const startSegIdx = findFirstSegmentIndexForParagraph(
        chapterTtsSegmentsRef.current,
        scrollVisibleParaRef.current
      );
      void speakSegmentAt(startSegIdx, ttsRateRef.current, true);
      return;
    }
    speakFromPage(safePageIndex, ttsRateRef.current, true);
  }, [handlePauseTts, handleResumeTts, safePageIndex, speakFromPage, speakSegmentAt]);

  const handleChangeTtsRate = useCallback(
    (rawNextRate: number) => {
      const next = Math.min(
        2.5,
        Math.max(0.6, Number((Math.round(rawNextRate / 0.05) * 0.05).toFixed(2)))
      );
      setTtsRate(next);
      ttsRateRef.current = next;
      if (ttsStatusRef.current === 'playing') {
        void speakSegmentAt(ttsSegmentIndexRef.current, next, true);
      } else if (ttsStatusRef.current === 'paused' && ttsNativePausedRef.current) {
        ttsSessionIdRef.current += 1;
        ttsNativePausedRef.current = false;
        pauseAzurePlayer();
        void Speech.stop();
      }
    },
    [setTtsRate, speakSegmentAt, pauseAzurePlayer]
  );

  const handleSelectTtsEngine = useCallback(
    (engine: TtsEngineId) => {
      setTtsEngine(engine);
      ttsConfigRef.current = { ...ttsConfigRef.current, ttsEngine: engine };
      setTtsNotice(null);
      if (ttsStatusRef.current === 'playing') {
        void speakSegmentAt(ttsSegmentIndexRef.current, ttsRateRef.current, true);
      } else if (ttsStatusRef.current === 'paused' && ttsNativePausedRef.current) {
        ttsSessionIdRef.current += 1;
        ttsNativePausedRef.current = false;
        pauseAzurePlayer();
        void Speech.stop();
      }
    },
    [setTtsEngine, speakSegmentAt, pauseAzurePlayer]
  );

  const handleSelectSystemVoice = useCallback(
    (voiceId: string) => {
      setTtsSystemVoice(voiceId);
      ttsConfigRef.current = { ...ttsConfigRef.current, ttsSystemVoice: voiceId };
      if (ttsStatusRef.current === 'playing' && ttsConfigRef.current.ttsEngine === 'system') {
        void speakSegmentAt(ttsSegmentIndexRef.current, ttsRateRef.current, true);
      }
    },
    [setTtsSystemVoice, speakSegmentAt]
  );

  const handleSelectEdgeVoice = useCallback(
    (voiceId: string) => {
      setEdgeVoice(voiceId);
      ttsConfigRef.current = { ...ttsConfigRef.current, edgeVoice: voiceId };
      if (ttsStatusRef.current === 'playing' && ttsConfigRef.current.ttsEngine === 'edge') {
        void speakSegmentAt(ttsSegmentIndexRef.current, ttsRateRef.current, true);
      }
    },
    [setEdgeVoice, speakSegmentAt]
  );

  const handleSelectAzureVoice = useCallback(
    (voiceId: string) => {
      const nextStyle = resolveSupportedStyle(voiceId, ttsConfigRef.current.azureStyle);
      setAzureConfig({ azureVoice: voiceId, azureStyle: nextStyle });
      ttsConfigRef.current = {
        ...ttsConfigRef.current,
        azureVoice: voiceId,
        azureStyle: nextStyle,
      };
      if (ttsStatusRef.current === 'playing' && ttsConfigRef.current.ttsEngine === 'azure') {
        void speakSegmentAt(ttsSegmentIndexRef.current, ttsRateRef.current, true);
      }
    },
    [setAzureConfig, speakSegmentAt]
  );

  const handleVisibleParagraphChange = useCallback((paraIndex: number) => {
    scrollVisibleParaRef.current = paraIndex;
  }, []);

  // Wire iOS Lock Screen & Dynamic Island whole-chapter remote controls (scrub, prev/next, play/pause)
  useEffect(() => {
    if (!isEasyNowPlayingAvailable) return;
    const sub = addEasyNowPlayingListener((ev) => {
      if (ev.type === 'play') {
        if (ttsStatusRef.current === 'paused') {
          void handleResumeTts();
        } else if (ttsStatusRef.current === 'idle') {
          handleToggleTtsPlayPause();
        }
        return;
      }
      if (ev.type === 'pause') {
        if (ttsStatusRef.current === 'playing') {
          void handlePauseTts();
        }
        return;
      }
      if (ev.type === 'togglePlayPause') {
        handleToggleTtsPlayPause();
        return;
      }
      if (ev.type === 'nextTrack') {
        void speakSegmentAt(ttsSegmentIndexRef.current + 1, ttsRateRef.current, true);
        return;
      }
      if (ev.type === 'previousTrack') {
        const prevIdx = ttsSegmentIndexRef.current - 1;
        if (prevIdx >= 0) {
          void speakSegmentAt(prevIdx, ttsRateRef.current, true);
        } else if (chapterIndexRef.current > 0) {
          if (ttsStatusRef.current === 'paused') {
            ttsStatusRef.current = 'playing';
            setTtsStatus('playing');
          }
          goToChapter(chapterIndexRef.current - 1, false, 'immediate');
        }
        return;
      }
      if (ev.type === 'seek') {
        const targetSegIdx = findSegmentIndexAtChapterTime(
          chapterTtsTimelineRef.current,
          ev.positionSeconds
        );
        void speakSegmentAt(targetSegIdx, ttsRateRef.current, true);
        return;
      }
      if (ev.type === 'interruptionBegan') {
        if (ttsStatusRef.current === 'playing') {
          ttsInterruptedWhilePlayingRef.current = true;
          ttsInterruptedAtRef.current = Date.now();
          clearTtsWatchdog();
          try {
            azurePlayerRef.current?.pause();
          } catch {
            // Ignore pause during system interruption
          }
        }
        return;
      }
      if (ev.type === 'interruptionEnded') {
        const wasPlaying = ttsInterruptedWhilePlayingRef.current;
        const interruptedDurationMs = Date.now() - ttsInterruptedAtRef.current;
        ttsInterruptedWhilePlayingRef.current = false;
        if (!wasPlaying || ttsStatusRef.current !== 'playing') return;
        // If iOS explicitly declined auto-resume after a long interruption (e.g. user played
        // another media app for >15s), honor that and transition cleanly to paused instead of hijacking.
        if (!ev.shouldResume && interruptedDurationMs > 15_000) {
          ttsNativePausedRef.current = true;
          ttsStatusRef.current = 'paused';
          setEasyNowPlayingKeepAlive(false);
          setTtsStatus('paused');
          syncLockScreenMetadata(
            azurePlayerRef.current,
            activeLyricLineRef.current,
            lastSegProgressRef.current,
            false,
            true
          );
          return;
        }
        // Re-activate audio session and resume seamlessly even if the interruption landed
        // between sentences or lacked iOS's `.shouldResume` flag (e.g. brief notification/Siri).
        void ensureTtsAudioMode().then(() => {
          if (ttsStatusRef.current !== 'playing' || ttsNativePausedRef.current) return;
          if (ttsSynthesizingRef.current || ttsNavigationRef.current) return;
          const player = azurePlayerRef.current;
          if (activeTtsBackendRef.current === 'audio' && player) {
            try {
              const curSession = ttsSessionIdRef.current;
              player.play();
              armPlaybackWatchdog(curSession, player, () => {
                if (ttsSessionIdRef.current === curSession && ttsStatusRef.current === 'playing') {
                  void speakSegmentAt(ttsSegmentIndexRef.current + 1, ttsRateRef.current, false);
                }
              });
              return;
            } catch {
              // Fall through to cleanly re-speak current segment
            }
          }
          void speakSegmentAt(ttsSegmentIndexRef.current, ttsRateRef.current, true);
        });
        return;
      }
      if (ev.type === 'mediaServicesReset') {
        if (ttsStatusRef.current === 'playing') {
          destroyAzurePlayer();
          void speakSegmentAt(ttsSegmentIndexRef.current, ttsRateRef.current, true);
        }
        return;
      }
      if (ev.type === 'volumeDown') {
        if (pageTurnModeRef.current === 'scroll') {
          goToChapter(chapterIndexRef.current + 1, false);
        } else {
          handleNextPage(1);
        }
        return;
      }
      if (ev.type === 'volumeUp') {
        if (pageTurnModeRef.current === 'scroll') {
          goToChapter(chapterIndexRef.current - 1, true);
        } else {
          handlePrevPage(1);
        }
      }
    });
    return () => {
      sub.remove();
    };
  }, [
    handlePauseTts,
    handleResumeTts,
    handleToggleTtsPlayPause,
    handleNextPage,
    handlePrevPage,
    speakSegmentAt,
    goToChapter,
    clearTtsWatchdog,
    armPlaybackWatchdog,
    destroyAzurePlayer,
    syncLockScreenMetadata,
  ]);

  const handleOpenTtsSettings = useCallback(() => {
    stopTts();
    setActivePanel(null);
    setHudOpen(false);
    router.push('/(tabs)/settings');
  }, [stopTts]);

  const ensurePlayingForSleepTimer = useCallback(() => {
    if (ttsStatusRef.current === 'idle') {
      handleToggleTtsPlayPause();
    } else if (ttsStatusRef.current === 'paused') {
      void handleResumeTts();
    }
  }, [handleToggleTtsPlayPause, handleResumeTts]);

  const handleSelectSleepTimePreset = useCallback(
    (minutes: number, presetId: 'off' | SleepTimerTimePresetId) => {
      if (presetId === 'off' || minutes <= 0) {
        applySleepTimer(SLEEP_TIMER_OFF);
        setTtsNotice(null);
        return;
      }
      applySleepTimer(createTimeSleepTimer(minutes, presetId, Date.now(), true));
      setTtsNotice(null);
      ensurePlayingForSleepTimer();
    },
    [applySleepTimer, ensurePlayingForSleepTimer]
  );

  const handleSelectSleepChapterPreset = useCallback(
    (count: number, presetId: SleepTimerChapterPresetId) => {
      applySleepTimer(createChapterSleepTimer(count, presetId));
      setTtsNotice(null);
      ensurePlayingForSleepTimer();
    },
    [applySleepTimer, ensurePlayingForSleepTimer]
  );

  const handleCommitCustomSleepMinutes = useCallback(
    (minutes: number) => {
      setTtsSleepCustomMinutes(minutes);
      applySleepTimer(createTimeSleepTimer(minutes, 'custom', Date.now(), true));
      setTtsNotice(null);
      ensurePlayingForSleepTimer();
    },
    [setTtsSleepCustomMinutes, applySleepTimer, ensurePlayingForSleepTimer]
  );

  const handleExtendSleepTimer10Min = useCallback(() => {
    if (sleepTimerRef.current.mode !== 'time') return;
    applySleepTimer(extendTimeSleepTimer(sleepTimerRef.current, 10, Date.now()));
    setTtsNotice(null);
  }, [applySleepTimer]);

  const handleClearSleepTimer = useCallback(() => {
    applySleepTimer(SLEEP_TIMER_OFF);
    setTtsNotice(null);
  }, [applySleepTimer]);

  const sleepTimerLabel = formatSleepTimerShortLabel(sleepTimer, sleepTimerNowMs);
  const sleepTimerWaitingSentence =
    sleepTimer.mode === 'time' && sleepTimer.waitingSentenceEnd;

  if (loading || !book) {
    return (
      <View style={[styles.center, { backgroundColor: theme.background }]}>
        <ActivityIndicator color={theme.accent} />
      </View>
    );
  }

  return (
    <View
      style={[
        styles.root,
        { backgroundColor: isComicBook ? (theme.isDark ? '#000000' : '#111113') : theme.background },
        !isComicBook && {
          paddingTop: Math.max(14, insets.top),
          paddingBottom: Math.max(8, insets.bottom > 0 ? insets.bottom - 6 : 8),
        },
      ]}>
      <Stack.Screen
        options={{
          gestureEnabled: !hudOpen,
          ...(isViewControllerStatusBarSupported
            ? {
                statusBarHidden: !hudOpen,
                statusBarAnimation: 'fade' as const,
                statusBarStyle: hudOpen ? (theme.isDark ? 'light' : 'dark') : undefined,
              }
            : {}),
        }}
      />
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
              fontFamily: resolvedFontFamily,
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
              fontFamily: resolvedFontFamily,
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
              fontFamily: resolvedFontFamily,
              textAlign: 'justify',
            }}
            onTextLayout={(e) =>
              handleMeasuredLayout(nextMeasureKey, nextParagraphs, e.nativeEvent.lines)
            }>
            {nextParagraphs.map((p) => `\u3000\u3000${p}`).join('\n')}
          </Text>
        )}
      </View>

      {/* Persistent top-left chapter title (blends seamlessly into page background) */}
      {!isComicBook && (
        <ReaderTopChapterHeader
          chapterTitle={currentChapter?.title ?? book.title}
          horizontalPadding={effectiveHorizontalPadding}
          theme={theme}
        />
      )}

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
            webtoonWidthPct={comicWebtoonWidthPct}
            webtoonGap={comicWebtoonGap}
            coverStandalone={comicCoverStandalone}
            chapterKey={currentChapter?.id ?? book.id}
            chapterTitle={currentChapter?.title ?? book.title}
            initialPageIndex={safePageIndex}
            scrollInitialAnchor={scrollChapterAnchor}
            refererUrl={comicRefererUrl}
            sourceHeaders={comicSourceHeaders}
            imageUrls={comicImageUrls}
            hasPrevChapter={chapterIndex > 0}
            hasNextChapter={chapterIndex < chapters.length - 1}
            onPrevChapter={handleComicPrevChapter}
            onNextChapter={handleComicNextChapter}
            onPageIndexChange={setPageIndex}
            onToggleHud={toggleReaderHud}
          />
        ) : (
          <PageTurnStage
            mode={pageTurnMode}
            theme={theme}
            fontSize={fontSize}
            lineHeight={lineHeight}
            horizontalPadding={effectiveHorizontalPadding}
            fontFamily={resolvedFontFamily}
            width={stageSize.width}
            height={stageSize.height}
            chapterKey={currentChapter?.id ?? `${book.id}:${chapterIndex}`}
            chapterTitle={currentChapter?.title ?? book.title}
            fullText={purifiedContent}
            currentPage={currentPage}
            prevPage={prevPage}
            nextPage={nextPage}
            hasPrevChapter={chapterIndex > 0}
            hasNextChapter={chapterIndex < chapters.length - 1}
            scrollInitialAnchor={scrollChapterAnchor}
            hudOpen={hudOpen}
            ttsHighlight={ttsHighlight}
            onSpeakParagraph={ttsStatus === 'idle' ? undefined : handleSpeakParagraph}
            onLongPressParagraph={(paraText) => setPurifyTargetText(paraText)}
            onNextPage={handleNextPage}
            onPrevPage={handlePrevPage}
            onNextChapter={() => goToChapter(chapterIndex + 1, false)}
            onPrevChapter={() => goToChapter(chapterIndex - 1, true)}
            onVisibleParagraphChange={handleVisibleParagraphChange}
            onCloseHud={closeReaderHud}
            onToggleHud={() => {
              setHudOpen((open) => {
                if (open) setActivePanel(null);
                return !open;
              });
            }}
          />
        )}
      </View>

      {/* Persistent bottom-left chapter progress + bottom-right clock & real battery */}
      {!isComicBook && (
        <ReaderBottomStatusFooter
          chapterIndex={chapterIndex}
          totalChapters={chapters.length}
          pageIndex={safePageIndex}
          totalPages={pages.length}
          isScrollMode={pageTurnMode === 'scroll'}
          horizontalPadding={effectiveHorizontalPadding}
          theme={theme}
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
        isOnlineBook={book.origin === 'online'}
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
        comicOrientation={effectiveComicOrientation}
        comicReadMode={comicReadMode}
        comicWebtoonWidthPct={comicWebtoonWidthPct}
        comicWebtoonGap={comicWebtoonGap}
        comicCoverStandalone={comicCoverStandalone}
        readerBrightness={readerBrightness}
        readerBrightnessFollowSystem={readerBrightnessFollowSystem}
        readerFont={readerFont}
        volumeKeyPageTurn={volumeKeyPageTurn}
        ttsStatus={ttsStatus}
        ttsRate={ttsRate}
        ttsEngine={ttsEngine}
        ttsSystemVoice={isUsableSystemVoiceId(ttsSystemVoice) ? ttsSystemVoice : ''}
        edgeVoice={edgeVoice}
        systemVoices={systemVoices}
        azureConfigured={Boolean(azureSpeechKey.trim() && azureSpeechRegion.trim())}
        azureVoice={azureVoice}
        azureStyle={azureStyle}
        ttsNotice={ttsNotice}
        sleepTimerLabel={sleepTimerLabel}
        sleepTimerWaitingSentence={sleepTimerWaitingSentence}
        cacheProgress={cacheProgress}
        bookCacheSizeBytes={bookCacheSizeBytes}
        sourceCandidates={sourceCandidates}
        searchingSources={searchingSources}
        sourceScanProgress={sourceScanProgress}
        switchingSourceId={switchingSourceId}
        onBack={handleExitReader}
        onCloseHud={closeReaderHud}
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
        onSelectComicOrientation={handleSelectComicOrientation}
        onSelectComicReadMode={handleSelectComicReadMode}
        onSelectComicWebtoonWidthPct={setComicWebtoonWidthPct}
        onToggleComicWebtoonGap={setComicWebtoonGap}
        onToggleComicCoverStandalone={setComicCoverStandalone}
        onChangeBrightness={setReaderBrightness}
        onToggleBrightnessFollowSystem={setReaderBrightnessFollowSystem}
        onSelectReaderFont={setReaderFont}
        onToggleVolumeKeyPageTurn={setVolumeKeyPageTurn}
        onToggleTtsPlayPause={handleToggleTtsPlayPause}
        onStopTts={stopTts}
        onChangeTtsRate={handleChangeTtsRate}
        onSelectTtsEngine={handleSelectTtsEngine}
        onSelectSystemVoice={handleSelectSystemVoice}
        onSelectEdgeVoice={handleSelectEdgeVoice}
        onSelectAzureVoice={handleSelectAzureVoice}
        onOpenTtsSettings={handleOpenTtsSettings}
        onOpenSleepTimer={() => setSleepTimerSheetVisible(true)}
        onStartCache={handleStartCache}
        onCancelCache={handleCancelCache}
        onClearBookCache={handleClearBookCache}
        onOpenSourceSwitcher={handleOpenSourceSwitcher}
        onRefreshSources={handleRefreshSourceCandidates}
        onSelectSourceCandidate={(candidate) => void handleSelectSourceCandidate(candidate)}
      />

      {!isComicBook && (
        <SmartPurifySheet
          visible={purifyTargetText !== null}
          initialText={purifyTargetText ?? ''}
          chapterContent={purifiedContent}
          bookId={book.id}
          bottomInset={insets.bottom}
          theme={theme}
          onClose={() => setPurifyTargetText(null)}
          onConfirm={(rule) => {
            setPurifyTargetText(null);
            void addRule(rule).then(() => {
              Alert.alert('已屏蔽类似内容', '已自动生成净化规则并立即生效，可在「设置 → 正文替换净化规则」中随时关闭或删除。');
            });
          }}
        />
      )}

      {!isComicBook && (
        <TtsSleepTimerSheet
          visible={sleepTimerSheetVisible}
          bottomInset={insets.bottom}
          theme={theme}
          sleepTimer={sleepTimer}
          nowMs={sleepTimerNowMs}
          customMinutes={ttsSleepCustomMinutes}
          finishSentence={ttsSleepFinishSentence}
          onClose={() => setSleepTimerSheetVisible(false)}
          onSelectTimePreset={handleSelectSleepTimePreset}
          onSelectChapterPreset={handleSelectSleepChapterPreset}
          onCommitCustomMinutes={handleCommitCustomSleepMinutes}
          onExtend10Minutes={handleExtendSleepTimer10Min}
          onClearTimer={handleClearSleepTimer}
          onToggleFinishSentence={setTtsSleepFinishSentence}
        />
      )}

      {/* Soft in-app brightness dimming veil (non-blocking, works below iOS min brightness at night) */}
      {!readerBrightnessFollowSystem && readerBrightness < 0.99 && (
        <View
          pointerEvents="none"
          style={[
            StyleSheet.absoluteFill,
            styles.brightnessVeil,
            {
              opacity: Math.max(0, Math.min(0.72, (1 - readerBrightness) * 0.78)),
            },
          ]}
        />
      )}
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
  brightnessVeil: {
    backgroundColor: '#000000',
    zIndex: 80,
  },
});
