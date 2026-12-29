import { Ionicons } from '@expo/vector-icons';
import { type ComponentRef, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';

import { READER_THEME_LIST, READER_THEMES } from '@/constants/reader-themes';
import { getBookById, getChaptersByBookId } from '@/db/database';
import { readChapterContent } from '@/db/storage';
import {
  formatShortcutForDisplay,
  matchesShortcut,
  useDesktopShortcutsStore,
} from '@/desktop/desktopShortcuts';
import { DesktopShortcutEditor } from '@/desktop/DesktopShortcutEditor';
import { DESKTOP_READER_FONT, type DesktopPalette } from '@/desktop/desktopTheme';
import { AZURE_VOICE_PRESETS, getAzureVoicePreset } from '@/engine/azureTtsConfig';
import { ensureChapterCached } from '@/engine/chapterCacheManager';
import { findSourceSwitchChapterIndex } from '@/engine/chapterMatcher';
import {
  clearEdgePlaybackQueue,
  prefetchEdgeSentences,
  synthesizeEdgeSentenceToFile,
} from '@/engine/edgeTts';
import type { SearchBookCandidate } from '@/engine/legadoTypes';
import {
  buildSmartPurifyRule,
  previewSmartPurifyRule,
  purifyChapterContent,
  type SmartPurifyMode,
} from '@/engine/purifier';
import { fetchBookInfoAndToc, searchAllSources } from '@/engine/sourceRunner';
import {
  buildChapterTtsSegments,
  type ChapterTtsSegment,
  findFirstSegmentIndexForPage,
  findPageIndexForSegment,
  paginateChapter,
  type ReaderPage,
  resolveHighlightForPage,
  splitParagraphs,
} from '@/parsers/paginator';
import { useLibraryStore } from '@/store/useLibraryStore';
import { useReaderStore } from '@/store/useReaderStore';
import type { Book, BookSourceRecord, Chapter } from '@/types/models';
import {
  type DesktopStealthDisguise,
  type DesktopStealthSyncPayload,
  getDesktopApi,
} from '@/utils/desktopBridge';

type DesktopNovelMode = 'single' | 'dual' | 'scroll';
type DesktopTtsStatus = 'idle' | 'loading' | 'playing' | 'paused';
type StealthLeaveMode = 'keep' | 'fade' | 'ghost' | 'hide';
type StealthInkMode = 'auto' | 'dark' | 'light';

const DESKTOP_NOVEL_MODE_KEY = 'easyread_desktop_novel_mode_v1';
const DESKTOP_STEALTH_LEAVE_KEY = 'easyread_desktop_stealth_leave_v1';
const DESKTOP_STEALTH_INK_KEY = 'easyread_desktop_stealth_ink_v1';
const DESKTOP_STEALTH_DISGUISE_KEY = 'easyread_desktop_stealth_disguise_v1';

function loadSavedNovelMode(): DesktopNovelMode {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const saved = window.localStorage.getItem(DESKTOP_NOVEL_MODE_KEY);
      if (saved === 'scroll' || saved === 'single' || saved === 'dual') {
        return saved;
      }
    }
  } catch {
    // Ignore storage errors
  }
  return 'scroll';
}

function loadSavedStealthLeaveMode(): StealthLeaveMode {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const saved = window.localStorage.getItem(DESKTOP_STEALTH_LEAVE_KEY);
      if (saved === 'keep' || saved === 'fade' || saved === 'ghost' || saved === 'hide') {
        return saved;
      }
    }
  } catch {
    // Ignore storage errors
  }
  return 'fade';
}

function loadSavedStealthInkMode(): StealthInkMode {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const saved = window.localStorage.getItem(DESKTOP_STEALTH_INK_KEY);
      if (saved === 'auto' || saved === 'dark' || saved === 'light') {
        return saved;
      }
    }
  } catch {
    // Ignore storage errors
  }
  return 'auto';
}

function loadSavedStealthDisguise(): DesktopStealthDisguise {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const saved = window.localStorage.getItem(DESKTOP_STEALTH_DISGUISE_KEY);
      if (saved === 'excel' || saved === 'word' || saved === 'vscode') {
        return saved;
      }
    }
  } catch {
    // Ignore storage errors
  }
  return 'excel';
}

const TTS_RATES = [0.8, 1.0, 1.2, 1.5, 1.8, 2.0];

