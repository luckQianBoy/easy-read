import { Ionicons } from '@expo/vector-icons';
import React, { type ComponentRef, useCallback, useEffect, useMemo, useRef, useState } from 'react';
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

import { getBookById, getChaptersByBookId } from '@/db/database';
import {
  formatShortcutForDisplay,
  matchesShortcut,
  useDesktopShortcutsStore,
} from '@/desktop/desktopShortcuts';
import { DesktopShortcutEditor } from '@/desktop/DesktopShortcutEditor';
import type { DesktopPalette } from '@/desktop/desktopTheme';
import { ensureChapterCached } from '@/engine/chapterCacheManager';
import { findSourceSwitchChapterIndex } from '@/engine/chapterMatcher';
import { mergeHeadersCaseInsensitive, parseSourceHeaders } from '@/engine/httpClient';
import type { SearchBookCandidate } from '@/engine/legadoTypes';
import {
  fetchBookInfoAndToc,
  parseComicImageHeaders,
  parseComicImages,
  parseRawLegadoSource,
  searchAllSources,
} from '@/engine/sourceRunner';
import { useLibraryStore } from '@/store/useLibraryStore';
import { useReaderStore } from '@/store/useReaderStore';
import type { Book, BookSourceRecord, Chapter, ComicReadMode } from '@/types/models';
import {
  buildComicSpreadGroups,
  findSpreadIndexForPage,
  formatSpreadPageLabel,
  isComicRtlMode,
  isWideSpreadAspectRatio,
} from '@/utils/comicLayout';
import { getDesktopApi, registerDesktopImageHeaders } from '@/utils/desktopBridge';

const WEBTOON_WIDTH_PRESETS = [60, 75, 90, 100];
const ZOOM_PRESETS = [0.85, 1.0, 1.2];