function normalizeTitleLoose(t: string): string {
  return t.replace(/[\s\u3000《》【】()（）·:：\-_.,，。！？!?'"]/g, '').toLowerCase();
}

export interface DesktopNovelReaderProps {
  bookId: string;
  palette: DesktopPalette;
  onBack: () => void;
  onOpenSettings?: () => void;
  onNotify: (message: string) => void;
  onStealthChange?: (active: boolean) => void;
}

export function DesktopNovelReader({
  bookId,
  palette,
  onBack,
  onOpenSettings,
  onNotify,
  onStealthChange,
}: DesktopNovelReaderProps) {
  const { width, height } = useWindowDimensions();

  const sources = useLibraryStore((s) => s.sources);
  const rules = useLibraryStore((s) => s.rules);
  const addRule = useLibraryStore((s) => s.addRule);
  const saveProgress = useLibraryStore((s) => s.saveProgress);
  const markBookOpened = useLibraryStore((s) => s.markBookOpened);
  const addBookToShelf = useLibraryStore((s) => s.addBookToShelf);
  const switchBookSource = useLibraryStore((s) => s.switchBookSource);

  const themeId = useReaderStore((s) => s.theme);
  const setTheme = useReaderStore((s) => s.setTheme);
  const fontSize = useReaderStore((s) => s.fontSize);
  const setFontSize = useReaderStore((s) => s.setFontSize);
  const lineHeight = useReaderStore((s) => s.lineHeight);
  const setLineHeight = useReaderStore((s) => s.setLineHeight);
  const edgeVoice = useReaderStore((s) => s.edgeVoice);
  const setEdgeVoice = useReaderStore((s) => s.setEdgeVoice);
  const ttsRate = useReaderStore((s) => s.ttsRate);
  const setTtsRate = useReaderStore((s) => s.setTtsRate);
  const shortcuts = useDesktopShortcutsStore((s) => s.shortcuts);

  const readerTheme = READER_THEMES[themeId] ?? READER_THEMES.sepia;

  const [book, setBook] = useState<Book | null>(null);
  const [chapters, setChapters] = useState<Chapter[]>([]);
  const [chapterIndex, setChapterIndex] = useState(0);
  const [pageIndex, setPageIndex] = useState(0);
  const [rawContent, setRawContent] = useState('');
  const [loadingChapter, setLoadingChapter] = useState(true);
  const [chapterError, setChapterError] = useState<string | null>(null);

  const [readMode, setReadModeState] = useState<DesktopNovelMode>(() => loadSavedNovelMode());
  const setReadMode = useCallback((mode: DesktopNovelMode) => {
    setReadModeState(mode);
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(DESKTOP_NOVEL_MODE_KEY, mode);
      }
    } catch {
      // Ignore storage errors
    }
  }, []);
  const [tocOpen, setTocOpen] = useState(false);
  const [tocFilter, setTocFilter] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const shortcutRecordingRef = useRef(false);

  // Stealth mini floating window mode & preferences
  const [stealthMode, setStealthMode] = useState(false);
  const [stealthLeaveMode, setStealthLeaveModeState] = useState<StealthLeaveMode>(() =>
    loadSavedStealthLeaveMode()
  );
  const [stealthInkMode, setStealthInkModeState] = useState<StealthInkMode>(() =>
    loadSavedStealthInkMode()
  );
  const [stealthDisguise, setStealthDisguiseState] = useState<DesktopStealthDisguise>(() =>
    loadSavedStealthDisguise()
  );
  const [stealthScrollAnchor, setStealthScrollAnchor] = useState<'top' | 'bottom'>('top');
  const [loadedChapterSeq, setLoadedChapterSeq] = useState(0);

  const setStealthLeaveMode = useCallback((mode: StealthLeaveMode) => {
    setStealthLeaveModeState(mode);
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(DESKTOP_STEALTH_LEAVE_KEY, mode);
      }
    } catch {
      // Ignore storage errors
    }
  }, []);

  const setStealthInkMode = useCallback((mode: StealthInkMode) => {
    setStealthInkModeState(mode);
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(DESKTOP_STEALTH_INK_KEY, mode);
      }
    } catch {
      // Ignore storage errors
    }
  }, []);

  const setStealthDisguise = useCallback((mode: DesktopStealthDisguise) => {
    setStealthDisguiseState(mode);
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(DESKTOP_STEALTH_DISGUISE_KEY, mode);
      }
    } catch {
      // Ignore storage errors
    }
  }, []);

  // Edge TTS desktop playback state
  const [ttsStatus, setTtsStatus] = useState<DesktopTtsStatus>('idle');
  const [ttsSegIndex, setTtsSegIndex] = useState<number>(-1);
  const [ttsPanelOpen, setTtsPanelOpen] = useState(false);
  const ttsSessionRef = useRef(0);
  const ttsAudioRef = useRef<HTMLAudioElement | null>(null);
  const ttsAutoContinueRef = useRef(false);

  // Source switch modal state
  const [switchModalOpen, setSwitchModalOpen] = useState(false);
  const [switchLoading, setSwitchLoading] = useState(false);
  const [switchApplying, setSwitchApplying] = useState<string | null>(null);
  const [switchCandidates, setSwitchCandidates] = useState<SearchBookCandidate[]>([]);

  // Long-press / right-click one-click smart purify modal state
  const [purifySample, setPurifySample] = useState<string | null>(null);
  const [purifyMode, setPurifyMode] = useState<SmartPurifyMode>('similar');
  const [purifyScope, setPurifyScope] = useState<'global' | 'book'>('global');
  const [showPurifyRegex, setShowPurifyRegex] = useState(false);

  const scrollRef = useRef<ComponentRef<typeof ScrollView> | null>(null);
  const wheelLockRef = useRef(0);
  const sourceMap = useMemo(() => {
    const map = new Map<string, BookSourceRecord>();
    for (const s of sources) map.set(s.id, s);
    return map;
  }, [sources]);
  const sourceMapRef = useRef(sourceMap);
  useEffect(() => {
    sourceMapRef.current = sourceMap;
  }, [sourceMap]);

  const activeChapter = chapters[chapterIndex] ?? null;

  // Load book metadata & TOC
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      await Promise.resolve();
      if (cancelled) return;
      setLoadingChapter(true);
      const [loadedBook, loadedChapters] = await Promise.all([
        getBookById(bookId),
        getChaptersByBookId(bookId),
      ]);
      if (cancelled) return;
      if (!loadedBook) {
        onNotify('未找到书籍记录');
        onBack();
        return;
      }
      setBook(loadedBook);
      setChapters(loadedChapters);
      const safeIdx = Math.max(
        0,
        Math.min(loadedBook.currentChapterIndex, Math.max(0, loadedChapters.length - 1))
      );
      setChapterIndex(safeIdx);
      setPageIndex(Math.max(0, loadedBook.currentPageIndex));
      void markBookOpened(loadedBook.id);
      getDesktopApi()?.setTitle(`${loadedBook.title} - 闪耀之书`);
    })();
    return () => {
      cancelled = true;
    };
  }, [bookId, markBookOpened, onBack, onNotify]);

  // Load chapter text + background prefetch next 2 chapters
  const loadChapter = useCallback(
    async (targetBook: Book, chList: Chapter[], idx: number) => {
      const ch = chList[idx];
      if (!ch) {
        setRawContent('');
        setLoadingChapter(false);
        return;
      }
      setLoadingChapter(true);
      setChapterError(null);
      try {
        let text = '';
        if (targetBook.origin === 'local') {
          text = await readChapterContent(targetBook.id, ch.chapterIndex, ch.localPath);
        } else {
          const src = targetBook.sourceId ? sourceMapRef.current.get(targetBook.sourceId) ?? null : null;
          text = await ensureChapterCached(targetBook.id, ch, src, { retryOnce: true });
          // Prefetch next 2 chapters quietly
          if (src) {
            for (const offset of [1, 2]) {
              const nextCh = chList[idx + offset];
              if (nextCh && !nextCh.localPath) {
                void ensureChapterCached(targetBook.id, nextCh, src).catch(() => undefined);
              }
            }
          }
        }
        setRawContent(text || '');
        setLoadedChapterSeq((seq) => seq + 1);
      } catch (e) {
        setChapterError(e instanceof Error ? e.message : '加载章节正文失败');
        setRawContent('');
        setLoadedChapterSeq((seq) => seq + 1);
      } finally {
        setLoadingChapter(false);
      }
    },
    []
  );

  useEffect(() => {
    if (!book || chapters.length === 0) return;
    let cancelled = false;
    void (async () => {
      await Promise.resolve();
      if (!cancelled) {
        await loadChapter(book, chapters, chapterIndex);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [book, chapters, chapterIndex, loadChapter]);

  // Purify chapter content
  const cleanContent = useMemo(() => {
    if (!rawContent) return '';
    return purifyChapterContent(rawContent, rules, book?.id);
  }, [rawContent, rules, book?.id]);

  const purifyPreview = useMemo(() => {
    if (!purifySample || !purifySample.trim()) return null;
    return previewSmartPurifyRule(cleanContent, purifySample, purifyMode);
  }, [cleanContent, purifySample, purifyMode]);

  const openPurifyModal = useCallback((rawText: string) => {
    const trimmed = rawText.replace(/^[\s\u3000]+|[\s\u3000]+$/g, '');
    if (!trimmed || trimmed === '（本章暂无内容）') return;
    setPurifySample(trimmed);
    setPurifyMode('similar');
    setPurifyScope('global');
    setShowPurifyRegex(false);
  }, []);

  const handleConfirmSmartPurify = async () => {
    if (!purifySample || !purifySample.trim()) return;
    const rule = buildSmartPurifyRule({
      sampleText: purifySample,
      mode: purifyMode,
      scope: purifyScope === 'book' && book?.id ? book.id : 'global',
    });
    if (!rule.pattern) return;
    await addRule(rule);
    setPurifySample(null);
    onNotify('已生成净化屏蔽规则并立即生效（可在「设置」中随时关闭或删除）');
  };

  const paragraphs = useMemo(() => splitParagraphs(cleanContent), [cleanContent]);

  // Pagination dimensions
  const tocWidth = !stealthMode && tocOpen ? 270 : 0;
  const settingsWidth = !stealthMode && settingsOpen ? 330 : 0;
  const stageWidth = Math.max(320, width - tocWidth - settingsWidth);
  const effectiveDual = !stealthMode && readMode === 'dual' && stageWidth >= 820;
  const stageHeight = stealthMode ? Math.max(170, height - 62) : Math.max(320, height - 122);

  const singleColumnWidth = stealthMode
    ? Math.max(280, width - 24)
    : effectiveDual
      ? Math.min(510, Math.max(320, Math.floor((stageWidth - 96) / 2)))
      : Math.min(720, Math.max(360, stageWidth - 88));
  // Even integer pixel width prevents .5px subpixel horizontal centering blur on Windows LCD displays
  const scrollColumnWidth = Math.min(
    740,
    Math.max(360, Math.floor((stageWidth - 48) / 2) * 2)
  );

  const pages = useMemo<ReaderPage[]>(() => {
    const chTitle = activeChapter?.title ?? '';
    return paginateChapter(chTitle, cleanContent, {
      width: singleColumnWidth,
      height: Math.max(160, stageHeight - (stealthMode ? 12 : 48)),
      fontSize: stealthMode ? Math.max(13, fontSize - 2) : fontSize,
      lineHeight,
      horizontalPadding: stealthMode ? 10 : 28,
    });
  }, [activeChapter?.title, cleanContent, singleColumnWidth, stageHeight, stealthMode, fontSize, lineHeight]);

  const clampedPageIndex = Math.max(0, Math.min(pageIndex, Math.max(0, pages.length - 1)));
  const pageStep = effectiveDual ? 2 : 1;
  const spreadBase = effectiveDual
    ? Math.floor(clampedPageIndex / 2) * 2
    : clampedPageIndex;

  // Persist reading progress cleanly
  useEffect(() => {
    if (!book || loadingChapter) return;
    const timer = setTimeout(() => {
      void saveProgress(book.id, chapterIndex, clampedPageIndex);
    }, 350);
    return () => clearTimeout(timer);
  }, [book, chapterIndex, clampedPageIndex, loadingChapter, saveProgress]);

  // TTS segments for active chapter
  const ttsSegments = useMemo<ChapterTtsSegment[]>(() => {
    if (!cleanContent) return [];
    return buildChapterTtsSegments(activeChapter?.title ?? '', cleanContent);
  }, [activeChapter?.title, cleanContent]);

  const activeTtsSegment =
    ttsStatus !== 'idle' && ttsSegIndex >= 0 && ttsSegIndex < ttsSegments.length
      ? ttsSegments[ttsSegIndex]
      : null;

  const stopTts = useCallback(() => {
    ttsSessionRef.current += 1;
    ttsAutoContinueRef.current = false;
    clearEdgePlaybackQueue();
    try {
      ttsAudioRef.current?.pause();
      ttsAudioRef.current = null;
    } catch {
      // Ignore cleanup
    }
    setTtsStatus('idle');
    setTtsSegIndex(-1);
    setTtsPanelOpen(false);
  }, []);

  const speakSegmentAtRef = useRef<
    ((segIdx: number, sessionId: number, overrides?: { voice?: string; rate?: number }) => Promise<void>) | null
  >(null);

  const speakSegmentAt = useCallback(
    async (
      segIdx: number,
      sessionId: number,
      overrides?: { voice?: string; rate?: number }
    ) => {
      if (sessionId !== ttsSessionRef.current) return;
      if (segIdx < 0 || segIdx >= ttsSegments.length) {
        // Chapter finished: auto-advance to next chapter if available
        if (chapterIndex < chapters.length - 1) {
          ttsAutoContinueRef.current = true;
          setChapterIndex((prev) => prev + 1);
          setPageIndex(0);
          return;
        }
        stopTts();
        onNotify('已朗读至全书末尾');
        return;
      }

      const activeVoice = overrides?.voice ?? edgeVoice;
      const activeRate = overrides?.rate ?? ttsRate;

      const seg = ttsSegments[segIdx];
      setTtsSegIndex(segIdx);
      setTtsStatus('loading');

      // Sync visible page to active spoken segment
      if (readMode !== 'scroll') {
        const targetPage = findPageIndexForSegment(pages, seg);
        if (targetPage >= 0 && targetPage !== clampedPageIndex) {
          setPageIndex(targetPage);
        }
      }

      // Queue the active spoken segment at high priority FIRST, then prefetch upcoming
      // sentences at low priority so the first sentence never waits behind background prefetch.
      const currentPromise = synthesizeEdgeSentenceToFile(
        { text: seg.text, voice: activeVoice, rate: activeRate },
        'high'
      );

      const upcoming = ttsSegments.slice(segIdx + 1, segIdx + 4).map((s) => ({
        text: s.text,
        voice: activeVoice,
        rate: activeRate,
      }));
      if (upcoming.length > 0) {
        prefetchEdgeSentences(upcoming);
      }

      try {
        const uri = await currentPromise;
        if (sessionId !== ttsSessionRef.current) return;

        try {
          ttsAudioRef.current?.pause();
        } catch {
          // Ignore
        }
        const audio = new Audio(uri);
        ttsAudioRef.current = audio;
        setTtsStatus('playing');
        audio.onended = () => {
          if (sessionId !== ttsSessionRef.current) return;
          void speakSegmentAtRef.current?.(segIdx + 1, sessionId);
        };
        audio.onerror = () => {
          if (sessionId !== ttsSessionRef.current) return;
          void speakSegmentAtRef.current?.(segIdx + 1, sessionId);
        };
        await audio.play();
      } catch (e) {
        if (sessionId !== ttsSessionRef.current) return;
        stopTts();
        onNotify(`听书合成失败：${e instanceof Error ? e.message : String(e)}`);
      }
    },
    [
      ttsSegments,
      chapterIndex,
      chapters.length,
      readMode,
      pages,
      clampedPageIndex,
      edgeVoice,
      ttsRate,
      stopTts,
      onNotify,
    ]
  );

  useEffect(() => {
    speakSegmentAtRef.current = speakSegmentAt;
  }, [speakSegmentAt]);

  // Auto-resume TTS on newly loaded next chapter
  useEffect(() => {
    if (!loadingChapter && ttsAutoContinueRef.current && ttsSegments.length > 0) {
      ttsAutoContinueRef.current = false;
      const sessionId = ++ttsSessionRef.current;
      void speakSegmentAt(0, sessionId);
    }
  }, [loadingChapter, ttsSegments, speakSegmentAt]);

  // Cleanup audio and stealth window on unmount
  useEffect(() => {
    return () => {
      ttsSessionRef.current += 1;
      clearEdgePlaybackQueue();
      try {
        ttsAudioRef.current?.pause();
        ttsAudioRef.current = null;
      } catch {
        // Ignore
      }
      void getDesktopApi()?.setStealthMode(false);
    };
  }, []);

  const toggleTts = useCallback(() => {
    if (ttsStatus === 'playing') {
      ttsAudioRef.current?.pause();
      setTtsStatus('paused');
      return;
    }
    if (ttsStatus === 'paused') {
      if (ttsAudioRef.current) {
        void ttsAudioRef.current.play();
        setTtsStatus('playing');
        return;
      }
      if (ttsSegments.length > 0) {
        const sessionId = ++ttsSessionRef.current;
        void speakSegmentAt(Math.max(0, ttsSegIndex), sessionId);
      }
      return;
    }
    if (ttsSegments.length === 0) {
      onNotify('当前章节暂无可朗读内容');
      return;
    }
    const startIdx =
      readMode === 'scroll'
        ? 0
        : findFirstSegmentIndexForPage(pages, ttsSegments, spreadBase);
    const sessionId = ++ttsSessionRef.current;
    void speakSegmentAt(startIdx, sessionId);
  }, [
    ttsStatus,
    ttsSegments,
    ttsSegIndex,
    readMode,
    pages,
    spreadBase,
    speakSegmentAt,
    onNotify,
  ]);

  // Page & chapter navigation
  const goToChapter = useCallback(
    (nextIdx: number, goLastPage = false, keepTtsPlaying = false) => {
      if (nextIdx < 0 || nextIdx >= chapters.length) return;
      if (ttsStatus !== 'idle') {
        if (keepTtsPlaying) {
          ttsSessionRef.current += 1;
          clearEdgePlaybackQueue();
          try {
            ttsAudioRef.current?.pause();
            ttsAudioRef.current = null;
          } catch {
            // Ignore cleanup
          }
          ttsAutoContinueRef.current = true;
          setTtsStatus('loading');
          setTtsSegIndex(0);
        } else {
          stopTts();
        }
      }
      setChapterIndex(nextIdx);
      setPageIndex(goLastPage ? 9999 : 0);
      scrollRef.current?.scrollTo({ y: 0, animated: false });
    },
    [chapters.length, ttsStatus, stopTts]
  );

  const goNextPage = useCallback(() => {
    if (loadingChapter) return;
    if (!stealthMode && readMode === 'scroll') {
      if (chapterIndex < chapters.length - 1) goToChapter(chapterIndex + 1, false);
      return;
    }
    const nextPage = spreadBase + pageStep;
    if (nextPage < pages.length) {
      setPageIndex(nextPage);
    } else if (chapterIndex < chapters.length - 1) {
      goToChapter(chapterIndex + 1, false);
    } else {
      onNotify('已经是最后一页了');
    }
  }, [
    loadingChapter,
    stealthMode,
    readMode,
    spreadBase,
    pageStep,
    pages.length,
    chapterIndex,
    chapters.length,
    goToChapter,
    onNotify,
  ]);

  const goPrevPage = useCallback(() => {
    if (loadingChapter) return;
    if (!stealthMode && readMode === 'scroll') {
      if (chapterIndex > 0) goToChapter(chapterIndex - 1, false);
      return;
    }
    const prevPage = spreadBase - pageStep;
    if (prevPage >= 0) {
      setPageIndex(prevPage);
    } else if (chapterIndex > 0) {
      goToChapter(chapterIndex - 1, true);
    } else {
      onNotify('已经是第一页了');
    }
  }, [
    loadingChapter,
    stealthMode,
    readMode,
    spreadBase,
    pageStep,
    chapterIndex,
    goToChapter,
    onNotify,
  ]);

  const resolvedStealthInk: 'dark' | 'light' =
    stealthInkMode === 'auto' ? (readerTheme.isDark ? 'light' : 'dark') : stealthInkMode;

  const stealthSyncPayload = useMemo<DesktopStealthSyncPayload>(() => {
    const mode: 'text' | 'tts' = ttsStatus !== 'idle' ? 'tts' : 'text';
    const spokenText =
      activeTtsSegment?.text?.trim() ||
      paragraphs[0] ||
      activeChapter?.title ||
      '准备听书朗读…';
    return {
      mode,
      paragraphs,
      chapterKey: `${book?.id ?? ''}:${chapterIndex}:${loadedChapterSeq}:${stealthScrollAnchor}`,
      scrollAnchor: stealthScrollAnchor,
      ttsText: spokenText,
      ttsPlaying: ttsStatus === 'playing',
      fontSize: Math.max(13, fontSize - 2),
      lineHeight,
      ink: resolvedStealthInk,
      leaveMode: stealthLeaveMode,
      disguise: stealthDisguise,
    };
  }, [
    ttsStatus,
    activeTtsSegment,
    paragraphs,
    activeChapter?.title,
    book?.id,
    chapterIndex,
    loadedChapterSeq,
    stealthScrollAnchor,
    fontSize,
    lineHeight,
    resolvedStealthInk,
    stealthLeaveMode,
    stealthDisguise,
  ]);

  const applyStealthMode = useCallback(
    async (enable: boolean) => {
      setStealthScrollAnchor('top');
      setStealthMode(enable);
      onStealthChange?.(enable);
      const api = getDesktopApi();
      if (api) {
        const entryPayload: DesktopStealthSyncPayload = enable
          ? {
              ...stealthSyncPayload,
              scrollAnchor: 'top',
              chapterKey: `${book?.id ?? ''}:${chapterIndex}:${loadedChapterSeq}:top`,
            }
          : stealthSyncPayload;
        await api.setStealthMode(enable, entryPayload.mode, entryPayload);
      }
      if (enable) {
        const disguiseLabel =
          stealthDisguise === 'word' ? 'Word' : stealthDisguise === 'vscode' ? 'VS Code' : 'Excel';
        onNotify(
          `已开启无边框摸鱼小窗（任务栏伪装为 ${disguiseLabel} · 鼠标移出自动淡化 · ${formatShortcutForDisplay(shortcuts.bossKey)} 老板键一键隐藏）`
        );
      }
    },
    [
      stealthSyncPayload,
      book?.id,
      chapterIndex,
      loadedChapterSeq,
      stealthDisguise,
      onStealthChange,
      onNotify,
      shortcuts.bossKey,
    ]
  );

  // Push live state updates to the dedicated Electron stealth floating window
  useEffect(() => {
    if (!stealthMode) return;
    if (loadingChapter && ttsStatus === 'idle') return;
    getDesktopApi()?.syncStealthState?.(stealthSyncPayload);
  }, [stealthMode, loadingChapter, ttsStatus, stealthSyncPayload]);

  // Listen for actions from the dedicated Electron stealth floating window
  useEffect(() => {
    const api = getDesktopApi();
    if (!api?.onStealthAction) return;
    return api.onStealthAction((data) => {
      if (!data || !data.action) return;
      if (data.action === 'exit') {
        void applyStealthMode(false);
      } else if (data.action === 'toggle-tts') {
        toggleTts();
      } else if (data.action === 'prev-chapter-bottom') {
        if (chapterIndex > 0) {
          setStealthScrollAnchor('bottom');
          goToChapter(chapterIndex - 1, true, ttsStatus !== 'idle');
        }
      } else if (data.action === 'prev-chapter') {
        if (chapterIndex > 0) {
          setStealthScrollAnchor('top');
          goToChapter(chapterIndex - 1, false, ttsStatus !== 'idle');
        }
      } else if (data.action === 'next-chapter') {
        if (chapterIndex < chapters.length - 1) {
          setStealthScrollAnchor('top');
          goToChapter(chapterIndex + 1, false, ttsStatus !== 'idle');
        }
      }
    });
  }, [applyStealthMode, toggleTts, chapterIndex, chapters.length, goToChapter, ttsStatus]);

  // Keyboard & mouse wheel listeners (synced with user-configured desktop shortcuts)
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (shortcutRecordingRef.current) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;

      if (matchesShortcut(e, shortcuts.stealthToggle)) {
        e.preventDefault();
        void applyStealthMode(!stealthMode);
        return;
      }
      if (matchesShortcut(e, shortcuts.toggleToc) && !stealthMode) {
        e.preventDefault();
        setTocOpen((v) => !v);
        return;
      }
      if (matchesShortcut(e, shortcuts.backToShelf)) {
        e.preventDefault();
        if (purifySample !== null) {
          setPurifySample(null);
        } else if (switchModalOpen) {
          setSwitchModalOpen(false);
        } else if (settingsOpen) {
          setSettingsOpen(false);
        } else if (stealthMode) {
          void applyStealthMode(false);
        } else {
          onBack();
        }
        return;
      }
      if (!stealthMode && readMode === 'scroll') {
        if (matchesShortcut(e, shortcuts.nextPage)) {
          e.preventDefault();
          goNextPage();
        } else if (matchesShortcut(e, shortcuts.prevPage)) {
          e.preventDefault();
          goPrevPage();
        }
        return;
      }

      if (
        matchesShortcut(e, shortcuts.nextPage) ||
        e.key === 'PageDown' ||
        e.key === ' '
      ) {
        e.preventDefault();
        goNextPage();
      } else if (matchesShortcut(e, shortcuts.prevPage) || e.key === 'PageUp') {
        e.preventDefault();
        goPrevPage();
      }
    };

    const handleWheel = (e: WheelEvent) => {
      if (switchModalOpen || purifySample !== null) return;
      if (!stealthMode && readMode === 'scroll') return;
      const target = e.target as HTMLElement | null;
      if (target && (target.closest('[data-toc-scroll="true"]') || target.closest('[data-settings-scroll="true"]'))) {
        return;
      }
      if (Math.abs(e.deltaY) < 12) return;
      const now = Date.now();
      if (now - wheelLockRef.current < 190) return;
      wheelLockRef.current = now;
      if (e.deltaY > 0) goNextPage();
      else goPrevPage();
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('wheel', handleWheel, { passive: true });
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('wheel', handleWheel);
    };
  }, [
    shortcuts,
    stealthMode,
    readMode,
    switchModalOpen,
    purifySample,
    settingsOpen,
    goNextPage,
    goPrevPage,
    applyStealthMode,
    onBack,
  ]);

  // Source switching
  const openSourceSwitcher = async () => {
    if (!book) return;
    setSwitchModalOpen(true);
    setSwitchLoading(true);
    setSwitchCandidates([]);
    try {
      const enabledNovelSources = sources.filter((s) => s.enabled && s.bookType !== 'comic');
      const aggregated = await searchAllSources(enabledNovelSources, book.title, {
        concurrency: 8,
        timeoutMs: 6500,
      });
      const normBook = normalizeTitleLoose(book.title);
      const exact: SearchBookCandidate[] = [];
      const fuzzy: SearchBookCandidate[] = [];
      for (const group of aggregated) {
        for (const c of group.candidates) {
          if (normalizeTitleLoose(c.title) === normBook) exact.push(c);
          else fuzzy.push(c);
        }
      }
      const list = (exact.length > 0 ? exact : fuzzy).sort(
        (a, b) => (a.latencyMs || 9999) - (b.latencyMs || 9999)
      );
      setSwitchCandidates(list);
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '搜索可用书源失败');
    } finally {
      setSwitchLoading(false);
    }
  };

  const handleApplySwitchSource = async (candidate: SearchBookCandidate) => {
    if (!book) return;
    const src = sourceMap.get(candidate.sourceId);
    if (!src) return;
    setSwitchApplying(candidate.sourceId);
    try {
      const toc = await fetchBookInfoAndToc(src, candidate.bookUrl, undefined, candidate.latestChapter);
      if (toc.chapters.length === 0) {
        onNotify('该书源目录为空，请换一个书源');
        return;
      }
      const matchedIdx = findSourceSwitchChapterIndex(
        chapters,
        chapterIndex,
        toc.chapters,
        toc.latestChapter
      );
      const newChapters = await switchBookSource(book.id, {
        sourceId: src.id,
        sourceName: src.name,
        bookUrl: candidate.bookUrl,
        latestChapterTitle: toc.chapters[toc.chapters.length - 1]?.title ?? '',
        tocEntries: toc.chapters,
        matchedChapterIndex: matchedIdx,
      });
      setBook((prev) =>
        prev
          ? {
              ...prev,
              sourceId: src.id,
              sourceName: src.name,
              bookUrl: candidate.bookUrl,
              totalChapters: newChapters.length,
            }
          : prev
      );
      setChapters(newChapters);
      setChapterIndex(matchedIdx);
      setPageIndex(0);
      setSwitchModalOpen(false);
      onNotify(`已切换至「${src.name}」`);
    } catch (e) {
      onNotify(`换源失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSwitchApplying(null);
    }
  };

  // Render a single paginated page with optional TTS sentence highlight
  const renderPage = (page: ReaderPage | undefined, key: string) => {
    if (!page) {
      return <View key={key} style={[styles.pageCol, { width: singleColumnWidth }]} />;
    }
    const highlight = resolveHighlightForPage(activeTtsSegment, page);
    const activeFontSize = stealthMode ? Math.max(13, fontSize - 2) : fontSize;
    const activeLinePx = Math.round(activeFontSize * lineHeight);

    return (
      <View
        key={key}
        style={[
          styles.pageCol,
          {
            width: singleColumnWidth,
            paddingHorizontal: stealthMode ? 10 : 28,
            paddingVertical: stealthMode ? 6 : 20,
          },
        ]}
      >
        {page.isFirstPageOfChapter && page.chapterTitle ? (
          <Text
            style={[
              styles.chapterHeading,
              {
                color: readerTheme.text,
                fontSize: activeFontSize + (stealthMode ? 2 : 5),
                lineHeight: Math.round((activeFontSize + 5) * 1.4),
                backgroundColor: highlight?.isTitle ? readerTheme.ttsHighlight : 'transparent',
              },
            ]}
          >
            {page.chapterTitle}
          </Text>
        ) : null}

        <View style={{ gap: page.paraGapPx }}>
          {page.blocks.map((block, bIdx) => {
            const fullSourceText =
              block.paraIndex >= 0 && paragraphs[block.paraIndex]
                ? paragraphs[block.paraIndex]
                : block.text;
            const isHighlighted =
              highlight && !highlight.isTitle && highlight.blockIndex === bIdx;
            const webCtxProps = {
              onContextMenu: (e: { preventDefault?: () => void }) => {
                e?.preventDefault?.();
                openPurifyModal(fullSourceText);
              },
            } as Record<string, unknown>;

            if (isHighlighted && highlight) {
              const before = block.text.slice(0, highlight.startOffset);
              const mid = block.text.slice(highlight.startOffset, highlight.endOffset);
              const after = block.text.slice(highlight.endOffset);
              return (
                <Pressable
                  key={bIdx}
                  delayLongPress={480}
                  onLongPress={() => openPurifyModal(fullSourceText)}
                  {...webCtxProps}
                >
                  <Text
                    selectable
                    style={[
                      styles.bodyText,
                      {
                        color: readerTheme.text,
                        fontSize: activeFontSize,
                        lineHeight: activeLinePx,
                      },
                    ]}
                  >
                    {before}
                    <Text style={{ backgroundColor: readerTheme.ttsHighlight }}>{mid}</Text>
                    {after}
                  </Text>
                </Pressable>
              );
            }
            return (
              <Pressable
                key={bIdx}
                delayLongPress={480}
                onLongPress={() => openPurifyModal(fullSourceText)}
                {...webCtxProps}
              >
                <Text
                  selectable
                  style={[
                    styles.bodyText,
                    {
                      color: readerTheme.text,
                      fontSize: activeFontSize,
                      lineHeight: activeLinePx,
                    },
                  ]}
                >
                  {block.text}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>
    );
  };

  const filteredChapters = useMemo(() => {
    const q = tocFilter.trim().toLowerCase();
    if (!q) return chapters;
    return chapters.filter((c) => c.title.toLowerCase().includes(q));
  }, [chapters, tocFilter]);

  const currentVoiceLabel = getAzureVoicePreset(edgeVoice).label;

  // Browser-only fallback minimal stealth UI (Electron uses dedicated frameless transparent stealthWindow)
  if (stealthMode && !getDesktopApi()) {
    return (
      <View style={[styles.stealthRoot, { backgroundColor: readerTheme.background }]}>
        <View style={styles.stealthBar}>
          <View style={{ flex: 1 }} />
          <Pressable
            onPress={() => void applyStealthMode(false)}
            style={styles.stealthIconBtn}
            accessibilityLabel="退出摸鱼模式"
          >
            <Ionicons name="close" size={16} color={readerTheme.subText} />
          </Pressable>
        </View>

        <View style={styles.stealthBody}>
          {loadingChapter ? (
            <ActivityIndicator size="small" color={readerTheme.accent} />
          ) : (
            renderPage(pages[clampedPageIndex], `stealth_${clampedPageIndex}`)
          )}
        </View>
      </View>
    );
  }

  return (
    <View style={[styles.root, { backgroundColor: readerTheme.background }]}>
      {/* Slim Desktop Reader Top Bar */}
      <View
        style={[
          styles.topBar,
          { backgroundColor: readerTheme.hudBackground, borderBottomColor: readerTheme.border },
        ]}
      >
        <View style={styles.topLeft}>
          <Pressable
            onPress={() => {
              stopTts();
              onBack();
            }}
            style={[styles.topBtn, { borderColor: readerTheme.border }]}
          >
            <Ionicons name="arrow-back" size={15} color={readerTheme.text} />
            <Text style={[styles.topBtnText, { color: readerTheme.text }]}>书架</Text>
          </Pressable>

          <View style={styles.bookTitleBox}>
            <Text style={[styles.bookTitle, { color: readerTheme.text }]} numberOfLines={1}>
              {book?.title ?? '加载中...'}
            </Text>
            <Text style={[styles.chapterSubtitle, { color: readerTheme.subText }]} numberOfLines={1}>
              {activeChapter?.title ?? ''} {book?.sourceName ? `· ${book.sourceName}` : ''}
            </Text>
          </View>

          {book && !book.inShelf && (
            <Pressable
              onPress={async () => {
                await addBookToShelf(book.id);
                setBook({ ...book, inShelf: true });
                onNotify(`已将《${book.title}》加入书架`);
              }}
              style={[styles.shelfAddBtn, { backgroundColor: readerTheme.accent }]}
            >
              <Text style={{ color: '#FFFFFF', fontSize: 12, fontWeight: '600' }}>+ 追书</Text>
            </Pressable>
          )}
        </View>

        {/* Center Typography & Layout Controls */}
        <View style={styles.topCenter}>
          <View style={[styles.segGroup, { borderColor: readerTheme.border }]}>
            {(
              [
                { id: 'single', label: '单栏' },
                { id: 'dual', label: '双页' },
                { id: 'scroll', label: '滚动' },
              ] as const
            ).map((m) => {
              const active = readMode === m.id;
              return (
                <Pressable
                  key={m.id}
                  onPress={() => setReadMode(m.id)}
                  style={[
                    styles.segItem,
                    active && { backgroundColor: readerTheme.accent },
                  ]}
                >
                  <Text
                    style={{
                      color: active ? '#FFFFFF' : readerTheme.subText,
                      fontSize: 12,
                      fontWeight: '600',
                    }}
                  >
                    {m.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <View style={[styles.segGroup, { borderColor: readerTheme.border }]}>
            <Pressable onPress={() => setFontSize(fontSize - 1)} style={styles.segItem}>
              <Text style={{ color: readerTheme.text, fontSize: 12, fontWeight: '700' }}>A-</Text>
            </Pressable>
            <Text style={{ color: readerTheme.subText, fontSize: 11, paddingHorizontal: 4 }}>
              {fontSize}
            </Text>
            <Pressable onPress={() => setFontSize(fontSize + 1)} style={styles.segItem}>
              <Text style={{ color: readerTheme.text, fontSize: 12, fontWeight: '700' }}>A+</Text>
            </Pressable>
          </View>

          <View style={styles.themeDots}>
            {READER_THEME_LIST.map((t) => (
              <Pressable
                key={t.id}
                onPress={() => setTheme(t.id)}
                style={[
                  styles.themeDot,
                  {
                    backgroundColor: t.background,
                    borderColor: themeId === t.id ? readerTheme.accent : readerTheme.border,
                    borderWidth: themeId === t.id ? 2 : 1,
                  },
                ]}
              />
            ))}
          </View>
        </View>

        {/* Right Utilities */}
        <View style={styles.topRight}>
          <Pressable
            onPress={toggleTts}
            style={[
              styles.topBtn,
              {
                borderColor: ttsStatus !== 'idle' ? readerTheme.accent : readerTheme.border,
                backgroundColor:
                  ttsStatus !== 'idle' ? readerTheme.ttsHighlight : 'transparent',
              },
            ]}
          >
            <Ionicons name="headset-outline" size={14} color={readerTheme.text} />
            <Text style={[styles.topBtnText, { color: readerTheme.text }]}>
              {ttsStatus === 'playing' ? '朗读中' : '听书'}
            </Text>
          </Pressable>

          {book?.origin === 'online' && (
            <Pressable
              onPress={() => void openSourceSwitcher()}
              style={[styles.topBtn, { borderColor: readerTheme.border }]}
            >
              <Ionicons name="swap-horizontal-outline" size={14} color={readerTheme.text} />
              <Text style={[styles.topBtnText, { color: readerTheme.text }]}>换源</Text>
            </Pressable>
          )}

          <Pressable
            onPress={() => void applyStealthMode(true)}
            style={[styles.topBtn, { borderColor: readerTheme.border }]}
          >
            <Ionicons name="browsers-outline" size={14} color={readerTheme.text} />
            <Text style={[styles.topBtnText, { color: readerTheme.text }]}>摸鱼小窗</Text>
          </Pressable>

          <Pressable
            onPress={() => setTocOpen((v) => !v)}
            style={[
              styles.topBtn,
              {
                borderColor: tocOpen ? readerTheme.accent : readerTheme.border,
                backgroundColor: tocOpen ? readerTheme.ttsHighlight : 'transparent',
              },
            ]}
          >
            <Ionicons name="list-outline" size={15} color={readerTheme.text} />
            <Text style={[styles.topBtnText, { color: readerTheme.text }]}>目录</Text>
          </Pressable>

          <Pressable
            onPress={() => setSettingsOpen((v) => !v)}
            style={[
              styles.topBtn,
              {
                borderColor: settingsOpen ? readerTheme.accent : readerTheme.border,
                backgroundColor: settingsOpen ? readerTheme.ttsHighlight : 'transparent',
              },
            ]}
          >
            <Ionicons name="settings-outline" size={15} color={readerTheme.text} />
            <Text style={[styles.topBtnText, { color: readerTheme.text }]}>设置</Text>
          </Pressable>
        </View>
      </View>

      {/* Main Content: Optional Docked TOC + Reading Stage */}
      <View style={styles.workspace}>
        {tocOpen && (
          <View
            style={[
              styles.tocPane,
              {
                backgroundColor: readerTheme.hudBackground,
                borderRightColor: readerTheme.border,
              },
            ]}
            // @ts-expect-error web data attribute for wheel detection
            dataSet={{ tocScroll: 'true' }}
          >
            <View style={[styles.tocHeader, { borderBottomColor: readerTheme.border }]}>
              <Text style={[styles.tocHeading, { color: readerTheme.text }]}>
                目录 ({chapters.length})
              </Text>
              <Pressable onPress={() => setTocOpen(false)}>
                <Ionicons name="close" size={16} color={readerTheme.subText} />
              </Pressable>
            </View>
            <View style={[styles.tocSearchBox, { borderBottomColor: readerTheme.border }]}>
              <TextInput
                value={tocFilter}
                onChangeText={setTocFilter}
                placeholder="筛选章节标题..."
                placeholderTextColor={readerTheme.subText}
                style={[styles.tocSearchInput, { color: readerTheme.text }]}
              />
            </View>
            <ScrollView style={{ flex: 1 }}>
              {filteredChapters.map((ch) => {
                const active = ch.chapterIndex === chapterIndex;
                return (
                  <Pressable
                    key={ch.id}
                    onPress={() => goToChapter(ch.chapterIndex, false)}
                    style={[
                      styles.tocRow,
                      active && { backgroundColor: readerTheme.ttsHighlight },
                    ]}
                  >
                    <Text
                      style={[
                        styles.tocRowText,
                        {
                          color: active ? readerTheme.accent : readerTheme.text,
                          fontWeight: active ? '700' : '400',
                        },
                      ]}
                      numberOfLines={1}
                    >
                      {ch.title}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          </View>
        )}

        {/* Reading Stage */}
        <View style={styles.stageWrap}>
          {loadingChapter ? (
            <View style={styles.centerState}>
              <ActivityIndicator size="large" color={readerTheme.accent} />
              <Text style={{ color: readerTheme.subText, fontSize: 13 }}>正在加载章节正文...</Text>
            </View>
          ) : chapterError ? (
            <View style={styles.centerState}>
              <Ionicons name="cloud-offline-outline" size={38} color={readerTheme.subText} />
              <Text style={{ color: readerTheme.text, fontSize: 14, fontWeight: '600' }}>
                {chapterError}
              </Text>
              <View style={{ flexDirection: 'row', gap: 10 }}>
                <Pressable
                  onPress={() => book && void loadChapter(book, chapters, chapterIndex)}
                  style={[styles.shelfAddBtn, { backgroundColor: readerTheme.accent, paddingHorizontal: 16, paddingVertical: 8 }]}
                >
                  <Text style={{ color: '#FFFFFF', fontSize: 13, fontWeight: '600' }}>重试</Text>
                </Pressable>
                {book?.origin === 'online' && (
                  <Pressable
                    onPress={() => void openSourceSwitcher()}
                    style={[styles.topBtn, { borderColor: readerTheme.border, paddingHorizontal: 16, paddingVertical: 8 }]}
                  >
                    <Text style={{ color: readerTheme.text, fontSize: 13, fontWeight: '600' }}>换源阅读</Text>
                  </Pressable>
                )}
              </View>
            </View>
          ) : readMode === 'scroll' ? (
            <ScrollView
              ref={scrollRef}
              style={{ flex: 1, backgroundColor: readerTheme.background }}
              contentContainerStyle={[
                styles.scrollStage,
                { backgroundColor: readerTheme.background },
              ]}
              showsVerticalScrollIndicator
              // @ts-expect-error web data attribute for crisp LCD scroll CSS
              dataSet={{ crispScroll: 'true' }}
            >
              <View
                style={[
                  styles.scrollColumn,
                  {
                    width: scrollColumnWidth,
                    backgroundColor: readerTheme.background,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.chapterHeading,
                    { color: readerTheme.text, fontSize: fontSize + 6, marginBottom: 20 },
                  ]}
                >
                  {activeChapter?.title}
                </Text>
                {paragraphs.map((p, idx) => {
                  const isSpoken =
                    activeTtsSegment && !activeTtsSegment.isTitle && activeTtsSegment.paraIndex === idx;
                  const webCtxProps = {
                    onContextMenu: (e: { preventDefault?: () => void }) => {
                      e?.preventDefault?.();
                      openPurifyModal(p);
                    },
                  } as Record<string, unknown>;
                  return (
                    <Pressable
                      key={idx}
                      delayLongPress={480}
                      onLongPress={() => openPurifyModal(p)}
                      {...webCtxProps}
                    >
                      <Text
                        selectable
                        style={[
                          styles.bodyText,
                          {
                            color: readerTheme.text,
                            fontSize,
                            lineHeight: Math.round(fontSize * lineHeight),
                            marginBottom: Math.round(fontSize * 0.72),
                            backgroundColor: isSpoken ? readerTheme.ttsHighlight : 'transparent',
                          },
                        ]}
                      >
                        {'　　'}
                        {p}
                      </Text>
                    </Pressable>
                  );
                })}

                <View style={[styles.scrollNavFooter, { borderTopColor: readerTheme.border }]}>
                  <Pressable
                    disabled={chapterIndex <= 0}
                    onPress={() => goToChapter(chapterIndex - 1, false)}
                    style={[
                      styles.navBtn,
                      { borderColor: readerTheme.border, opacity: chapterIndex <= 0 ? 0.4 : 1 },
                    ]}
                  >
                    <Text style={{ color: readerTheme.text, fontSize: 13, fontWeight: '600' }}>
                      ← 上一章
                    </Text>
                  </Pressable>
                  <Pressable
                    disabled={chapterIndex >= chapters.length - 1}
                    onPress={() => goToChapter(chapterIndex + 1, false)}
                    style={[
                      styles.navBtn,
                      {
                        backgroundColor: readerTheme.accent,
                        borderColor: readerTheme.accent,
                        opacity: chapterIndex >= chapters.length - 1 ? 0.4 : 1,
                      },
                    ]}
                  >
                    <Text style={{ color: '#FFFFFF', fontSize: 13, fontWeight: '600' }}>
                      下一章 →
                    </Text>
                  </Pressable>
                </View>
              </View>
            </ScrollView>
          ) : (
            <View style={styles.pagedStage}>
              {/* Left subtle arrow button */}
              <Pressable onPress={goPrevPage} style={styles.sideArrowBtn}>
                <Ionicons name="chevron-back" size={24} color={readerTheme.subText} />
              </Pressable>

              {/* Paper Spread */}
              <View
                style={[
                  styles.paperCard,
                  {
                    backgroundColor: readerTheme.background,
                    borderColor: readerTheme.border,
                    height: Math.max(300, stageHeight - 16),
                  },
                ]}
              >
                {renderPage(pages[spreadBase], `p_${spreadBase}`)}
                {effectiveDual && (
                  <>
                    <View style={[styles.bookSpine, { backgroundColor: readerTheme.border }]} />
                    {renderPage(pages[spreadBase + 1], `p_${spreadBase + 1}`)}
                  </>
                )}
              </View>

              {/* Right subtle arrow button */}
              <Pressable onPress={goNextPage} style={styles.sideArrowBtn}>
                <Ionicons name="chevron-forward" size={24} color={readerTheme.subText} />
              </Pressable>
            </View>
          )}

          {/* Slim Bottom Status Footer */}
          <View style={[styles.footerBar, { borderTopColor: readerTheme.border }]}>
            <Text style={[styles.footerText, { color: readerTheme.subText }]}>
              第 {chapterIndex + 1} / {Math.max(1, chapters.length)} 章 ·{' '}
              {readMode === 'scroll'
                ? '上下滚动模式'
                : effectiveDual
                  ? `第 ${spreadBase + 1}${spreadBase + 1 < pages.length ? `-${spreadBase + 2}` : ''} / ${pages.length} 页`
                  : `第 ${clampedPageIndex + 1} / ${pages.length} 页`}
            </Text>
            <Text style={[styles.footerText, { color: readerTheme.subText }]}>
              滚轮 / {formatShortcutForDisplay(shortcuts.prevPage)} {formatShortcutForDisplay(shortcuts.nextPage)} 翻页 · 右键/长按段落一键屏蔽垃圾 · {formatShortcutForDisplay(shortcuts.bossKey)} 老板键
            </Text>
          </View>
        </View>

        {/* Docked Right Reader Settings Drawer */}
        {settingsOpen && (
          <View
            style={[
              styles.settingsPane,
              {
                backgroundColor: readerTheme.hudBackground,
                borderLeftColor: readerTheme.border,
              },
            ]}
            // @ts-expect-error web data attribute for wheel detection
            dataSet={{ settingsScroll: 'true' }}
          >
            <View style={[styles.tocHeader, { borderBottomColor: readerTheme.border }]}>
              <Text style={[styles.tocHeading, { color: readerTheme.text }]}>阅读设置</Text>
              <Pressable onPress={() => setSettingsOpen(false)}>
                <Ionicons name="close" size={16} color={readerTheme.subText} />
              </Pressable>
            </View>

            <ScrollView contentContainerStyle={styles.settingsBody} showsVerticalScrollIndicator>
              {/* Layout Mode */}
              <View style={styles.settingBlock}>
                <Text style={[styles.settingLabel, { color: readerTheme.subText }]}>阅读布局</Text>
                <View style={styles.settingRowWrap}>
                  {(
                    [
                      { id: 'single', label: '单栏居中' },
                      { id: 'dual', label: '双页摊开' },
                      { id: 'scroll', label: '上下滚动' },
                    ] as const
                  ).map((m) => {
                    const active = readMode === m.id;
                    return (
                      <Pressable
                        key={m.id}
                        onPress={() => setReadMode(m.id)}
                        style={[
                          styles.settingPill,
                          {
                            backgroundColor: active ? readerTheme.accent : 'transparent',
                            borderColor: active ? readerTheme.accent : readerTheme.border,
                          },
                        ]}
                      >
                        <Text
                          style={{
                            color: active ? '#FFFFFF' : readerTheme.text,
                            fontSize: 12,
                            fontWeight: '600',
                          }}
                        >
                          {m.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>

              {/* Paper Theme */}
              <View style={styles.settingBlock}>
                <Text style={[styles.settingLabel, { color: readerTheme.subText }]}>纸张主题</Text>
                <View style={styles.settingRowWrap}>
                  {READER_THEME_LIST.map((t) => {
                    const active = themeId === t.id;
                    return (
                      <Pressable
                        key={t.id}
                        onPress={() => setTheme(t.id)}
                        style={[
                          styles.settingThemeBtn,
                          {
                            backgroundColor: t.background,
                            borderColor: active ? readerTheme.accent : readerTheme.border,
                            borderWidth: active ? 2 : 1,
                          },
                        ]}
                      >
                        <Text style={{ color: t.text, fontSize: 12, fontWeight: '700' }}>
                          {t.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>

              {/* Font Size */}
              <View style={styles.settingBlock}>
                <View style={styles.settingRowBetween}>
                  <Text style={[styles.settingLabel, { color: readerTheme.subText }]}>
                    字号：{fontSize}px
                  </Text>
                  <View style={{ flexDirection: 'row', gap: 6 }}>
                    <Pressable
                      onPress={() => setFontSize(fontSize - 1)}
                      style={[styles.settingPill, { borderColor: readerTheme.border }]}
                    >
                      <Text style={{ color: readerTheme.text, fontSize: 12, fontWeight: '700' }}>A-</Text>
                    </Pressable>
                    <Pressable
                      onPress={() => setFontSize(fontSize + 1)}
                      style={[styles.settingPill, { borderColor: readerTheme.border }]}
                    >
                      <Text style={{ color: readerTheme.text, fontSize: 12, fontWeight: '700' }}>A+</Text>
                    </Pressable>
                  </View>
                </View>
                <View style={styles.settingRowWrap}>
                  {[15, 17, 19, 21, 24].map((sz) => {
                    const active = fontSize === sz;
                    return (
                      <Pressable
                        key={sz}
                        onPress={() => setFontSize(sz)}
                        style={[
                          styles.settingPill,
                          {
                            backgroundColor: active ? readerTheme.accent : 'transparent',
                            borderColor: active ? readerTheme.accent : readerTheme.border,
                          },
                        ]}
                      >
                        <Text
                          style={{
                            color: active ? '#FFFFFF' : readerTheme.text,
                            fontSize: 11,
                            fontWeight: '600',
                          }}
                        >
                          {sz}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>

              {/* Line Height */}
              <View style={styles.settingBlock}>
                <View style={styles.settingRowBetween}>
                  <Text style={[styles.settingLabel, { color: readerTheme.subText }]}>
                    行距：{lineHeight.toFixed(2)}x
                  </Text>
                  <View style={{ flexDirection: 'row', gap: 6 }}>
                    <Pressable
                      onPress={() => setLineHeight(lineHeight - 0.1)}
                      style={[styles.settingPill, { borderColor: readerTheme.border }]}
                    >
                      <Text style={{ color: readerTheme.text, fontSize: 11, fontWeight: '600' }}>紧凑</Text>
                    </Pressable>
                    <Pressable
                      onPress={() => setLineHeight(lineHeight + 0.1)}
                      style={[styles.settingPill, { borderColor: readerTheme.border }]}
                    >
                      <Text style={{ color: readerTheme.text, fontSize: 11, fontWeight: '600' }}>舒展</Text>
                    </Pressable>
                  </View>
                </View>
                <View style={styles.settingRowWrap}>
                  {[1.5, 1.75, 2.0, 2.2].map((lh) => {
                    const active = Math.abs(lineHeight - lh) < 0.04;
                    return (
                      <Pressable
                        key={lh}
                        onPress={() => setLineHeight(lh)}
                        style={[
                          styles.settingPill,
                          {
                            backgroundColor: active ? readerTheme.accent : 'transparent',
                            borderColor: active ? readerTheme.accent : readerTheme.border,
                          },
                        ]}
                      >
                        <Text
                          style={{
                            color: active ? '#FFFFFF' : readerTheme.text,
                            fontSize: 11,
                            fontWeight: '600',
                          }}
                        >
                          {lh.toFixed(2)}x
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>

              {/* TTS Voice & Rate Quick Switch */}
              <View style={[styles.settingBlock, { borderTopWidth: 1, borderTopColor: readerTheme.border, paddingTop: 12 }]}>
                <Text style={[styles.settingLabel, { color: readerTheme.subText }]}>
                  听书音色（点选即生效）
                </Text>
                <View style={styles.settingRowWrap}>
                  {AZURE_VOICE_PRESETS.map((v) => {
                    const active = edgeVoice === v.id;
                    return (
                      <Pressable
                        key={v.id}
                        onPress={() => {
                          setEdgeVoice(v.id);
                          if (ttsStatus !== 'idle') {
                            clearEdgePlaybackQueue();
                            const restartIdx = Math.max(0, ttsSegIndex);
                            const sessionId = ++ttsSessionRef.current;
                            void speakSegmentAt(restartIdx, sessionId, { voice: v.id });
                          }
                          onNotify(`已选择音色：${v.label}`);
                        }}
                        style={[
                          styles.settingPill,
                          {
                            backgroundColor: active ? readerTheme.accent : 'transparent',
                            borderColor: active ? readerTheme.accent : readerTheme.border,
                          },
                        ]}
                      >
                        <Text
                          style={{
                            color: active ? '#FFFFFF' : readerTheme.text,
                            fontSize: 11,
                            fontWeight: '600',
                          }}
                        >
                          {v.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
                <Text style={[styles.settingLabel, { color: readerTheme.subText, marginTop: 4 }]}>
                  听书语速：{ttsRate.toFixed(1)}x
                </Text>
                <View style={styles.settingRowWrap}>
                  {TTS_RATES.map((r) => {
                    const active = Math.abs(ttsRate - r) < 0.05;
                    return (
                      <Pressable
                        key={r}
                        onPress={() => {
                          setTtsRate(r);
                          if (ttsStatus !== 'idle') {
                            clearEdgePlaybackQueue();
                            const restartIdx = Math.max(0, ttsSegIndex);
                            const sessionId = ++ttsSessionRef.current;
                            void speakSegmentAt(restartIdx, sessionId, { rate: r });
                          }
                        }}
                        style={[
                          styles.settingPill,
                          {
                            backgroundColor: active ? readerTheme.accent : 'transparent',
                            borderColor: active ? readerTheme.accent : readerTheme.border,
                          },
                        ]}
                      >
                        <Text
                          style={{
                            color: active ? '#FFFFFF' : readerTheme.text,
                            fontSize: 11,
                            fontWeight: '600',
                          }}
                        >
                          {r.toFixed(1)}x
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>

              {/* Stealth Floating Window Preferences */}
              <View style={[styles.settingBlock, { borderTopWidth: 1, borderTopColor: readerTheme.border, paddingTop: 12 }]}>
                <Text style={[styles.settingLabel, { color: readerTheme.subText }]}>
                  摸鱼小窗 · 鼠标移出效果
                </Text>
                <View style={styles.settingRowWrap}>
                  {(
                    [
                      { id: 'keep', label: '不淡化' },
                      { id: 'fade', label: '淡化' },
                      { id: 'ghost', label: '极淡' },
                      { id: 'hide', label: '完全隐藏' },
                    ] as const
                  ).map((opt) => {
                    const active = stealthLeaveMode === opt.id;
                    return (
                      <Pressable
                        key={opt.id}
                        onPress={() => setStealthLeaveMode(opt.id)}
                        style={[
                          styles.settingPill,
                          {
                            backgroundColor: active ? readerTheme.accent : 'transparent',
                            borderColor: active ? readerTheme.accent : readerTheme.border,
                          },
                        ]}
                      >
                        <Text
                          style={{
                            color: active ? '#FFFFFF' : readerTheme.text,
                            fontSize: 11,
                            fontWeight: '600',
                          }}
                        >
                          {opt.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>

                <Text style={[styles.settingLabel, { color: readerTheme.subText, marginTop: 4 }]}>
                  摸鱼小窗 · 文字颜色
                </Text>
                <View style={styles.settingRowWrap}>
                  {(
                    [
                      { id: 'auto', label: '跟随主题' },
                      { id: 'dark', label: '深色字' },
                      { id: 'light', label: '浅色字' },
                    ] as const
                  ).map((opt) => {
                    const active = stealthInkMode === opt.id;
                    return (
                      <Pressable
                        key={opt.id}
                        onPress={() => setStealthInkMode(opt.id)}
                        style={[
                          styles.settingPill,
                          {
                            backgroundColor: active ? readerTheme.accent : 'transparent',
                            borderColor: active ? readerTheme.accent : readerTheme.border,
                          },
                        ]}
                      >
                        <Text
                          style={{
                            color: active ? '#FFFFFF' : readerTheme.text,
                            fontSize: 11,
                            fontWeight: '600',
                          }}
                        >
                          {opt.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>

                <Text style={[styles.settingLabel, { color: readerTheme.subText, marginTop: 4 }]}>
                  摸鱼小窗 · 任务栏图标伪装
                </Text>
                <View style={styles.settingRowWrap}>
                  {(
                    [
                      { id: 'excel', label: 'Excel' },
                      { id: 'word', label: 'Word' },
                      { id: 'vscode', label: 'VS Code' },
                    ] as const
                  ).map((opt) => {
                    const active = stealthDisguise === opt.id;
                    return (
                      <Pressable
                        key={opt.id}
                        onPress={() => setStealthDisguise(opt.id)}
                        style={[
                          styles.settingPill,
                          {
                            backgroundColor: active ? readerTheme.accent : 'transparent',
                            borderColor: active ? readerTheme.accent : readerTheme.border,
                          },
                        ]}
                      >
                        <Text
                          style={{
                            color: active ? '#FFFFFF' : readerTheme.text,
                            fontSize: 11,
                            fontWeight: '600',
                          }}
                        >
                          {opt.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>

              {/* Inline Shortcut Customization */}
              <View style={[styles.settingBlock, { borderTopWidth: 1, borderTopColor: readerTheme.border, paddingTop: 12 }]}>
                <Text style={[styles.settingLabel, { color: readerTheme.subText }]}>快捷键设置</Text>
                <DesktopShortcutEditor
                  compact
                  colors={{
                    text: readerTheme.text,
                    subText: readerTheme.subText,
                    border: readerTheme.border,
                    cardBg: readerTheme.background,
                    subCardBg: readerTheme.isDark ? '#20242E' : 'rgba(0,0,0,0.04)',
                    accent: readerTheme.accent,
                    accentSoft: readerTheme.ttsHighlight,
                    danger: palette.danger,
                  }}
                  onNotify={onNotify}
                  onRecordingChange={(rec) => {
                    shortcutRecordingRef.current = rec;
                  }}
                />
              </View>

              {onOpenSettings && (
                <Pressable
                  onPress={() => {
                    stopTts();
                    onOpenSettings();
                  }}
                  style={[styles.fullSettingsBtn, { borderColor: readerTheme.border }]}
                >
                  <Ionicons name="folder-open-outline" size={14} color={readerTheme.accent} />
                  <Text style={{ color: readerTheme.text, fontSize: 12, fontWeight: '600' }}>
                    存储位置与更多全局设置
                  </Text>
                </Pressable>
              )}
            </ScrollView>
          </View>
        )}
      </View>

      {/* Floating Edge TTS Audio Player + Voice/Speed Picker Popover */}
      {ttsStatus !== 'idle' && (
        <View style={styles.ttsDockWrap}>
          {ttsPanelOpen && (
            <View
              style={[
                styles.ttsPopover,
                { backgroundColor: palette.cardBg, borderColor: palette.border },
              ]}
            >
              <View style={[styles.ttsPopoverHeader, { borderBottomColor: palette.border }]}>
                <Text style={{ color: palette.text, fontSize: 13, fontWeight: '700' }}>
                  选择 Edge 听书音色与语速
                </Text>
                <Pressable onPress={() => setTtsPanelOpen(false)}>
                  <Ionicons name="close" size={16} color={palette.subText} />
                </Pressable>
              </View>

              <View style={styles.ttsVoiceGrid}>
                {AZURE_VOICE_PRESETS.map((v) => {
                  const active = edgeVoice === v.id;
                  return (
                    <Pressable
                      key={v.id}
                      onPress={() => {
                        setEdgeVoice(v.id);
                        clearEdgePlaybackQueue();
                        const restartIdx = Math.max(0, ttsSegIndex);
                        const sessionId = ++ttsSessionRef.current;
                        void speakSegmentAt(restartIdx, sessionId, { voice: v.id });
                        onNotify(`已切换音色：${v.label}`);
                      }}
                      style={[
                        styles.ttsVoiceCard,
                        {
                          backgroundColor: active ? palette.accentSoft : palette.subCardBg,
                          borderColor: active ? palette.accent : palette.border,
                        },
                      ]}
                    >
                      <View style={styles.ttsVoiceTitleRow}>
                        <Text
                          style={{
                            color: active ? palette.accent : palette.text,
                            fontSize: 13,
                            fontWeight: '700',
                          }}
                        >
                          {v.label}
                        </Text>
                        <Text
                          style={{
                            color: palette.subText,
                            fontSize: 10,
                            paddingHorizontal: 5,
                            paddingVertical: 1,
                            borderRadius: 4,
                            backgroundColor: palette.cardBg,
                          }}
                        >
                          {v.gender === 'female' ? '女声' : '男声'}
                        </Text>
                      </View>
                      <Text style={{ color: palette.subText, fontSize: 11 }} numberOfLines={1}>
                        {v.desc}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              <View style={[styles.ttsRateSection, { borderTopColor: palette.border }]}>
                <Text style={{ color: palette.subText, fontSize: 11, fontWeight: '600' }}>
                  语速
                </Text>
                <View style={styles.ttsRateRow}>
                  {TTS_RATES.map((r) => {
                    const active = Math.abs(ttsRate - r) < 0.05;
                    return (
                      <Pressable
                        key={r}
                        onPress={() => {
                          setTtsRate(r);
                          clearEdgePlaybackQueue();
                          const restartIdx = Math.max(0, ttsSegIndex);
                          const sessionId = ++ttsSessionRef.current;
                          void speakSegmentAt(restartIdx, sessionId, { rate: r });
                        }}
                        style={[
                          styles.ttsRatePill,
                          {
                            backgroundColor: active ? palette.accent : palette.subCardBg,
                            borderColor: active ? palette.accent : palette.border,
                          },
                        ]}
                      >
                        <Text
                          style={{
                            color: active ? '#FFFFFF' : palette.text,
                            fontSize: 11,
                            fontWeight: '700',
                          }}
                        >
                          {r.toFixed(1)}x
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            </View>
          )}

          <View
            style={[
              styles.ttsFloat,
              { backgroundColor: palette.cardBg, borderColor: palette.border },
            ]}
          >
            <View style={styles.ttsFloatLeft}>
              <Ionicons name="headset" size={16} color={palette.accent} />
              <View>
                <Text style={{ color: palette.text, fontSize: 12, fontWeight: '700' }}>
                  Edge 听书 · {currentVoiceLabel}
                </Text>
                <Text style={{ color: palette.subText, fontSize: 11 }}>
                  {ttsStatus === 'loading'
                    ? '合成中...'
                    : ttsStatus === 'paused'
                      ? '已暂停'
                      : `第 ${ttsSegIndex + 1} / ${ttsSegments.length} 句 · ${ttsRate.toFixed(1)}x`}
                </Text>
              </View>
            </View>

            <View style={styles.ttsFloatControls}>
              <Pressable
                onPress={() => setTtsPanelOpen((v) => !v)}
                style={[
                  styles.ttsMiniBtn,
                  {
                    backgroundColor: ttsPanelOpen ? palette.accentSoft : palette.subCardBg,
                    borderWidth: 1,
                    borderColor: ttsPanelOpen ? palette.accent : palette.border,
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 4,
                  },
                ]}
              >
                <Text
                  style={{
                    color: ttsPanelOpen ? palette.accent : palette.text,
                    fontSize: 11,
                    fontWeight: '700',
                  }}
                >
                  {currentVoiceLabel} · {ttsRate.toFixed(1)}x
                </Text>
                <Ionicons
                  name={ttsPanelOpen ? 'chevron-down' : 'chevron-up'}
                  size={12}
                  color={ttsPanelOpen ? palette.accent : palette.subText}
                />
              </Pressable>

              <Pressable
                onPress={() => {
                  clearEdgePlaybackQueue();
                  const prevIdx = Math.max(0, ttsSegIndex - 1);
                  const sessionId = ++ttsSessionRef.current;
                  void speakSegmentAt(prevIdx, sessionId);
                }}
                style={[styles.ttsStepBtn, { backgroundColor: palette.subCardBg }]}
              >
                <Ionicons name="play-skip-back" size={13} color={palette.text} />
              </Pressable>

              <Pressable
                onPress={toggleTts}
                style={[styles.ttsPlayBtn, { backgroundColor: palette.accent }]}
              >
                <Ionicons
                  name={ttsStatus === 'playing' ? 'pause' : 'play'}
                  size={15}
                  color="#FFFFFF"
                />
              </Pressable>

              <Pressable
                onPress={() => {
                  clearEdgePlaybackQueue();
                  const nextIdx = Math.min(ttsSegments.length - 1, ttsSegIndex + 1);
                  const sessionId = ++ttsSessionRef.current;
                  void speakSegmentAt(nextIdx, sessionId);
                }}
                style={[styles.ttsStepBtn, { backgroundColor: palette.subCardBg }]}
              >
                <Ionicons name="play-skip-forward" size={13} color={palette.text} />
              </Pressable>

              <Pressable onPress={stopTts} style={styles.ttsCloseBtn}>
                <Ionicons name="close" size={16} color={palette.subText} />
              </Pressable>
            </View>
          </View>
        </View>
      )}

      {/* One-Click Smart Purify Modal (Long-Press or Right-Click any paragraph) */}
      <Modal
        visible={purifySample !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setPurifySample(null)}
      >
        <Pressable style={styles.modalOverlay} onPress={() => setPurifySample(null)}>
          <Pressable
            onPress={(e) => e.stopPropagation()}
            style={[
              styles.modalCard,
              { backgroundColor: palette.cardBg, borderColor: palette.border },
            ]}
          >
            <View style={styles.modalHeader}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Ionicons name="sparkles-outline" size={18} color={palette.accent} />
                <Text style={[styles.modalTitle, { color: palette.text }]}>
                  一键智能屏蔽类似内容
                </Text>
              </View>
              <Pressable onPress={() => setPurifySample(null)}>
                <Ionicons name="close" size={20} color={palette.subText} />
              </Pressable>
            </View>

            <Text style={{ color: palette.subText, fontSize: 12, lineHeight: 18 }}>
              无需手写正则！已自动捕获当前段落，你也可以删减为只需要屏蔽的关键片段：
            </Text>

            <TextInput
              value={purifySample ?? ''}
              onChangeText={setPurifySample}
              multiline
              style={[
                styles.purifyInput,
                {
                  backgroundColor: palette.subCardBg,
                  borderColor: palette.border,
                  color: palette.text,
                },
              ]}
            />

            <View style={{ gap: 8 }}>
              {(
                [
                  {
                    id: 'similar',
                    title: '智能屏蔽类似句子（推荐）',
                    desc: '自动把数字、章号、网址与邮箱泛化为正则（如「第 1 / 73 章」自动屏蔽所有章号）',
                  },
                  {
                    id: 'tail_cutoff',
                    title: '从本句起到章末全部清除',
                    desc: '专治网页底部一整块翻页条、版权声明、网页阅读设置浮层，按一句清一整坨',
                  },
                  {
                    id: 'exact',
                    title: '仅精准屏蔽这一句',
                    desc: '只移除完全相同的字面文本，绝不影响其他句子',
                  },
                ] as const
              ).map((opt) => {
                const active = purifyMode === opt.id;
                return (
                  <Pressable
                    key={opt.id}
                    onPress={() => setPurifyMode(opt.id)}
                    style={[
                      styles.purifyModeCard,
                      {
                        backgroundColor: active ? palette.accentSoft : palette.subCardBg,
                        borderColor: active ? palette.accent : palette.border,
                      },
                    ]}
                  >
                    <Text
                      style={{
                        color: active ? palette.accent : palette.text,
                        fontSize: 13,
                        fontWeight: '700',
                      }}
                    >
                      {opt.title}
                    </Text>
                    <Text style={{ color: palette.subText, fontSize: 11, marginTop: 2 }}>
                      {opt.desc}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            <View style={styles.purifyMetaRow}>
              <View style={{ flexDirection: 'row', gap: 6 }}>
                {(
                  [
                    { id: 'global', label: '全部书籍生效' },
                    { id: 'book', label: '仅本书生效' },
                  ] as const
                ).map((sc) => {
                  const active = purifyScope === sc.id;
                  return (
                    <Pressable
                      key={sc.id}
                      onPress={() => setPurifyScope(sc.id)}
                      style={[
                        styles.settingPill,
                        {
                          backgroundColor: active ? palette.accent : palette.subCardBg,
                          borderColor: active ? palette.accent : palette.border,
                        },
                      ]}
                    >
                      <Text
                        style={{
                          color: active ? '#FFFFFF' : palette.text,
                          fontSize: 11,
                          fontWeight: '600',
                        }}
                      >
                        {sc.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              <Pressable onPress={() => setShowPurifyRegex((v) => !v)}>
                <Text style={{ color: palette.accent, fontSize: 11, fontWeight: '600' }}>
                  {showPurifyRegex ? '隐藏自动生成的正则' : '查看生成的正则'}
                </Text>
              </Pressable>
            </View>

            {purifyPreview && (
              <View
                style={[
                  styles.purifyPreviewBox,
                  { backgroundColor: palette.subCardBg, borderColor: palette.border },
                ]}
              >
                <Text style={{ color: palette.text, fontSize: 12, fontWeight: '600' }}>
                  本章实时预览：预计清除{' '}
                  <Text style={{ color: palette.accent }}>{purifyPreview.matchCount}</Text> 处（约{' '}
                  {purifyPreview.removedChars} 字）
                </Text>
                {showPurifyRegex && (
                  <Text
                    style={{
                      color: palette.subText,
                      fontSize: 11,
                      fontFamily: 'Consolas, monospace',
                      marginTop: 4,
                    }}
                    selectable
                  >
                    {purifyPreview.pattern}
                  </Text>
                )}
              </View>
            )}

            <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 10 }}>
              <Pressable
                onPress={() => setPurifySample(null)}
                style={[
                  styles.topBtn,
                  { borderColor: palette.border, paddingHorizontal: 14, paddingVertical: 8 },
                ]}
              >
                <Text style={{ color: palette.text, fontSize: 13, fontWeight: '600' }}>取消</Text>
              </Pressable>
              <Pressable
                disabled={!purifySample?.trim()}
                onPress={() => void handleConfirmSmartPurify()}
                style={[
                  styles.shelfAddBtn,
                  {
                    backgroundColor: palette.accent,
                    paddingHorizontal: 16,
                    paddingVertical: 8,
                    opacity: purifySample?.trim() ? 1 : 0.45,
                  },
                ]}
              >
                <Text style={{ color: '#FFFFFF', fontSize: 13, fontWeight: '600' }}>
                  确认屏蔽并立即净化
                </Text>
              </Pressable>
            </View>
          </Pressable>
        </Pressable>
      </Modal>

      {/* Centered Source Switcher Modal */}
      <Modal
        visible={switchModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setSwitchModalOpen(false)}
      >
        <Pressable style={styles.modalOverlay} onPress={() => setSwitchModalOpen(false)}>
          <Pressable
            onPress={(e) => e.stopPropagation()}
            style={[
              styles.modalCard,
              { backgroundColor: palette.cardBg, borderColor: palette.border },
            ]}
          >
            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, { color: palette.text }]}>
                更换书源 · 《{book?.title}》
              </Text>
              <Pressable onPress={() => setSwitchModalOpen(false)}>
                <Ionicons name="close" size={20} color={palette.subText} />
              </Pressable>
            </View>

            {switchLoading ? (
              <View style={styles.modalCenter}>
                <ActivityIndicator size="small" color={palette.accent} />
                <Text style={{ color: palette.subText, fontSize: 13 }}>正在全网聚合测速搜索可用源...</Text>
              </View>
            ) : switchCandidates.length === 0 ? (
              <View style={styles.modalCenter}>
                <Text style={{ color: palette.subText, fontSize: 13 }}>暂未搜到其他可用书源</Text>
              </View>
            ) : (
              <ScrollView style={{ maxHeight: 400 }}>
                {switchCandidates.map((cand) => {
                  const isCurrent = cand.sourceId === book?.sourceId;
                  const applying = switchApplying === cand.sourceId;
                  return (
                    <Pressable
                      key={`${cand.sourceId}_${cand.bookUrl}`}
                      disabled={Boolean(switchApplying)}
                      onPress={() => void handleApplySwitchSource(cand)}
                      style={[
                        styles.candRow,
                        {
                          backgroundColor: isCurrent ? palette.accentSoft : palette.subCardBg,
                          borderColor: isCurrent ? palette.accent : palette.border,
                        },
                      ]}
                    >
                      <View style={{ flex: 1 }}>
                        <Text style={{ color: palette.text, fontSize: 13, fontWeight: '700' }}>
                          {cand.sourceName} {isCurrent ? '（当前）' : ''}
                        </Text>
                        <Text style={{ color: palette.subText, fontSize: 11, marginTop: 2 }} numberOfLines={1}>
                          {cand.latestChapter || cand.author}
                        </Text>
                      </View>
                      <Text style={{ color: palette.success, fontSize: 12, fontWeight: '600' }}>
                        {cand.latencyMs ? `${cand.latencyMs}ms` : ''}
                      </Text>
                      {applying && <ActivityIndicator size="small" color={palette.accent} />}
                    </Pressable>
                  );
                })}
              </ScrollView>
            )}
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  topBar: {
    height: 50,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    borderBottomWidth: 1,
    gap: 12,
  },
  topLeft: { flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1, minWidth: 0 },
  topCenter: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  topRight: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  topBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 7,
    borderWidth: 1,
  },
  topBtnText: { fontSize: 12, fontWeight: '600' },
  bookTitleBox: { flex: 1, minWidth: 0 },
  bookTitle: { fontSize: 14, fontWeight: '700' },
  chapterSubtitle: { fontSize: 11 },
  shelfAddBtn: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 7 },
  segGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 7,
    overflow: 'hidden',
  },
  segItem: { paddingHorizontal: 9, paddingVertical: 5 },
  themeDots: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  themeDot: { width: 18, height: 18, borderRadius: 9 },
  workspace: { flex: 1, flexDirection: 'row', minHeight: 0 },
  tocPane: { width: 270, borderRightWidth: 1 },
  tocHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderBottomWidth: 1,
  },
  tocHeading: { fontSize: 13, fontWeight: '700' },
  tocSearchBox: { paddingHorizontal: 12, paddingVertical: 8, borderBottomWidth: 1 },
  tocSearchInput: { fontSize: 12, height: 28, outlineStyle: 'none' as never },
  tocRow: { paddingHorizontal: 14, paddingVertical: 9 },
  tocRowText: { fontSize: 12 },
  settingsPane: { width: 330, borderLeftWidth: 1 },
  settingsBody: { padding: 14, gap: 14 },
  settingBlock: { gap: 8 },
  settingLabel: { fontSize: 12, fontWeight: '700' },
  settingRowBetween: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  settingRowWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  settingPill: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 7,
    borderWidth: 1,
  },
  settingThemeBtn: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 8,
    minWidth: 68,
    alignItems: 'center',
  },
  fullSettingsBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 9,
    borderRadius: 9,
    borderWidth: 1,
    marginTop: 4,
  },
  stageWrap: { flex: 1, minWidth: 0 },
  centerState: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 },
  pagedStage: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  sideArrowBtn: {
    width: 38,
    height: 72,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 10,
  },
  paperCard: {
    flexDirection: 'row',
    borderRadius: 12,
    borderWidth: 1,
    overflow: 'hidden',
  },
  bookSpine: { width: 1, marginVertical: 20, opacity: 0.7 },
  pageCol: { overflow: 'hidden' },
  chapterHeading: {
    fontWeight: '700',
    fontFamily: DESKTOP_READER_FONT,
    marginBottom: 14,
  },
  bodyText: {
    fontFamily: DESKTOP_READER_FONT,
    textAlign: 'justify',
  },
  scrollStage: { paddingVertical: 32, paddingHorizontal: 24, alignItems: 'center' },
  scrollColumn: { width: '100%', maxWidth: 740 },
  scrollNavFooter: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: 28,
    paddingTop: 20,
    borderTopWidth: 1,
  },
  navBtn: {
    paddingHorizontal: 18,
    paddingVertical: 9,
    borderRadius: 9,
    borderWidth: 1,
  },
  footerBar: {
    height: 30,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    borderTopWidth: 1,
  },
  footerText: { fontSize: 11 },
  ttsDockWrap: {
    position: 'absolute',
    right: 22,
    bottom: 42,
    alignItems: 'flex-end',
    gap: 10,
  },
  ttsPopover: {
    width: 416,
    borderRadius: 14,
    borderWidth: 1,
    padding: 14,
    gap: 12,
  },
  ttsPopoverHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingBottom: 8,
    borderBottomWidth: 1,
  },
  ttsVoiceGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  ttsVoiceCard: {
    width: '48.5%',
    borderWidth: 1,
    borderRadius: 10,
    padding: 9,
    gap: 3,
  },
  ttsVoiceTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  ttsRateSection: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: 10,
    borderTopWidth: 1,
    gap: 8,
  },
  ttsRateRow: {
    flexDirection: 'row',
    gap: 6,
    flexWrap: 'wrap',
  },
  ttsRatePill: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 7,
    borderWidth: 1,
  },
  ttsFloat: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 14,
    borderWidth: 1,
  },
  ttsFloatLeft: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  ttsFloatControls: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  ttsMiniBtn: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 7 },
  ttsStepBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ttsPlayBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ttsCloseBtn: { padding: 4 },
  stealthRoot: { flex: 1 },
  stealthBar: {
    height: 30,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 10,
    borderBottomWidth: 1,
    gap: 8,
  },
  stealthTitle: { flex: 1, fontSize: 11 },
  stealthActions: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  stealthPill: { paddingHorizontal: 5, paddingVertical: 1, borderRadius: 4, borderWidth: 1 },
  stealthIconBtn: { padding: 3 },
  stealthRestoreBtn: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 5 },
  stealthBody: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.55)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  modalCard: {
    width: '100%',
    maxWidth: 540,
    borderRadius: 14,
    borderWidth: 1,
    padding: 20,
    gap: 14,
  },
  modalHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  modalTitle: { fontSize: 16, fontWeight: '700' },
  modalCenter: { paddingVertical: 32, alignItems: 'center', gap: 10 },
  candRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 12,
    borderRadius: 10,
    borderWidth: 1,
    marginBottom: 8,
  },
  purifyInput: {
    borderWidth: 1,
    borderRadius: 9,
    padding: 10,
    minHeight: 62,
    maxHeight: 110,
    fontSize: 12,
    textAlignVertical: 'top',
    outlineStyle: 'none' as never,
  },
  purifyModeCard: {
    borderWidth: 1,
    borderRadius: 10,
    padding: 10,
  },
  purifyMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  purifyPreviewBox: {
    borderWidth: 1,
    borderRadius: 9,
    padding: 10,
  },
});