function normalizeTitleLoose(t: string): string {
  return t.replace(/[\s\u3000《》【】()（）·:：\-_.,，。！？!?'"]/g, '').toLowerCase();
}

export interface DesktopComicReaderProps {
  bookId: string;
  palette: DesktopPalette;
  onBack: () => void;
  onOpenSettings?: () => void;
  onNotify: (message: string) => void;
}

export function DesktopComicReader({
  bookId,
  palette,
  onBack,
  onOpenSettings,
  onNotify,
}: DesktopComicReaderProps) {
  const { width, height } = useWindowDimensions();

  const sources = useLibraryStore((s) => s.sources);
  const saveProgress = useLibraryStore((s) => s.saveProgress);
  const markBookOpened = useLibraryStore((s) => s.markBookOpened);
  const addBookToShelf = useLibraryStore((s) => s.addBookToShelf);
  const switchBookSource = useLibraryStore((s) => s.switchBookSource);

  const comicReadMode = useReaderStore((s) => s.comicReadMode);
  const setComicReadMode = useReaderStore((s) => s.setComicReadMode);
  const webtoonWidthPct = useReaderStore((s) => s.comicWebtoonWidthPct);
  const setWebtoonWidthPct = useReaderStore((s) => s.setComicWebtoonWidthPct);
  const webtoonGap = useReaderStore((s) => s.comicWebtoonGap);
  const setWebtoonGap = useReaderStore((s) => s.setComicWebtoonGap);
  const coverStandalone = useReaderStore((s) => s.comicCoverStandalone);
  const setCoverStandalone = useReaderStore((s) => s.setComicCoverStandalone);
  const shortcuts = useDesktopShortcutsStore((s) => s.shortcuts);

  const [book, setBook] = useState<Book | null>(null);
  const [chapters, setChapters] = useState<Chapter[]>([]);
  const [chapterIndex, setChapterIndex] = useState(0);
  const [pageIndex, setPageIndex] = useState(0);
  const [imageUrls, setImageUrls] = useState<string[]>([]);
  const [wideIndexes, setWideIndexes] = useState<Set<number>>(() => new Set());
  const [loadingEpisode, setLoadingEpisode] = useState(true);
  const [episodeError, setEpisodeError] = useState<string | null>(null);

  const [tocOpen, setTocOpen] = useState(false);
  const [tocFilter, setTocFilter] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const shortcutRecordingRef = useRef(false);
  const [zoom, setZoom] = useState(1.0);

  // Source switch modal state
  const [switchModalOpen, setSwitchModalOpen] = useState(false);
  const [switchLoading, setSwitchLoading] = useState(false);
  const [switchApplying, setSwitchApplying] = useState<string | null>(null);
  const [switchCandidates, setSwitchCandidates] = useState<SearchBookCandidate[]>([]);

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

  // Load book & episode list
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      await Promise.resolve();
      if (cancelled) return;
      setLoadingEpisode(true);
      const [loadedBook, loadedChapters] = await Promise.all([
        getBookById(bookId),
        getChaptersByBookId(bookId),
      ]);
      if (cancelled) return;
      if (!loadedBook) {
        onNotify('未找到漫画记录');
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

  // Load current comic episode images + register anti-hotlink headers with Electron main process
  const loadEpisode = useCallback(
    async (targetBook: Book, chList: Chapter[], idx: number) => {
      const ch = chList[idx];
      if (!ch) {
        setImageUrls([]);
        setLoadingEpisode(false);
        return;
      }
      setLoadingEpisode(true);
      setEpisodeError(null);
      setWideIndexes(new Set());
      try {
        const src = targetBook.sourceId ? sourceMapRef.current.get(targetBook.sourceId) ?? null : null;
        const manifest = await ensureChapterCached(targetBook.id, ch, src, {
          retryOnce: true,
          skipPersistForComic: true,
        });
        const urls = parseComicImages(manifest);
        const manifestHeaders = parseComicImageHeaders(manifest);
        const rawSource = src ? parseRawLegadoSource(src) : null;
        const sourceHeaders = parseSourceHeaders(rawSource?.header);
        const fallbackReferer =
          ch.url && /^https?:\/\//i.test(ch.url)
            ? ch.url
            : targetBook.bookUrl && /^https?:\/\//i.test(targetBook.bookUrl)
              ? targetBook.bookUrl
              : src?.url;
        const mergedHeaders = mergeHeadersCaseInsensitive(
          mergeHeadersCaseInsensitive(
            fallbackReferer ? { Referer: fallbackReferer } : {},
            sourceHeaders
          ),
          manifestHeaders ?? {}
        );

        for (const u of urls) {
          registerDesktopImageHeaders(u, mergedHeaders);
        }
        setImageUrls(urls);
      } catch (e) {
        setEpisodeError(e instanceof Error ? e.message : '加载漫画分镜失败');
        setImageUrls([]);
      } finally {
        setLoadingEpisode(false);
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
        await loadEpisode(book, chapters, chapterIndex);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [book, chapters, chapterIndex, loadEpisode]);

  const spreadGroups = useMemo(
    () =>
      buildComicSpreadGroups(imageUrls.length, {
        doublePage: comicReadMode === 'double_rtl',
        coverStandalone,
        widePageIndexes: wideIndexes,
      }),
    [imageUrls.length, comicReadMode, coverStandalone, wideIndexes]
  );

  const currentSpreadIndex = useMemo(
    () => findSpreadIndexForPage(spreadGroups, pageIndex),
    [spreadGroups, pageIndex]
  );
  const currentSpread = spreadGroups[currentSpreadIndex];

  // Save reading progress
  useEffect(() => {
    if (!book || loadingEpisode) return;
    const timer = setTimeout(() => {
      void saveProgress(book.id, chapterIndex, pageIndex);
    }, 350);
    return () => clearTimeout(timer);
  }, [book, chapterIndex, pageIndex, loadingEpisode, saveProgress]);

  const goToEpisode = useCallback(
    (nextIdx: number) => {
      if (nextIdx < 0 || nextIdx >= chapters.length) return;
      setChapterIndex(nextIdx);
      setPageIndex(0);
      scrollRef.current?.scrollTo({ y: 0, animated: false });
    },
    [chapters.length]
  );

  const goNextSpread = useCallback(() => {
    if (loadingEpisode || comicReadMode === 'vertical') return;
    if (currentSpreadIndex < spreadGroups.length - 1) {
      const nextGroup = spreadGroups[currentSpreadIndex + 1];
      setPageIndex(nextGroup.pageIndexes[0] ?? 0);
    } else if (chapterIndex < chapters.length - 1) {
      goToEpisode(chapterIndex + 1);
    } else {
      onNotify('已经是最后一页了');
    }
  }, [
    loadingEpisode,
    comicReadMode,
    currentSpreadIndex,
    spreadGroups,
    chapterIndex,
    chapters.length,
    goToEpisode,
    onNotify,
  ]);

  const goPrevSpread = useCallback(() => {
    if (loadingEpisode || comicReadMode === 'vertical') return;
    if (currentSpreadIndex > 0) {
      const prevGroup = spreadGroups[currentSpreadIndex - 1];
      setPageIndex(prevGroup.pageIndexes[0] ?? 0);
    } else if (chapterIndex > 0) {
      goToEpisode(chapterIndex - 1);
    } else {
      onNotify('已经是第一页了');
    }
  }, [
    loadingEpisode,
    comicReadMode,
    currentSpreadIndex,
    spreadGroups,
    chapterIndex,
    goToEpisode,
    onNotify,
  ]);

  // Keyboard & mouse wheel navigation (synced with user-configured shortcuts)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const rtl = isComicRtlMode(comicReadMode);
    const defaultArrows =
      shortcuts.nextPage === 'ArrowRight' && shortcuts.prevPage === 'ArrowLeft';

    const handleKeyDown = (e: KeyboardEvent) => {
      if (shortcutRecordingRef.current) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;

      if (matchesShortcut(e, shortcuts.toggleToc)) {
        e.preventDefault();
        setTocOpen((v) => !v);
        return;
      }
      if (matchesShortcut(e, shortcuts.backToShelf)) {
        e.preventDefault();
        if (switchModalOpen) setSwitchModalOpen(false);
        else if (settingsOpen) setSettingsOpen(false);
        else onBack();
        return;
      }
      if (comicReadMode === 'vertical') return;

      if (e.key === ' ' || e.key === 'PageDown') {
        e.preventDefault();
        goNextSpread();
      } else if (e.key === 'PageUp') {
        e.preventDefault();
        goPrevSpread();
      } else if (defaultArrows && rtl && e.key === 'ArrowLeft') {
        e.preventDefault();
        goNextSpread();
      } else if (defaultArrows && rtl && e.key === 'ArrowRight') {
        e.preventDefault();
        goPrevSpread();
      } else if (matchesShortcut(e, shortcuts.nextPage)) {
        e.preventDefault();
        goNextSpread();
      } else if (matchesShortcut(e, shortcuts.prevPage)) {
        e.preventDefault();
        goPrevSpread();
      }
    };

    const handleWheel = (e: WheelEvent) => {
      if (switchModalOpen || comicReadMode === 'vertical') return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.closest('[data-toc-scroll="true"]') ||
          target.closest('[data-settings-scroll="true"]'))
      ) {
        return;
      }
      if (Math.abs(e.deltaY) < 12) return;
      const now = Date.now();
      if (now - wheelLockRef.current < 190) return;
      wheelLockRef.current = now;
      if (e.deltaY > 0) goNextSpread();
      else goPrevSpread();
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('wheel', handleWheel, { passive: true });
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('wheel', handleWheel);
    };
  }, [shortcuts, comicReadMode, switchModalOpen, settingsOpen, goNextSpread, goPrevSpread, onBack]);

  // Source switching
  const openSourceSwitcher = async () => {
    if (!book) return;
    setSwitchModalOpen(true);
    setSwitchLoading(true);
    setSwitchCandidates([]);
    try {
      const enabledComicSources = sources.filter((s) => s.enabled && s.bookType === 'comic');
      const aggregated = await searchAllSources(enabledComicSources, book.title, {
        concurrency: 6,
        timeoutMs: 8500,
      });
      const normBook = normalizeTitleLoose(book.title);
      const exact: SearchBookCandidate[] = [];
      const fuzzy: SearchBookCandidate[] = [];
      for (const g of aggregated) {
        for (const c of g.candidates) {
          if (normalizeTitleLoose(c.title) === normBook) exact.push(c);
          else fuzzy.push(c);
        }
      }
      setSwitchCandidates(
        (exact.length > 0 ? exact : fuzzy).sort(
          (a, b) => (a.latencyMs || 9999) - (b.latencyMs || 9999)
        )
      );
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '搜索漫画源失败');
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
        onNotify('该漫画源目录为空');
        return;
      }
      const matchedIdx = findSourceSwitchChapterIndex(
        chapters,
        chapterIndex,
        toc.chapters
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

  const filteredChapters = useMemo(() => {
    const q = tocFilter.trim().toLowerCase();
    if (!q) return chapters;
    return chapters.filter((c) => c.title.toLowerCase().includes(q));
  }, [chapters, tocFilter]);

  const effectiveWidthPct = webtoonWidthPct > 0 ? webtoonWidthPct : 75;
  const stageWidth = Math.max(360, width - (tocOpen ? 250 : 0) - (settingsOpen ? 320 : 0));
  const webtoonColWidth = Math.min(
    1120,
    Math.max(360, Math.round((stageWidth * effectiveWidthPct) / 100))
  );
  const pagedMaxHeight = Math.max(300, Math.round((height - 96) * zoom));

  const modeItems: { id: ComicReadMode; label: string }[] = [
    { id: 'vertical', label: '条漫' },
    { id: 'double_rtl', label: '日漫双页' },
    { id: 'rtl', label: '日漫单页' },
    { id: 'horizontal', label: '左→右' },
  ];

  const handleImageNaturalLoad = (pIdx: number, naturalW: number, naturalH: number) => {
    if (naturalW <= 0 || naturalH <= 0) return;
    const ratio = naturalH / naturalW;
    if (isWideSpreadAspectRatio(ratio)) {
      setWideIndexes((prev) => {
        if (prev.has(pIdx)) return prev;
        const next = new Set(prev);
        next.add(pIdx);
        return next;
      });
    }
  };

  // For RTL double page spread, Japanese reading order displays first page on RIGHT and second page on LEFT
  const displaySpreadPages = useMemo(() => {
    if (!currentSpread) return [];
    if (comicReadMode === 'double_rtl' && currentSpread.pageIndexes.length === 2) {
      return [currentSpread.pageIndexes[1], currentSpread.pageIndexes[0]];
    }
    return currentSpread.pageIndexes;
  }, [currentSpread, comicReadMode]);

  const rtl = isComicRtlMode(comicReadMode);

  return (
    <View style={styles.root}>
      {/* Dark Comic Top Bar */}
      <View style={styles.topBar}>
        <View style={styles.topLeft}>
          <Pressable onPress={onBack} style={styles.topBtn}>
            <Ionicons name="arrow-back" size={15} color="#E5E7EB" />
            <Text style={styles.topBtnText}>书架</Text>
          </Pressable>
          <View style={styles.titleBlock}>
            <Text style={styles.bookTitle} numberOfLines={1}>
              {book?.title ?? '加载中...'}
            </Text>
            <Text style={styles.epSubtitle} numberOfLines={1}>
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
              style={[styles.accentBtn, { backgroundColor: palette.accent }]}
            >
              <Text style={styles.accentBtnText}>+ 追漫</Text>
            </Pressable>
          )}
        </View>

        <View style={styles.topCenter}>
          <View style={styles.segGroup}>
            {modeItems.map((m) => {
              const active = comicReadMode === m.id;
              return (
                <Pressable
                  key={m.id}
                  onPress={() => setComicReadMode(m.id)}
                  style={[styles.segItem, active && { backgroundColor: palette.accent }]}
                >
                  <Text
                    style={{
                      color: active ? '#FFFFFF' : '#9CA3AF',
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

          {comicReadMode === 'vertical' ? (
            <>
              <View style={styles.segGroup}>
                {WEBTOON_WIDTH_PRESETS.map((pct) => {
                  const active = effectiveWidthPct === pct;
                  return (
                    <Pressable
                      key={pct}
                      onPress={() => setWebtoonWidthPct(pct)}
                      style={[styles.segItem, active && { backgroundColor: '#374151' }]}
                    >
                      <Text
                        style={{
                          color: active ? '#FFFFFF' : '#9CA3AF',
                          fontSize: 11,
                          fontWeight: '600',
                        }}
                      >
                        {pct}%
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              <Pressable
                onPress={() => setWebtoonGap(!webtoonGap)}
                style={[
                  styles.topBtn,
                  webtoonGap && { borderColor: palette.accent, backgroundColor: 'rgba(59,130,246,0.18)' },
                ]}
              >
                <Text style={styles.topBtnText}>{webtoonGap ? '留白' : '无缝'}</Text>
              </Pressable>
            </>
          ) : (
            <>
              {comicReadMode === 'double_rtl' && (
                <Pressable
                  onPress={() => setCoverStandalone(!coverStandalone)}
                  style={[
                    styles.topBtn,
                    coverStandalone && {
                      borderColor: palette.accent,
                      backgroundColor: 'rgba(59,130,246,0.18)',
                    },
                  ]}
                >
                  <Text style={styles.topBtnText}>封面独立</Text>
                </Pressable>
              )}
              <View style={styles.segGroup}>
                {ZOOM_PRESETS.map((z) => {
                  const active = Math.abs(zoom - z) < 0.02;
                  return (
                    <Pressable
                      key={z}
                      onPress={() => setZoom(z)}
                      style={[styles.segItem, active && { backgroundColor: '#374151' }]}
                    >
                      <Text
                        style={{
                          color: active ? '#FFFFFF' : '#9CA3AF',
                          fontSize: 11,
                          fontWeight: '600',
                        }}
                      >
                        {Math.round(z * 100)}%
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </>
          )}
        </View>

        <View style={styles.topRight}>
          <Pressable onPress={() => void openSourceSwitcher()} style={styles.topBtn}>
            <Ionicons name="swap-horizontal-outline" size={14} color="#E5E7EB" />
            <Text style={styles.topBtnText}>换源</Text>
          </Pressable>
          <Pressable
            onPress={() => setTocOpen((v) => !v)}
            style={[
              styles.topBtn,
              tocOpen && { borderColor: palette.accent, backgroundColor: 'rgba(59,130,246,0.18)' },
            ]}
          >
            <Ionicons name="list-outline" size={15} color="#E5E7EB" />
            <Text style={styles.topBtnText}>话数</Text>
          </Pressable>
          <Pressable
            onPress={() => setSettingsOpen((v) => !v)}
            style={[
              styles.topBtn,
              settingsOpen && { borderColor: palette.accent, backgroundColor: 'rgba(59,130,246,0.18)' },
            ]}
          >
            <Ionicons name="settings-outline" size={15} color="#E5E7EB" />
            <Text style={styles.topBtnText}>设置</Text>
          </Pressable>
        </View>
      </View>

      {/* Main Workspace */}
      <View style={styles.workspace}>
        {tocOpen && (
          <View
            style={styles.tocPane}
            // @ts-expect-error web data attribute for wheel detection
            dataSet={{ tocScroll: 'true' }}
          >
            <View style={styles.tocHeader}>
              <Text style={styles.tocHeading}>全部话数 ({chapters.length})</Text>
              <Pressable onPress={() => setTocOpen(false)}>
                <Ionicons name="close" size={16} color="#9CA3AF" />
              </Pressable>
            </View>
            <View style={styles.tocSearchBox}>
              <TextInput
                value={tocFilter}
                onChangeText={setTocFilter}
                placeholder="筛选话数..."
                placeholderTextColor="#6B7280"
                style={styles.tocSearchInput}
              />
            </View>
            <ScrollView style={{ flex: 1 }}>
              {filteredChapters.map((ch) => {
                const active = ch.chapterIndex === chapterIndex;
                return (
                  <Pressable
                    key={ch.id}
                    onPress={() => goToEpisode(ch.chapterIndex)}
                    style={[
                      styles.tocRow,
                      active && { backgroundColor: 'rgba(59,130,246,0.18)' },
                    ]}
                  >
                    <Text
                      style={{
                        color: active ? '#60A5FA' : '#D1D5DB',
                        fontSize: 12,
                        fontWeight: active ? '700' : '400',
                      }}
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

        <View style={styles.stageWrap}>
          {loadingEpisode ? (
            <View style={styles.centerState}>
              <ActivityIndicator size="large" color={palette.accent} />
              <Text style={{ color: '#9CA3AF', fontSize: 13 }}>正在解析漫画高清分镜...</Text>
            </View>
          ) : episodeError || imageUrls.length === 0 ? (
            <View style={styles.centerState}>
              <Ionicons name="image-outline" size={40} color="#6B7280" />
              <Text style={{ color: '#E5E7EB', fontSize: 14, fontWeight: '600' }}>
                {episodeError || '本话暂无可显示图片'}
              </Text>
              <View style={{ flexDirection: 'row', gap: 10 }}>
                <Pressable
                  onPress={() => book && void loadEpisode(book, chapters, chapterIndex)}
                  style={[styles.accentBtn, { backgroundColor: palette.accent, paddingHorizontal: 16, paddingVertical: 8 }]}
                >
                  <Text style={styles.accentBtnText}>重试加载</Text>
                </Pressable>
                <Pressable onPress={() => void openSourceSwitcher()} style={styles.topBtn}>
                  <Text style={styles.topBtnText}>换源阅读</Text>
                </Pressable>
              </View>
            </View>
          ) : comicReadMode === 'vertical' ? (
            <ScrollView
              ref={scrollRef}
              contentContainerStyle={styles.webtoonScroll}
              showsVerticalScrollIndicator
            >
              <View style={[styles.webtoonColumn, { width: webtoonColWidth, gap: webtoonGap ? 14 : 0 }]}>
                {imageUrls.map((url, idx) =>
                  React.createElement('img', {
                    key: `${chapterIndex}_${idx}_${url}`,
                    src: url,
                    loading: idx < 3 ? 'eager' : 'lazy',
                    decoding: 'async',
                    alt: `P${idx + 1}`,
                    style: {
                      width: '100%',
                      height: 'auto',
                      display: 'block',
                      backgroundColor: '#111318',
                      userSelect: 'none',
                    },
                  })
                )}
              </View>

              <View style={[styles.webtoonFooter, { width: webtoonColWidth }]}>
                <Pressable
                  disabled={chapterIndex <= 0}
                  onPress={() => goToEpisode(chapterIndex - 1)}
                  style={[styles.epNavBtn, { opacity: chapterIndex <= 0 ? 0.35 : 1 }]}
                >
                  <Text style={styles.epNavText}>← 上一话</Text>
                </Pressable>
                <Text style={{ color: '#9CA3AF', fontSize: 12 }}>
                  共 {imageUrls.length} 页
                </Text>
                <Pressable
                  disabled={chapterIndex >= chapters.length - 1}
                  onPress={() => goToEpisode(chapterIndex + 1)}
                  style={[
                    styles.epNavBtn,
                    {
                      backgroundColor: palette.accent,
                      borderColor: palette.accent,
                      opacity: chapterIndex >= chapters.length - 1 ? 0.35 : 1,
                    },
                  ]}
                >
                  <Text style={[styles.epNavText, { color: '#FFFFFF' }]}>下一话 →</Text>
                </Pressable>
              </View>
            </ScrollView>
          ) : (
            <View style={styles.pagedStage}>
              <Pressable
                onPress={rtl ? goNextSpread : goPrevSpread}
                style={styles.sideArrowBtn}
              >
                <Ionicons name="chevron-back" size={26} color="#9CA3AF" />
              </Pressable>

              <ScrollView
                horizontal={zoom > 1.01}
                contentContainerStyle={styles.spreadCanvas}
                showsVerticalScrollIndicator={false}
              >
                <View style={styles.spreadRow}>
                  {displaySpreadPages.map((pIdx) => {
                    const url = imageUrls[pIdx];
                    if (!url) return null;
                    const maxImgWidth =
                      displaySpreadPages.length === 2
                        ? Math.floor((stageWidth - 110) / 2) * zoom
                        : (stageWidth - 100) * zoom;
                    return React.createElement('img', {
                      key: `${chapterIndex}_${pIdx}_${url}`,
                      src: url,
                      alt: `P${pIdx + 1}`,
                      onLoad: (e: { currentTarget: HTMLImageElement }) => {
                        handleImageNaturalLoad(
                          pIdx,
                          e.currentTarget.naturalWidth,
                          e.currentTarget.naturalHeight
                        );
                      },
                      style: {
                        maxHeight: `${pagedMaxHeight}px`,
                        maxWidth: `${Math.round(maxImgWidth)}px`,
                        width: 'auto',
                        height: 'auto',
                        objectFit: 'contain',
                        display: 'block',
                        userSelect: 'none',
                      },
                    });
                  })}
                </View>
              </ScrollView>

              <Pressable
                onPress={rtl ? goPrevSpread : goNextSpread}
                style={styles.sideArrowBtn}
              >
                <Ionicons name="chevron-forward" size={26} color="#9CA3AF" />
              </Pressable>
            </View>
          )}

          {/* Bottom Bar */}
          <View style={styles.footerBar}>
            <Text style={styles.footerText}>
              第 {chapterIndex + 1} / {Math.max(1, chapters.length)} 话 ·{' '}
              {comicReadMode === 'vertical'
                ? `条漫共 ${imageUrls.length} 张`
                : `第 ${formatSpreadPageLabel(currentSpread, imageUrls.length)} 页`}
            </Text>
            <Text style={styles.footerText}>
              {comicReadMode === 'vertical'
                ? `滚轮丝滑下拉浏览 · ${formatShortcutForDisplay(shortcuts.toggleToc)} 话数 · ${formatShortcutForDisplay(shortcuts.backToShelf)} 返回书架`
                : rtl && shortcuts.nextPage === 'ArrowRight' && shortcuts.prevPage === 'ArrowLeft'
                  ? `日漫方向：← / 空格 / 滚轮向下 下一页 · → 上一页 · ${formatShortcutForDisplay(shortcuts.toggleToc)} 话数`
                  : `${formatShortcutForDisplay(shortcuts.nextPage)} / 空格 / 滚轮向下 下一页 · ${formatShortcutForDisplay(shortcuts.prevPage)} 上一页 · ${formatShortcutForDisplay(shortcuts.toggleToc)} 话数`}
            </Text>
          </View>
        </View>

        {/* Docked Right Comic Settings Drawer */}
        {settingsOpen && (
          <View
            style={styles.settingsPane}
            // @ts-expect-error web data attribute for wheel detection
            dataSet={{ settingsScroll: 'true' }}
          >
            <View style={styles.tocHeader}>
              <Text style={styles.tocHeading}>漫画设置</Text>
              <Pressable onPress={() => setSettingsOpen(false)}>
                <Ionicons name="close" size={16} color="#9CA3AF" />
              </Pressable>
            </View>
            <ScrollView contentContainerStyle={styles.settingsBody} showsVerticalScrollIndicator>
              <View style={styles.settingBlock}>
                <Text style={styles.settingLabel}>阅读模式</Text>
                <View style={styles.settingRowWrap}>
                  {modeItems.map((m) => {
                    const active = comicReadMode === m.id;
                    return (
                      <Pressable
                        key={m.id}
                        onPress={() => setComicReadMode(m.id)}
                        style={[
                          styles.settingPill,
                          active && { backgroundColor: palette.accent, borderColor: palette.accent },
                        ]}
                      >
                        <Text style={{ color: active ? '#FFFFFF' : '#E5E7EB', fontSize: 12, fontWeight: '600' }}>
                          {m.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>

              <View style={styles.settingBlock}>
                <Text style={styles.settingLabel}>条漫画面宽度：{effectiveWidthPct}%</Text>
                <View style={styles.settingRowWrap}>
                  {[55, 65, 75, 85, 95, 100].map((pct) => {
                    const active = effectiveWidthPct === pct;
                    return (
                      <Pressable
                        key={pct}
                        onPress={() => setWebtoonWidthPct(pct)}
                        style={[
                          styles.settingPill,
                          active && { backgroundColor: palette.accent, borderColor: palette.accent },
                        ]}
                      >
                        <Text style={{ color: active ? '#FFFFFF' : '#E5E7EB', fontSize: 11, fontWeight: '600' }}>
                          {pct}%
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
                <View style={styles.settingRowWrap}>
                  <Pressable
                    onPress={() => setWebtoonGap(!webtoonGap)}
                    style={[
                      styles.settingPill,
                      webtoonGap && { backgroundColor: 'rgba(59,130,246,0.2)', borderColor: palette.accent },
                    ]}
                  >
                    <Text style={{ color: '#E5E7EB', fontSize: 12, fontWeight: '600' }}>
                      条漫分镜间距：{webtoonGap ? '适度留白' : '无缝拼接'}
                    </Text>
                  </Pressable>
                </View>
              </View>

              <View style={styles.settingBlock}>
                <Text style={styles.settingLabel}>双页与缩放</Text>
                <View style={styles.settingRowWrap}>
                  <Pressable
                    onPress={() => setCoverStandalone(!coverStandalone)}
                    style={[
                      styles.settingPill,
                      coverStandalone && { backgroundColor: 'rgba(59,130,246,0.2)', borderColor: palette.accent },
                    ]}
                  >
                    <Text style={{ color: '#E5E7EB', fontSize: 12, fontWeight: '600' }}>
                      双页封面独立：{coverStandalone ? '已开启' : '已关闭'}
                    </Text>
                  </Pressable>
                </View>
                <View style={styles.settingRowWrap}>
                  {[0.75, 0.85, 1.0, 1.15, 1.3].map((z) => {
                    const active = Math.abs(zoom - z) < 0.02;
                    return (
                      <Pressable
                        key={z}
                        onPress={() => setZoom(z)}
                        style={[
                          styles.settingPill,
                          active && { backgroundColor: palette.accent, borderColor: palette.accent },
                        ]}
                      >
                        <Text style={{ color: active ? '#FFFFFF' : '#E5E7EB', fontSize: 11, fontWeight: '600' }}>
                          {Math.round(z * 100)}%
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>

              <View style={[styles.settingBlock, { borderTopWidth: 1, borderTopColor: '#222733', paddingTop: 12 }]}>
                <Text style={styles.settingLabel}>快捷键设置</Text>
                <DesktopShortcutEditor
                  compact
                  colors={{
                    text: '#F3F4F6',
                    subText: '#9CA3AF',
                    border: '#2D3444',
                    cardBg: '#13161E',
                    subCardBg: '#1C202B',
                    accent: palette.accent,
                    accentSoft: 'rgba(59,130,246,0.2)',
                    danger: '#EF4444',
                  }}
                  onNotify={onNotify}
                  onRecordingChange={(rec) => {
                    shortcutRecordingRef.current = rec;
                  }}
                />
              </View>

              {onOpenSettings && (
                <Pressable onPress={onOpenSettings} style={styles.fullSettingsBtn}>
                  <Ionicons name="folder-open-outline" size={14} color="#60A5FA" />
                  <Text style={{ color: '#E5E7EB', fontSize: 12, fontWeight: '600' }}>
                    存储位置与更多全局设置
                  </Text>
                </Pressable>
              )}
            </ScrollView>
          </View>
        )}
      </View>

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
                更换漫画源 · 《{book?.title}》
              </Text>
              <Pressable onPress={() => setSwitchModalOpen(false)}>
                <Ionicons name="close" size={20} color={palette.subText} />
              </Pressable>
            </View>

            {switchLoading ? (
              <View style={styles.modalCenter}>
                <ActivityIndicator size="small" color={palette.accent} />
                <Text style={{ color: palette.subText, fontSize: 13 }}>正在搜索其他漫画源...</Text>
              </View>
            ) : switchCandidates.length === 0 ? (
              <View style={styles.modalCenter}>
                <Text style={{ color: palette.subText, fontSize: 13 }}>暂未找到其他可用漫画源</Text>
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
  root: { flex: 1, backgroundColor: '#0B0D11' },
  topBar: {
    height: 50,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    backgroundColor: '#13161E',
    borderBottomWidth: 1,
    borderBottomColor: '#222733',
    gap: 12,
  },
  topLeft: { flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1, minWidth: 0 },
  topCenter: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  topRight: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  topBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 7,
    borderWidth: 1,
    borderColor: '#2D3444',
  },
  topBtnText: { color: '#E5E7EB', fontSize: 12, fontWeight: '600' },
  titleBlock: { flex: 1, minWidth: 0 },
  bookTitle: { color: '#F3F4F6', fontSize: 14, fontWeight: '700' },
  epSubtitle: { color: '#9CA3AF', fontSize: 11 },
  accentBtn: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 7 },
  accentBtnText: { color: '#FFFFFF', fontSize: 12, fontWeight: '600' },
  segGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#2D3444',
    borderRadius: 7,
    overflow: 'hidden',
  },
  segItem: { paddingHorizontal: 9, paddingVertical: 5 },
  workspace: { flex: 1, flexDirection: 'row', minHeight: 0 },
  tocPane: {
    width: 250,
    backgroundColor: '#12151C',
    borderRightWidth: 1,
    borderRightColor: '#222733',
  },
  tocHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderBottomWidth: 1,
    borderBottomColor: '#222733',
  },
  tocHeading: { color: '#F3F4F6', fontSize: 13, fontWeight: '700' },
  tocSearchBox: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#222733',
  },
  tocSearchInput: { color: '#F3F4F6', fontSize: 12, height: 28, outlineStyle: 'none' as never },
  tocRow: { paddingHorizontal: 14, paddingVertical: 9 },
  settingsPane: {
    width: 320,
    backgroundColor: '#12151C',
    borderLeftWidth: 1,
    borderLeftColor: '#222733',
  },
  settingsBody: { padding: 14, gap: 14 },
  settingBlock: { gap: 8 },
  settingLabel: { color: '#9CA3AF', fontSize: 12, fontWeight: '700' },
  settingRowWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  settingPill: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 7,
    borderWidth: 1,
    borderColor: '#2D3444',
  },
  fullSettingsBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 9,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: '#2D3444',
    marginTop: 4,
  },
  stageWrap: { flex: 1, minWidth: 0 },
  centerState: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 },
  webtoonScroll: { alignItems: 'center', paddingVertical: 14 },
  webtoonColumn: { alignItems: 'center' },
  webtoonFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 26,
    marginTop: 12,
  },
  epNavBtn: {
    paddingHorizontal: 18,
    paddingVertical: 9,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: '#2D3444',
  },
  epNavText: { color: '#E5E7EB', fontSize: 13, fontWeight: '600' },
  pagedStage: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 8,
  },
  sideArrowBtn: {
    width: 40,
    height: 84,
    alignItems: 'center',
    justifyContent: 'center',
  },
  spreadCanvas: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  spreadRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  footerBar: {
    height: 28,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    backgroundColor: '#11141B',
    borderTopWidth: 1,
    borderTopColor: '#222733',
  },
  footerText: { color: '#9CA3AF', fontSize: 11 },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.6)',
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
});
