import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useIsFocused, useRouter } from 'expo-router';
import {
  type ComponentRef,
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Modal,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  useColorScheme,
  useWindowDimensions,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import {
  buildCoverRequestHeaders,
  type CoverCandidate,
  MultiCandidateCover,
} from '@/components/BookCover';
import { pickCoverColor } from '@/constants/reader-themes';
import {
  loadDiscoverPreferences,
  loadDiscoverSourceHealthMap,
  saveDiscoverPreferences,
  saveDiscoverSourceHealthMap,
} from '@/db/database';
import {
  type DiscoverableSourceItem,
  exportDiscoverSourceHealth,
  gatherBlindboxCandidates,
  getDiscoverRankChannels,
  getDiscoverSourceHealth,
  hydrateDiscoverSourceHealth,
  listDiscoverableSources,
  loadDiscoverFeed,
  loadSourceCategoryGroups,
  raceFastestDiscoverSource,
} from '@/engine/discoverService';
import type {
  DiscoverBookItem,
  DiscoverCategoryGroup,
  DiscoverEntry,
  DiscoverFeedResult,
  DiscoverSection,
} from '@/engine/discoverTypes';
import { fetchBookInfoAndToc } from '@/engine/sourceRunner';
import { useLibraryStore } from '@/store/useLibraryStore';
import type { Book, BookSourceRecord } from '@/types/models';
import {
  getResponsiveGridCardWidth,
  getResponsiveGridColumns,
} from '@/utils/tabletLayout';

type SubTabId = 'rank' | 'category' | 'blindbox';

const MEDAL_COLORS = ['#EAB308', '#94A3B8', '#D97706'];
const GRID_GAP = 10;
const SCREEN_PADDING = 16;
const SOURCE_OPTION_HEIGHT = 68;

function buildOnlineBookFromDiscover(
  item: DiscoverBookItem,
  sourceRecord: BookSourceRecord,
  tocRes: {
    coverUrl?: string | null;
    intro?: string;
    latestChapter?: string;
    chapters: { title: string; url: string }[];
  },
  inShelf: boolean
): Book {
  const now = Date.now();
  const hash = Math.abs(
    item.bookUrl.split('').reduce((acc, c) => (acc * 31 + c.charCodeAt(0)) | 0, 7)
  ).toString(36);
  const safeSourceId = sourceRecord.id.replace(/[^a-zA-Z0-9_-]/g, '_');
  return {
    id: `online_${safeSourceId}_${hash}`,
    title: item.title,
    author: item.author,
    bookType: item.bookType,
    origin: 'online',
    inShelf,
    sourceId: sourceRecord.id,
    sourceName: sourceRecord.name,
    bookUrl: item.bookUrl,
    coverUrl: tocRes.coverUrl ?? item.coverUrl,
    coverColor: pickCoverColor(item.title),
    intro: tocRes.intro || item.intro,
    totalChapters: tocRes.chapters.length,
    currentChapterIndex: 0,
    currentPageIndex: 0,
    latestChapterTitle:
      tocRes.latestChapter ||
      item.latestChapter ||
      tocRes.chapters[tocRes.chapters.length - 1]?.title ||
      '',
    unreadCount: 0,
    lastReadAt: now,
    createdAt: now,
  };
}

function buildCoverCandidates(
  item: DiscoverBookItem,
  sourceRecord?: BookSourceRecord
): CoverCandidate[] {
  const clean = item.coverUrl?.trim();
  if (!clean || !/^https?:\/\//i.test(clean)) return [];
  const out: CoverCandidate[] = [];
  const seen = new Set<string>();
  const push = (uri: string) => {
    if (seen.has(uri)) return;
    seen.add(uri);
    out.push({
      uri,
      headers: buildCoverRequestHeaders(uri, { sourceRecord, bookUrl: item.bookUrl }),
    });
  };
  if (clean.startsWith('http://')) {
    push(clean.replace(/^http:\/\//i, 'https://'));
  }
  push(clean);
  return out;
}

export default function DiscoverScreen() {
  const isDark = useColorScheme() === 'dark';
  const isFocused = useIsFocused();
  const { width: screenWidth } = useWindowDimensions();
  const appRouter = useRouter();
  const libraryReady = useLibraryStore((s) => s.ready);
  const books = useLibraryStore((s) => s.books);
  const sources = useLibraryStore((s) => s.sources);
  const addOnlineBook = useLibraryStore((s) => s.addOnlineBook);
  const prepareOnlinePreviewBook = useLibraryStore((s) => s.prepareOnlinePreviewBook);

  const [healthVersion, setHealthVersion] = useState(0);
  const [probingSources, setProbingSources] = useState(false);

  const novelDiscoverSources = useMemo(() => {
    void healthVersion;
    return listDiscoverableSources(sources, 'novel');
  }, [sources, healthVersion]);
  const comicDiscoverSources = useMemo(() => {
    void healthVersion;
    return listDiscoverableSources(sources, 'comic');
  }, [sources, healthVersion]);

  const [bookType, setBookType] = useState<'novel' | 'comic'>(() =>
    comicDiscoverSources.length > 0 && novelDiscoverSources.length === 0 ? 'comic' : 'novel'
  );
  const [subTab, setSubTab] = useState<SubTabId>('rank');
  const [prefsLoaded, setPrefsLoaded] = useState(false);
  const [selectedSourceIdByType, setSelectedSourceIdByType] = useState<{
    novel: string | null;
    comic: string | null;
  }>({ novel: null, comic: null });
  const selectedSourceRef = useRef<{ novel: string | null; comic: string | null }>({
    novel: null,
    comic: null,
  });
  const abortRef = useRef<AbortController | null>(null);
  const pinnedByUserRef = useRef<{ novel: boolean; comic: boolean }>({ novel: false, comic: false });
  const autoTriesRef = useRef<{ novel: number; comic: number }>({ novel: 0, comic: 0 });
  const loadingMoreGuardRef = useRef<string>('');
  const racedTypeRef = useRef<{ novel: boolean; comic: boolean }>({ novel: false, comic: false });
  const healthSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sourceListRef = useRef<FlatList<DiscoverableSourceItem>>(null);
  const mainScrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const mainScrollOffsetRef = useRef(0);
  const readerReturnPositionRef = useRef<{ listKey: string; width: number; offset: number } | null>(null);

  const schedulePersistHealth = useCallback(() => {
    setHealthVersion((v) => v + 1);
    if (healthSaveTimerRef.current) clearTimeout(healthSaveTimerRef.current);
    healthSaveTimerRef.current = setTimeout(() => {
      void saveDiscoverSourceHealthMap(exportDiscoverSourceHealth()).catch(() => undefined);
    }, 450);
  }, []);

  useEffect(() => {
    if (!libraryReady) return;
    let cancelled = false;
    void Promise.all([loadDiscoverPreferences(), loadDiscoverSourceHealthMap()])
      .then(([prefs, healthMap]) => {
        if (cancelled) return;
        hydrateDiscoverSourceHealth(healthMap);
        setHealthVersion((v) => v + 1);
        const nextIds = {
          novel: prefs.novelSourceId,
          comic: prefs.comicSourceId,
        };
        selectedSourceRef.current = nextIds;
        setSelectedSourceIdByType(nextIds);
        pinnedByUserRef.current = {
          novel: Boolean(prefs.novelSourceId),
          comic: Boolean(prefs.comicSourceId),
        };
        if (prefs.bookType) {
          setBookType(prefs.bookType);
        }
      })
      .finally(() => {
        if (!cancelled) setPrefsLoaded(true);
      });
    return () => {
      cancelled = true;
      if (healthSaveTimerRef.current) clearTimeout(healthSaveTimerRef.current);
    };
  }, [libraryReady]);

  const [selectedRankEntryId, setSelectedRankEntryId] = useState<string | null>(null);
  const [discoveredRankings, setDiscoveredRankings] = useState<Record<string, DiscoverEntry>>({});
  const [sourceCatGroupIdx, setSourceCatGroupIdx] = useState(0);
  const [sourceCatEntryIdx, setSourceCatEntryIdx] = useState(0);
  const [categoryExpanded, setCategoryExpanded] = useState(false);
  const [dynamicCatState, setDynamicCatState] = useState<{
    sourceId: string;
    loading: boolean;
    groups: DiscoverCategoryGroup[] | null;
  }>({ sourceId: '', loading: false, groups: null });
  const [selectedFilterValues, setSelectedFilterValues] = useState<string[]>([]);

  const [feedState, setFeedState] = useState<{
    requestKey: string;
    loading: boolean;
    loadingMore: boolean;
    refreshing: boolean;
    error: string | null;
    sections: DiscoverSection[];
    items: DiscoverBookItem[];
    page: number;
    hasMore: boolean;
    nextPageUrl?: string;
  }>({
    requestKey: '',
    loading: false,
    loadingMore: false,
    refreshing: false,
    error: null,
    sections: [],
    items: [],
    page: 1,
    hasMore: false,
  });

  const [blindboxSourceId, setBlindboxSourceId] = useState<string | null>(null);
  const [blindboxItem, setBlindboxItem] = useState<DiscoverBookItem | null>(null);
  const [blindboxState, setBlindboxState] = useState<{
    sourceKey: string;
    items: DiscoverBookItem[];
    status: 'loading' | 'refreshing' | 'ready';
  } | null>(null);
  const [sourceSheetVisible, setSourceSheetVisible] = useState(false);
  const [detailBook, setDetailBook] = useState<DiscoverBookItem | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailNotice, setDetailNotice] = useState<string | null>(null);
  const [submittingAction, setSubmittingAction] = useState<'read' | 'shelf' | null>(null);
  const [autoSwitchHint, setAutoSwitchHint] = useState<string | null>(null);

  const seenBlindboxRef = useRef({ sourceKey: '', titles: new Set<string>() });
  const blindboxAbortRef = useRef<AbortController | null>(null);

  const openBookDetail = (item: DiscoverBookItem) => {
    setDetailError(null);
    setDetailNotice(null);
    setSubmittingAction(null);
    setDetailBook(item);
  };

  const activePool: DiscoverableSourceItem[] =
    bookType === 'comic' ? comicDiscoverSources : novelDiscoverSources;

  const activeSourceItem: DiscoverableSourceItem | null = useMemo(() => {
    if (activePool.length === 0) return null;
    const preferredId =
      (subTab === 'blindbox' ? blindboxSourceId : null) ?? selectedSourceIdByType[bookType];
    if (preferredId) {
      const hit = activePool.find((x) => x.source.id === preferredId);
      if (hit) return hit;
    }
    return activePool[0];
  }, [activePool, selectedSourceIdByType, bookType, subTab, blindboxSourceId]);

  const activeCaps = activeSourceItem?.capabilities ?? null;
  const activeSource = activeSourceItem?.source ?? null;
  const blindboxSourceKey = activeSource ? `${bookType}|${activeSource.id}` : '';
  const discoveredRanking = activeSource
    ? discoveredRankings[`${activeSource.id}:${activeSource.updatedAt}`]
    : undefined;
  const rankChannels = useMemo(
    () => (activeCaps ? getDiscoverRankChannels(activeCaps, discoveredRanking) : []),
    [activeCaps, discoveredRanking]
  );
  const activeRankChannel =
    rankChannels.find(({ entry }) => entry.id === selectedRankEntryId) ?? rankChannels[0];
  const showRankNumbers = subTab === 'rank' && activeRankChannel?.isRanked === true;

  // Live-fetch dynamic categories (e.g. Venera `type: 'dynamic'` loaders) for the active source
  useEffect(() => {
    if (
      !prefsLoaded ||
      subTab !== 'category' ||
      !activeSource ||
      !activeCaps?.hasDynamicCategories
    ) {
      return;
    }
    const targetSource = activeSource;
    const targetCaps = activeCaps;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      setDynamicCatState((prev) =>
        prev.sourceId === targetSource.id && prev.groups
          ? prev
          : { sourceId: targetSource.id, loading: true, groups: null }
      );
      void loadSourceCategoryGroups(targetSource, targetCaps, {
        timeoutMs: 8000,
        signal: controller.signal,
      })
        .then((groups) => {
          if (controller.signal.aborted) return;
          setDynamicCatState({ sourceId: targetSource.id, loading: false, groups });
        })
        .catch(() => {
          if (controller.signal.aborted) return;
          setDynamicCatState({
            sourceId: targetSource.id,
            loading: false,
            groups: targetCaps.categoryGroups,
          });
        });
    }, 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [prefsLoaded, subTab, activeSource, activeCaps]);

  const sourceCategoryGroups: DiscoverCategoryGroup[] = useMemo(() => {
    if (!activeSource || !activeCaps) return [];
    const baseGroups =
      dynamicCatState.sourceId === activeSource.id && dynamicCatState.groups
        ? dynamicCatState.groups
        : activeCaps.categoryGroups;
    if (baseGroups.length > 0) return baseGroups;
    const fallbackEntries =
      activeCaps.rankEntries.length > 0 ? activeCaps.rankEntries : activeCaps.featuredEntries;
    return fallbackEntries.length > 0 ? [{ title: '全部频道', entries: fallbackEntries }] : [];
  }, [activeSource, activeCaps, dynamicCatState]);

  const activeSourceCatGroup =
    sourceCategoryGroups[sourceCatGroupIdx] ?? sourceCategoryGroups[0] ?? null;
  const activeSourceCatEntry =
    activeSourceCatGroup?.entries[sourceCatEntryIdx] ??
    activeSourceCatGroup?.entries[0] ??
    null;

  const loadingDynamicCats = Boolean(
    activeSource &&
      activeCaps?.hasDynamicCategories &&
      dynamicCatState.sourceId === activeSource.id &&
      dynamicCatState.loading
  );

  const totalSourceCategoryCount = useMemo(
    () => sourceCategoryGroups.reduce((sum, g) => sum + g.entries.length, 0),
    [sourceCategoryGroups]
  );

  const effectiveSource = activeSource;
  const effectiveCaps = activeCaps;

  const allCategoryEntries = useMemo(
    () => effectiveCaps?.categoryGroups.flatMap((g) => g.entries) ?? [],
    [effectiveCaps]
  );

  const activeFilterValues = useMemo(() => {
    if (!effectiveCaps || effectiveCaps.categoryOptions.length === 0) return [];
    if (selectedFilterValues.length === effectiveCaps.categoryOptions.length) {
      return selectedFilterValues;
    }
    return effectiveCaps.categoryOptions.map((g) => g.defaultValue);
  }, [effectiveCaps, selectedFilterValues]);

  const activeEntry: DiscoverEntry | null = useMemo(() => {
    if (subTab === 'category') {
      return activeSourceCatEntry ?? allCategoryEntries[0] ?? null;
    }
    if (subTab === 'rank') {
      return activeRankChannel?.entry ?? null;
    }
    return null;
  }, [
    subTab,
    activeRankChannel,
    activeSourceCatEntry,
    allCategoryEntries,
  ]);

  const filterKey = subTab === 'category' ? JSON.stringify(activeFilterValues) : '';
  const currentRequestKey = effectiveSource && activeEntry
    ? `${effectiveSource.id}|${activeEntry.id}|${filterKey}`
    : '';
  const scrollListKey = `${bookType}|${subTab}|${subTab === 'blindbox' ? blindboxSourceKey : currentRequestKey}`;

  const rememberDiscoveredRanking = useCallback((source: BookSourceRecord, entry?: DiscoverEntry) => {
    if (!entry) return;
    const key = `${source.id}:${source.updatedAt}`;
    setDiscoveredRankings((prev) => prev[key]?.id === entry.id ? prev : { ...prev, [key]: entry });
  }, []);

  const activePoolRef = useRef<DiscoverableSourceItem[]>(activePool);
  useEffect(() => {
    activePoolRef.current = activePool;
  }, [activePool]);

  const tryAutoFailover = useCallback(
    (failedSourceId: string, currentType: 'novel' | 'comic', currentSubTab: SubTabId): boolean => {
      if (currentSubTab === 'blindbox') return false;
      if (pinnedByUserRef.current[currentType]) return false;
      if (autoTriesRef.current[currentType] >= 6) return false;
      const nextCandidate = activePoolRef.current.find((item) => {
        if (item.source.id === failedSourceId) return false;
        const h = getDiscoverSourceHealth(item.source.id);
        return h?.status !== 'fail';
      });
      if (!nextCandidate) return false;
      autoTriesRef.current[currentType] += 1;
      setAutoSwitchHint(
        `当前源无响应，已自动切换至「${nextCandidate.source.name}」（第 ${autoTriesRef.current[currentType]}/6 次尝试）`
      );
      setSelectedSourceIdByType((prev) => ({ ...prev, [currentType]: nextCandidate.source.id }));
      setSelectedRankEntryId(null);
      setSourceCatGroupIdx(0);
      setSourceCatEntryIdx(0);
      setCategoryExpanded(false);
      setSelectedFilterValues([]);
      return true;
    },
    []
  );

  const runFetch = useCallback(
    async (
      source: BookSourceRecord,
      entry: DiscoverEntry,
      page: number,
      filterOpts: string[],
      reqKey: string,
      mode: 'initial' | 'more' | 'refresh',
      currentType: 'novel' | 'comic',
      currentSubTab: SubTabId,
      nextPageUrl?: string
    ) => {
      if (mode !== 'more') {
        abortRef.current?.abort();
        loadingMoreGuardRef.current = '';
      }
      const controller = new AbortController();
      abortRef.current = controller;

      setFeedState((prev) => ({
        ...prev,
        requestKey: reqKey,
        loading: mode === 'initial',
        loadingMore: mode === 'more',
        refreshing: mode === 'refresh',
        error: null,
        ...(mode === 'initial' ? { sections: [], items: [], page: 1, hasMore: false, nextPageUrl: undefined } : {}),
      }));

      try {
        const res: DiscoverFeedResult = await loadDiscoverFeed(
          source,
          entry,
          page,
          filterOpts,
          {
            forceRefresh: mode === 'refresh',
            timeoutMs: mode === 'initial' && !pinnedByUserRef.current[currentType] ? 7000 : 12_000,
            signal: controller.signal,
            nextPageUrl,
          }
        );

        if (controller.signal.aborted) return;

        if (page === 1 && entry.kind !== 'legado_ranking_link') {
          rememberDiscoveredRanking(source, res.rankingEntry);
          schedulePersistHealth();
          if (res.items.length === 0 && mode === 'initial') {
            if (tryAutoFailover(source.id, currentType, currentSubTab)) {
              return;
            }
          } else if (res.items.length > 0) {
            autoTriesRef.current[currentType] = 0;
            setAutoSwitchHint(null);
            // Remember the working discover source automatically so next cold launch opens it directly
            if (selectedSourceRef.current[currentType] !== source.id) {
              const nextIds = { ...selectedSourceRef.current, [currentType]: source.id };
              selectedSourceRef.current = nextIds;
              setSelectedSourceIdByType(nextIds);
              void saveDiscoverPreferences({
                bookType: currentType,
                novelSourceId: nextIds.novel,
                comicSourceId: nextIds.comic,
              });
            }
          }
        }

        setFeedState((prev) => {
          if (prev.requestKey !== reqKey) return prev;
          const mergedItems =
            mode === 'more'
              ? (() => {
                  const seen = new Set(prev.items.map((x) => `${x.title}::${x.bookUrl}`));
                  const extra = res.items.filter((x) => !seen.has(`${x.title}::${x.bookUrl}`));
                  return [...prev.items, ...extra];
                })()
              : res.items;

          // If loading page N+1 returned 0 brand-new items, stop further auto-pagination
          const gotNewItems = mode !== 'more' || mergedItems.length > prev.items.length;

          return {
            requestKey: reqKey,
            loading: false,
            loadingMore: false,
            refreshing: false,
            error: null,
            sections: mode === 'more' ? prev.sections : res.sections ?? [],
            items: mergedItems,
            page,
            hasMore: res.hasMore && gotNewItems,
            nextPageUrl: gotNewItems ? res.nextPageUrl : undefined,
          };
        });
      } catch (err) {
        if (controller.signal.aborted) return;
        if (page === 1 && entry.kind !== 'legado_ranking_link') {
          schedulePersistHealth();
          if (mode === 'initial' && tryAutoFailover(source.id, currentType, currentSubTab)) {
            return;
          }
        }
        const message = err instanceof Error ? err.message : '加载失败，请稍后重试或切换其他发现源';
        setFeedState((prev) =>
          prev.requestKey !== reqKey
            ? prev
            : {
                ...prev,
                loading: false,
                loadingMore: false,
                refreshing: false,
                error: message,
              }
        );
        // Only failed pages can be retried before the rendered page number advances.
        if (mode === 'more' && abortRef.current === controller) {
          loadingMoreGuardRef.current = '';
        }
      }
    },
    [rememberDiscoveredRanking, schedulePersistHealth, tryAutoFailover]
  );

  const readFeedRequest = useEffectEvent(() => {
    if (!effectiveSource || !activeEntry) return null;
    return {
      source: effectiveSource,
      entry: activeEntry,
      filters: subTab === 'category' ? activeFilterValues : [],
    };
  });
  const sourceRules = effectiveSource?.rawJson;

  useEffect(() => {
    if (!prefsLoaded || !currentRequestKey) return;
    // A rebuilt source record with the same rules must keep its loaded pages.
    const request = readFeedRequest();
    if (!request) return;
    const { source, entry, filters } = request;

    // On first unpinned visit when the top source hasn't been verified fast yet,
    // race the top 6 candidates in parallel so the fastest domestic direct-connect source wins immediately!
    const shouldRaceFastest =
      subTab === 'rank' &&
      entry.kind !== 'legado_ranking_link' &&
      !pinnedByUserRef.current[bookType] &&
      !racedTypeRef.current[bookType] &&
      getDiscoverSourceHealth(source.id)?.status !== 'ok' &&
      activePoolRef.current.length > 1;

    if (shouldRaceFastest) {
      racedTypeRef.current[bookType] = true;
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const racePool = activePoolRef.current;

      const timer = setTimeout(() => {
        setAutoSwitchHint('正在并发竞速前 6 个源，优先连接国内最快直连源…');
        setFeedState({
          requestKey: currentRequestKey,
          loading: true,
          loadingMore: false,
          refreshing: false,
          error: null,
          sections: [],
          items: [],
          page: 1,
          hasMore: false,
        });
        void raceFastestDiscoverSource(racePool, {
          maxCandidates: 6,
          timeoutMs: 5500,
          signal: controller.signal,
          onHealthUpdate: schedulePersistHealth,
        }).then((winner) => {
          if (controller.signal.aborted) return;
          setAutoSwitchHint(null);
          if (winner) {
            rememberDiscoveredRanking(winner.source, winner.result.rankingEntry);
            const nextIds = { ...selectedSourceRef.current, [bookType]: winner.source.id };
            selectedSourceRef.current = nextIds;
            pinnedByUserRef.current = { ...pinnedByUserRef.current, [bookType]: true };
            setSelectedSourceIdByType(nextIds);
            void saveDiscoverPreferences({
              bookType,
              novelSourceId: nextIds.novel,
              comicSourceId: nextIds.comic,
            });
            const winReqKey = `${winner.source.id}|${winner.entry.id}|`;
            setFeedState({
              requestKey: winReqKey,
              loading: false,
              loadingMore: false,
              refreshing: false,
              error: null,
              sections: winner.result.sections ?? [],
              items: winner.result.items,
              page: 1,
              hasMore: winner.result.hasMore,
              nextPageUrl: winner.result.nextPageUrl,
            });
          } else {
            // Fall back to regular fetch so error card renders cleanly
            void runFetch(
              source,
              entry,
              1,
              [],
              currentRequestKey,
              'initial',
              bookType,
              subTab
            );
          }
        });
      }, 0);

      return () => {
        clearTimeout(timer);
        controller.abort();
      };
    }

    const timer = setTimeout(() => {
      void runFetch(
        source,
        entry,
        1,
        filters,
        currentRequestKey,
        'initial',
        bookType,
        subTab
      );
    }, 0);
    return () => {
      clearTimeout(timer);
      abortRef.current?.abort();
    };
  }, [
    prefsLoaded,
    currentRequestKey,
    sourceRules,
    subTab,
    bookType,
    rememberDiscoveredRanking,
    runFetch,
    schedulePersistHealth,
  ]);

  const activeSourceIndex = useMemo(() => {
    if (!activeSource) return -1;
    return activePool.findIndex((x) => x.source.id === activeSource.id);
  }, [activePool, activeSource]);

  useEffect(() => {
    if (!sourceSheetVisible || activeSourceIndex < 0) return;
    const timer = setTimeout(() => {
      sourceListRef.current?.scrollToIndex({
        index: activeSourceIndex,
        viewPosition: 0.35,
        animated: false,
      });
    }, 60);
    return () => clearTimeout(timer);
  }, [sourceSheetVisible, activeSourceIndex]);

  const currentBlindboxState =
    blindboxState?.sourceKey === blindboxSourceKey ? blindboxState : null;
  const blindboxExpanding = currentBlindboxState?.status === 'loading' ||
    currentBlindboxState?.status === 'refreshing';

  const blindboxPool: DiscoverBookItem[] = useMemo(() => {
    if (!activeSource) return [];
    const out: DiscoverBookItem[] = [];
    const seenTitle = new Set<string>();
    for (const item of [...(currentBlindboxState?.items ?? []), ...feedState.items]) {
      if (item.sourceId !== activeSource.id || item.bookType !== bookType) continue;
      const key = item.title.trim().toLowerCase();
      if (!key || seenTitle.has(key)) continue;
      seenTitle.add(key);
      out.push(item);
    }
    return out;
  }, [activeSource, bookType, currentBlindboxState?.items, feedState.items]);

  const expandBlindboxPool = useCallback(
    async (refresh = false) => {
      if (!activeSourceItem || !prefsLoaded) return;
      blindboxAbortRef.current?.abort();
      const controller = new AbortController();
      blindboxAbortRef.current = controller;
      const sourceKey = blindboxSourceKey;
      setBlindboxState((prev) => ({
        sourceKey,
        items: prev?.sourceKey === sourceKey ? prev.items : [],
        status: refresh ? 'refreshing' : 'loading',
      }));
      try {
        await gatherBlindboxCandidates(activeSourceItem, {
          forceRefresh: refresh,
          signal: controller.signal,
          onChunk: (chunk) => {
            if (controller.signal.aborted) return;
            setBlindboxState((prev) => {
              if (prev?.sourceKey !== sourceKey) return prev;
              const seen = new Set(prev.items.map((item) => item.title.trim().toLowerCase()));
              const fresh = chunk.filter((x) => {
                const k = x.title.trim().toLowerCase();
                if (!k || seen.has(k)) return false;
                seen.add(k);
                return true;
              });
              return fresh.length > 0 ? { ...prev, items: [...prev.items, ...fresh] } : prev;
            });
          },
        });
      } finally {
        if (blindboxAbortRef.current === controller) {
          blindboxAbortRef.current = null;
          if (!controller.signal.aborted) {
            setBlindboxState((prev) =>
              prev?.sourceKey === sourceKey ? { ...prev, status: 'ready' } : prev
            );
          }
        }
      }
    },
    [activeSourceItem, blindboxSourceKey, prefsLoaded]
  );

  const startBlindbox = useEffectEvent(() => {
    if (currentBlindboxState?.status !== 'ready' || currentBlindboxState.items.length < 40) {
      void expandBlindboxPool();
    }
  });

  useEffect(() => {
    if (subTab !== 'blindbox' || !prefsLoaded || !blindboxSourceKey) return;
    const timer = setTimeout(startBlindbox, 0);
    return () => {
      clearTimeout(timer);
      blindboxAbortRef.current?.abort();
    };
  }, [subTab, prefsLoaded, blindboxSourceKey]);

  const pickRandomFromPool = useCallback(
    (pool: DiscoverBookItem[], excludeUrl?: string | null): DiscoverBookItem | null => {
      if (pool.length === 0) return null;
      if (seenBlindboxRef.current.sourceKey !== blindboxSourceKey) {
        seenBlindboxRef.current = { sourceKey: blindboxSourceKey, titles: new Set() };
      }
      const seenTitles = seenBlindboxRef.current.titles;
      let unseen = pool.filter(
        (x) =>
          !seenTitles.has(x.title.trim().toLowerCase()) &&
          (!excludeUrl || x.bookUrl !== excludeUrl)
      );
      if (unseen.length === 0) {
        seenTitles.clear();
        unseen = pool.filter((x) => !excludeUrl || x.bookUrl !== excludeUrl);
      }
      const candidates = unseen.length > 0 ? unseen : pool;
      const chosen = candidates[Math.floor(Math.random() * candidates.length)] ?? null;
      if (chosen) {
        seenTitles.add(chosen.title.trim().toLowerCase());
      }
      return chosen;
    },
    [blindboxSourceKey]
  );

  const displayedBlindbox = blindboxItem
    ? blindboxPool.find(
        (item) => item.sourceId === blindboxItem.sourceId &&
          item.bookType === blindboxItem.bookType &&
          item.bookUrl === blindboxItem.bookUrl
      ) ?? null
    : null;

  // When entering blindbox (or when the pool first arrives), always pick a random book instead of index 0
  useEffect(() => {
    if (subTab !== 'blindbox' || !prefsLoaded || displayedBlindbox || blindboxPool.length === 0) return;
    const timer = setTimeout(() => {
      const chosen = pickRandomFromPool(blindboxPool);
      if (chosen) setBlindboxItem(chosen);
    }, 0);
    return () => clearTimeout(timer);
  }, [subTab, prefsLoaded, blindboxPool, displayedBlindbox, pickRandomFromPool]);

  const feedReady = subTab === 'blindbox'
    ? displayedBlindbox !== null
    : feedState.requestKey === currentRequestKey && !feedState.loading;

  useEffect(() => {
    const position = readerReturnPositionRef.current;
    if (!isFocused || !position) return;
    if (position.listKey !== scrollListKey) {
      readerReturnPositionRef.current = null;
      return;
    }
    // A landscape comic reader can return focus before the portrait grid has relaid out.
    if (!feedReady || position.width !== screenWidth) return;

    const frame = requestAnimationFrame(() => {
      if (readerReturnPositionRef.current !== position) return;
      readerReturnPositionRef.current = null;
      mainScrollOffsetRef.current = position.offset;
      mainScrollRef.current?.scrollTo({ y: position.offset, animated: false });
    });
    return () => cancelAnimationFrame(frame);
  }, [isFocused, scrollListKey, feedReady, screenWidth]);

  const handleDrawBlindbox = () => {
    if (blindboxPool.length === 0) return;
    const next = pickRandomFromPool(blindboxPool, displayedBlindbox?.bookUrl);
    if (next) setBlindboxItem(next);
    const remainingUnseen = blindboxPool.filter(
      (x) => !seenBlindboxRef.current.titles.has(x.title.trim().toLowerCase())
    ).length;
    // Proactively expand with fresh random pages/channels when unseen pool gets low
    if (remainingUnseen <= 8 && !blindboxExpanding) {
      void expandBlindboxPool();
    }
  };

  const handleSwitchBookType = (nextType: 'novel' | 'comic') => {
    if (nextType === bookType) return;
    setBookType(nextType);
    setSubTab('rank');
    setSelectedRankEntryId(null);
    setSourceCatGroupIdx(0);
    setSourceCatEntryIdx(0);
    setCategoryExpanded(false);
    setSelectedFilterValues([]);
    setBlindboxItem(null);
    seenBlindboxRef.current.titles.clear();
    setAutoSwitchHint(null);
    void saveDiscoverPreferences({
      bookType: nextType,
      novelSourceId: selectedSourceRef.current.novel,
      comicSourceId: selectedSourceRef.current.comic,
    });
  };

  const handleSelectSource = (sourceId: string) => {
    pinnedByUserRef.current[bookType] = true;
    autoTriesRef.current[bookType] = 0;
    setAutoSwitchHint(null);
    const nextIds = { ...selectedSourceRef.current, [bookType]: sourceId };
    selectedSourceRef.current = nextIds;
    setSelectedSourceIdByType(nextIds);
    if (subTab === 'blindbox') setBlindboxSourceId(sourceId);
    setSelectedRankEntryId(null);
    setSourceCatGroupIdx(0);
    setSourceCatEntryIdx(0);
    setCategoryExpanded(false);
    setSelectedFilterValues([]);
    setBlindboxItem(null);
    setSourceSheetVisible(false);
    void saveDiscoverPreferences({
      bookType,
      novelSourceId: nextIds.novel,
      comicSourceId: nextIds.comic,
    });
  };

  const handleTryNextAvailableSource = () => {
    pinnedByUserRef.current[bookType] = false;
    autoTriesRef.current[bookType] = 0;
    const currentId = effectiveSource?.id ?? '';
    const switched = tryAutoFailover(currentId, bookType, subTab);
    if (!switched) {
      Alert.alert(
        '未找到更多可用发现源',
        '建议先在「书源」页点「检测」筛掉失效源，或启用「Tickmao 扩充小说源」/「Venera 中文直连漫画源」。'
      );
    }
  };

  const handleQuickProbeSources = async () => {
    if (probingSources || activePool.length === 0) return;
    setProbingSources(true);
    try {
      const targets = activePool
        .filter((item) => getDiscoverSourceHealth(item.source.id) == null)
        .slice(0, 12);
      const batch = targets.length > 0 ? targets : activePool.slice(0, 12);

      await Promise.all(
        batch.map(async ({ source, capabilities }) => {
          const entry = getDiscoverRankChannels(capabilities)[0]?.entry;
          if (!entry) return;
          try {
            await loadDiscoverFeed(source, entry, 1, [], { forceRefresh: true, timeoutMs: 5500 });
          } catch {
            // Health failure is already recorded inside loadDiscoverFeed
          }
        })
      );
      schedulePersistHealth();
    } finally {
      setProbingSources(false);
    }
  };

  const handleRefresh = () => {
    if (subTab === 'blindbox') {
      void expandBlindboxPool(true);
      return;
    }
    if (!effectiveSource || !activeEntry || !currentRequestKey) return;
    const opts = subTab === 'category' ? activeFilterValues : [];
    void runFetch(
      effectiveSource,
      activeEntry,
      1,
      opts,
      currentRequestKey,
      'refresh',
      bookType,
      subTab
    );
  };

  const handleLoadMore = () => {
    if (
      !effectiveSource ||
      !activeEntry ||
      !currentRequestKey ||
      feedState.requestKey !== currentRequestKey ||
      feedState.loading ||
      feedState.loadingMore ||
      feedState.refreshing ||
      !feedState.hasMore
    ) {
      return;
    }
    const nextPage = feedState.page + 1;
    const guardKey = `${currentRequestKey}|p${nextPage}`;
    if (loadingMoreGuardRef.current === guardKey) return;
    loadingMoreGuardRef.current = guardKey;
    const opts = subTab === 'category' ? activeFilterValues : [];
    void runFetch(
      effectiveSource,
      activeEntry,
      nextPage,
      opts,
      currentRequestKey,
      'more',
      bookType,
      subTab,
      feedState.nextPageUrl
    );
  };

  const trackMainScrollOffset = ({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, layoutMeasurement, contentSize } = nativeEvent;
    mainScrollOffsetRef.current = Math.max(
      0,
      Math.min(contentOffset.y, contentSize.height - layoutMeasurement.height)
    );
  };

  const handleMainScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    trackMainScrollOffset(e);
    if (!isFocused || subTab === 'blindbox') return;
    if (!feedState.hasMore || feedState.loading || feedState.loadingMore || feedState.error) return;
    const { contentOffset, layoutMeasurement, contentSize } = e.nativeEvent;
    const distanceFromBottom = contentSize.height - (contentOffset.y + layoutMeasurement.height);
    if (distanceFromBottom <= 340) {
      handleLoadMore();
    }
  };

  // Close detail sheet cleanly ONLY when Discover actually blurs after navigating away
  useFocusEffect(
    useCallback(() => {
      return () => {
        setDetailBook(null);
        setDetailError(null);
        setDetailNotice(null);
        setSubmittingAction(null);
      };
    }, [])
  );

  const handleSearchAcrossSources = (item: DiscoverBookItem) => {
    setDetailError(null);
    setDetailNotice(null);
    appRouter.push({
      pathname: '/(tabs)/search',
      params: {
        q: item.title,
        type: item.bookType === 'comic' ? 'comic' : 'novel',
        nonce: String(Date.now()),
      },
    });
  };

  const handleOpenOrAddDetail = async (item: DiscoverBookItem, openImmediately: boolean) => {
    const sourceRecord = sources.find((s) => s.id === item.sourceId);
    if (!sourceRecord) {
      setDetailError('未找到对应书源配置，请点「全网换源」搜索其他书源。');
      return;
    }
    if (healthSaveTimerRef.current) {
      clearTimeout(healthSaveTimerRef.current);
      healthSaveTimerRef.current = null;
    }
    setDetailError(null);
    setDetailNotice(null);
    setSubmittingAction(openImmediately ? 'read' : 'shelf');
    const returnPosition = openImmediately
      ? { listKey: scrollListKey, width: screenWidth, offset: mainScrollOffsetRef.current }
      : null;
    try {
      const tocRes = await fetchBookInfoAndToc(sourceRecord, item.bookUrl, undefined, item.latestChapter);
      if (tocRes.chapters.length === 0) {
        throw new Error('未能解析出章节目录');
      }
      const book = buildOnlineBookFromDiscover(item, sourceRecord, tocRes, !openImmediately);
      if (openImmediately) {
        await prepareOnlinePreviewBook(book, tocRes.chapters);
        setDetailNotice(`已加载 ${tocRes.chapters.length} 章，正在打开阅读器…`);
        setSubmittingAction(null);
        readerReturnPositionRef.current = returnPosition;
        appRouter.push({ pathname: '/reader/[id]', params: { id: book.id } });
        return;
      }
      await addOnlineBook(book, tocRes.chapters);
      setDetailNotice(`已加入书架（${sourceRecord.name} · 共 ${tocRes.chapters.length} 章）`);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err || '拉取目录失败');
      setDetailError(`「${sourceRecord.name}」${reason}，可直接点「全网换源」切换其他源阅读。`);
    } finally {
      setSubmittingAction(null);
    }
  };

  const isDetailInShelf = useMemo(() => {
    if (!detailBook) return false;
    return books.some(
      (b) =>
        b.inShelf &&
        (b.bookUrl === detailBook.bookUrl ||
          (b.title === detailBook.title && b.bookType === detailBook.bookType))
    );
  }, [books, detailBook]);

  const bg = isDark ? '#000000' : '#F5F5F7';
  const cardBg = isDark ? '#1C1C1E' : '#FFFFFF';
  const pillBg = isDark ? '#2C2C2E' : '#E5E5EA';
  const subCardBg = isDark ? '#2C2C2E' : '#F2F2F7';
  const dividerColor = isDark ? '#2C2C2E' : '#E5E5EA';
  const textColor = isDark ? '#FFFFFF' : '#1C1C1E';
  const subTextColor = isDark ? '#8E8E93' : '#6E6E73';

  const gridColumns = getResponsiveGridColumns(screenWidth);
  const gridCardWidth = getResponsiveGridCardWidth(
    screenWidth,
    gridColumns,
    SCREEN_PADDING,
    GRID_GAP
  );
  const gridCoverHeight = Math.round(gridCardWidth * 1.34);

  const renderGridItem = (item: DiscoverBookItem, idx: number) => (
    <Pressable
      key={`grid:${idx}:${item.sourceId}:${item.bookUrl}`}
      onPress={() => openBookDetail(item)}
      style={[styles.gridCard, { width: gridCardWidth }]}>
      <MultiCandidateCover
        candidates={buildCoverCandidates(item, effectiveSource ?? undefined)}
        title={item.title}
        coverColor={pickCoverColor(item.title)}
        style={{ width: gridCardWidth, height: gridCoverHeight, borderRadius: 10 }}
      />
      <Text style={[styles.gridTitle, { color: textColor }]} numberOfLines={2}>
        {item.title}
      </Text>
      <Text style={[styles.gridSub, { color: subTextColor }]} numberOfLines={1}>
        {item.kind || item.author}
      </Text>
    </Pressable>
  );

  const renderRichListCard = (item: DiscoverBookItem, idx: number, rankNumber?: number) => (
    <Pressable
      key={`${rankNumber ?? 'list'}:${idx}:${item.sourceId}:${item.bookUrl}`}
      onPress={() => openBookDetail(item)}
      style={[styles.listCard, { backgroundColor: cardBg, borderColor: dividerColor }]}>
      {rankNumber != null && (
        <View
          style={[
            styles.rankBadge,
            rankNumber <= 3
              ? { backgroundColor: MEDAL_COLORS[rankNumber - 1] }
              : { backgroundColor: subCardBg },
          ]}>
          <Text
            style={[
              styles.rankBadgeText,
              { color: rankNumber <= 3 ? '#FFFFFF' : subTextColor },
            ]}>
            {rankNumber}
          </Text>
        </View>
      )}
      <MultiCandidateCover
        candidates={buildCoverCandidates(item, effectiveSource ?? undefined)}
        title={item.title}
        coverColor={pickCoverColor(item.title)}
        style={{
          width: rankNumber != null ? 56 : 66,
          height: rankNumber != null ? 76 : 90,
          borderRadius: 8,
        }}
      />
      <View style={styles.listBody}>
        <Text style={[styles.listTitle, { color: textColor }]} numberOfLines={1}>
          {item.title}
        </Text>
        <Text style={[styles.listMeta, { color: subTextColor }]} numberOfLines={1}>
          {item.author}
          {item.kind ? ` · ${item.kind}` : ''}
        </Text>
        {item.intro ? (
          <Text style={[styles.listIntro, { color: subTextColor }]} numberOfLines={2}>
            {item.intro}
          </Text>
        ) : null}
        {item.latestChapter ? (
          <Text style={[styles.listLatest, { color: subTextColor }]} numberOfLines={1}>
            最新：{item.latestChapter}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );

  const renderFeedBody = () => {
    if (!activeSource || !activeCaps) {
      return (
        <View style={[styles.emptyCard, { backgroundColor: cardBg }]}>
          <Ionicons name="sparkles-outline" size={40} color={subTextColor} />
          <Text style={[styles.emptyTitle, { color: textColor }]}>
            暂无支持精选的{bookType === 'comic' ? '漫画' : '小说'}源
          </Text>
          <Text style={[styles.emptySub, { color: subTextColor }]}>
            {bookType === 'comic'
              ? '请前往「书源」页启用任意 Venera 漫画源（如拷贝漫画、包子漫画、动漫屋等），即可自动展示精选推荐、榜单与分类。'
              : '已启用的小说源中暂未包含发现规则（exploreUrl）。请前往「书源」页启用含发现规则的小说源，或切换上方「漫画」逛漫。'}
          </Text>
          <Pressable
            onPress={() => appRouter.push('/(tabs)/sources')}
            style={styles.emptyPrimaryBtn}>
            <Text style={styles.emptyPrimaryText}>前往书源管理</Text>
          </Pressable>
        </View>
      );
    }

    if (subTab === 'blindbox') {
      if (!displayedBlindbox) {
        if (!prefsLoaded || !currentBlindboxState || blindboxExpanding || blindboxPool.length > 0) {
          return (
            <View style={styles.loadingWrap}>
              <ActivityIndicator size="large" color="#007AFF" />
              <Text style={[styles.loadingText, { color: subTextColor }]}>
                正在从「{activeSource.name}」加载盲盒候选…
              </Text>
            </View>
          );
        }
        return (
          <View style={[styles.emptyCard, { backgroundColor: cardBg }]}>
            <Text style={[styles.emptyTitle, { color: textColor }]}>
              「{activeSource.name}」暂无盲盒候选
            </Text>
            <Pressable
              onPress={handleRefresh}
              style={styles.emptyPrimaryBtn}>
              <Text style={styles.emptyPrimaryText}>重试</Text>
            </Pressable>
          </View>
        );
      }

      return (
        <View style={styles.blindboxWrap}>
          <Text style={styles.blindboxEyebrow}>✦ 闪耀之书 · 书荒占卜 ✦</Text>
          <Text style={[styles.blindboxHint, { color: subTextColor }]}>
            当前源候选 {blindboxPool.length} 部
            {blindboxExpanding ? ' · 加载中…' : ''}
          </Text>
          <View style={[styles.blindboxCard, { backgroundColor: cardBg, borderColor: dividerColor }]}>
            <MultiCandidateCover
              candidates={buildCoverCandidates(displayedBlindbox, activeSource)}
              title={displayedBlindbox.title}
              coverColor={pickCoverColor(displayedBlindbox.title)}
              style={{ width: 132, height: 178, borderRadius: 14 }}
            />
            <Text style={[styles.blindboxTitle, { color: textColor }]} numberOfLines={2}>
              {displayedBlindbox.title}
            </Text>
            <Text style={[styles.blindboxMeta, { color: subTextColor }]} numberOfLines={1}>
              {displayedBlindbox.author}
              {displayedBlindbox.kind ? ` · ${displayedBlindbox.kind}` : ''} ·{' '}
              {displayedBlindbox.sourceName}
            </Text>
            {displayedBlindbox.intro ? (
              <Text style={[styles.blindboxIntro, { color: subTextColor }]} numberOfLines={4}>
                {displayedBlindbox.intro}
              </Text>
            ) : null}
            <View style={styles.blindboxBtnRow}>
              <Pressable
                onPress={handleDrawBlindbox}
                style={[styles.blindboxGhostBtn, { borderColor: dividerColor, backgroundColor: subCardBg }]}>
                <Ionicons name="sparkles-outline" size={15} color="#007AFF" />
                <Text style={styles.blindboxGhostText}>再抽一本</Text>
              </Pressable>
              <Pressable
                onPress={() => openBookDetail(displayedBlindbox)}
                style={styles.blindboxPrimaryBtn}>
                <Text style={styles.blindboxPrimaryText}>翻开这本</Text>
              </Pressable>
            </View>
          </View>
        </View>
      );
    }

    if (
      (currentRequestKey && feedState.requestKey !== currentRequestKey) ||
      (feedState.loading && feedState.items.length === 0)
    ) {
      return (
        <View style={styles.loadingWrap}>
          <ActivityIndicator size="large" color="#007AFF" />
          <Text style={[styles.loadingText, { color: subTextColor }]}>
            {autoSwitchHint ?? `正在从「${effectiveSource?.name ?? activeSource.name}」加载内容…`}
          </Text>
        </View>
      );
    }

    if (feedState.error && feedState.items.length === 0) {
      return (
        <View style={[styles.emptyCard, { backgroundColor: cardBg }]}>
          <Ionicons name="cloud-offline-outline" size={38} color="#FF9500" />
          <Text style={[styles.emptyTitle, { color: textColor }]}>
            「{effectiveSource?.name ?? activeSource.name}」暂不可用
          </Text>
          <Text style={[styles.emptySub, { color: subTextColor }]}>{feedState.error}</Text>
          <View style={styles.errorBtnRow}>
            {activePool.length > 1 && (
              <Pressable onPress={handleTryNextAvailableSource} style={styles.emptyPrimaryBtn}>
                <Text style={styles.emptyPrimaryText}>换个可用源</Text>
              </Pressable>
            )}
            <Pressable
              onPress={handleRefresh}
              style={[styles.emptySecondaryBtn, { borderColor: dividerColor }]}>
              <Text style={[styles.emptySecondaryText, { color: textColor }]}>重试</Text>
            </Pressable>
            {activePool.length > 1 && (
              <Pressable
                onPress={() => setSourceSheetVisible(true)}
                style={[styles.emptySecondaryBtn, { borderColor: dividerColor }]}>
                <Text style={[styles.emptySecondaryText, { color: textColor }]}>手动选源</Text>
              </Pressable>
            )}
          </View>
        </View>
      );
    }

    if (subTab === 'rank' && !showRankNumbers && feedState.sections.length > 0) {
      return (
        <View style={{ gap: 18 }}>
          {feedState.sections.map((section) => (
            <View key={section.id} style={{ gap: 10 }}>
              <View style={styles.sectionHeaderRow}>
                <Text style={[styles.sectionTitle, { color: textColor }]}>{section.title}</Text>
                <Text style={[styles.sectionCount, { color: subTextColor }]}>
                  {section.items.length} 部
                </Text>
              </View>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={{ gap: 10, paddingRight: 8 }}>
                {section.items.map((item, idx) => (
                  <Pressable
                    key={`${section.id}:${idx}:${item.bookUrl}`}
                    onPress={() => openBookDetail(item)}
                    style={styles.horizCard}>
                    <MultiCandidateCover
                      candidates={buildCoverCandidates(item, activeSource)}
                      title={item.title}
                      coverColor={pickCoverColor(item.title)}
                      style={{ width: 102, height: 138, borderRadius: 10 }}
                    />
                    <Text style={[styles.gridTitle, { color: textColor }]} numberOfLines={2}>
                      {item.title}
                    </Text>
                    <Text style={[styles.gridSub, { color: subTextColor }]} numberOfLines={1}>
                      {item.kind || item.author}
                    </Text>
                  </Pressable>
                ))}
              </ScrollView>
            </View>
          ))}
        </View>
      );
    }

    if (feedState.items.length === 0) {
      return (
        <View style={[styles.emptyCard, { backgroundColor: cardBg }]}>
          <Ionicons name="book-outline" size={36} color={subTextColor} />
          <Text style={[styles.emptyTitle, { color: textColor }]}>当前频道暂无内容</Text>
          <Text style={[styles.emptySub, { color: subTextColor }]}>
            该源的此发现规则可能已失效或改版，可直接切换其他可用发现源。
          </Text>
          {activePool.length > 1 && (
            <View style={styles.errorBtnRow}>
              <Pressable onPress={handleTryNextAvailableSource} style={styles.emptyPrimaryBtn}>
                <Text style={styles.emptyPrimaryText}>换个可用源</Text>
              </Pressable>
              <Pressable
                onPress={() => setSourceSheetVisible(true)}
                style={[styles.emptySecondaryBtn, { borderColor: dividerColor }]}>
                <Text style={[styles.emptySecondaryText, { color: textColor }]}>手动选源</Text>
              </Pressable>
            </View>
          )}
        </View>
      );
    }

    return (
      <View style={{ gap: 12 }}>
        {showRankNumbers ? (
          <View style={{ gap: 10 }}>
            {feedState.items.map((item, idx) => renderRichListCard(item, idx, idx + 1))}
          </View>
        ) : bookType === 'comic' ? (
          <View style={styles.gridWrap}>
            {feedState.items.map((item, idx) => renderGridItem(item, idx))}
          </View>
        ) : (
          <View style={{ gap: 10 }}>
            {feedState.items.map((item, idx) => renderRichListCard(item, idx))}
          </View>
        )}

        {feedState.loadingMore ? (
          <View style={styles.footerStatusRow}>
            <ActivityIndicator size="small" color="#007AFF" />
            <Text style={[styles.footerStatusText, { color: subTextColor }]}>
              正在加载更多内容…
            </Text>
          </View>
        ) : feedState.error && feedState.hasMore ? (
          <Pressable onPress={handleLoadMore} style={styles.footerStatusRow}>
            <Text style={[styles.footerStatusText, { color: '#007AFF' }]}>
              加载更多失败，轻点重试
            </Text>
          </Pressable>
        ) : !feedState.hasMore ? (
          <View style={styles.footerStatusRow}>
            <Text style={[styles.footerStatusText, { color: subTextColor }]}>
              已经翻到底啦 (=^-ω-^=)
            </Text>
          </View>
        ) : feedState.nextPageUrl || activeEntry?.kind === 'legado_url' ? (
          <Pressable accessibilityRole="button" onPress={handleLoadMore} style={styles.footerStatusRow}>
            <Text style={[styles.footerStatusText, { color: '#007AFF' }]}>加载更多</Text>
          </Pressable>
        ) : (
          <View style={styles.footerStatusRow} />
        )}
      </View>
    );
  };

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: bg }]} edges={['top']}>
      {/* Top Bar: Novel/Comic Toggle + Source Selector Pill */}
      <View style={styles.header}>
        <View style={styles.headerTopRow}>
          <View style={[styles.segmentControl, { backgroundColor: pillBg }]}>
            <Pressable
              onPress={() => handleSwitchBookType('novel')}
              style={[
                styles.segmentItem,
                bookType === 'novel' && [styles.segmentItemActive, { backgroundColor: cardBg }],
              ]}>
              <Text
                style={[
                  styles.segmentText,
                  { color: bookType === 'novel' ? textColor : subTextColor },
                ]}>
                小说 ({novelDiscoverSources.length})
              </Text>
            </Pressable>
            <Pressable
              onPress={() => handleSwitchBookType('comic')}
              style={[
                styles.segmentItem,
                bookType === 'comic' && [styles.segmentItemActive, { backgroundColor: cardBg }],
              ]}>
              <Text
                style={[
                  styles.segmentText,
                  { color: bookType === 'comic' ? textColor : subTextColor },
                ]}>
                漫画 ({comicDiscoverSources.length})
              </Text>
            </Pressable>
          </View>

          <Pressable
            onPress={() => setSourceSheetVisible(true)}
            disabled={activePool.length === 0}
            style={[
              styles.sourcePill,
              {
                backgroundColor: cardBg,
                borderColor: dividerColor,
                opacity: activePool.length === 0 ? 0.5 : 1,
              },
            ]}>
            <View
              style={[
                styles.sourceDot,
                { backgroundColor: activeSource ? '#34C759' : '#8E8E93' },
              ]}
            />
            <Text style={[styles.sourcePillText, { color: textColor }]} numberOfLines={1}>
              {activeSource?.name ?? '暂无发现源'}
            </Text>
            <Ionicons name="chevron-down" size={14} color={subTextColor} />
          </Pressable>
        </View>

        <View style={styles.subTabRow}>
          {(
            [
              { id: 'rank', label: '排行' },
              { id: 'category', label: '分类' },
              { id: 'blindbox', label: '书荒盲盒' },
            ] as { id: SubTabId; label: string }[]
          ).map((t) => {
            const active = subTab === t.id;
            return (
              <Pressable
                key={t.id}
                onPress={() => {
                  setSubTab(t.id);
                  if (t.id !== 'blindbox' || !prefsLoaded) return;
                  setBlindboxSourceId(activeSource?.id ?? null);
                  if (blindboxPool.length > 0) {
                    const chosen = pickRandomFromPool(blindboxPool, displayedBlindbox?.bookUrl);
                    if (chosen) setBlindboxItem(chosen);
                  }
                }}
                style={[
                  styles.subTabBtn,
                  active
                    ? { backgroundColor: '#007AFF', borderColor: '#007AFF' }
                    : { backgroundColor: cardBg, borderColor: dividerColor },
                ]}>
                <Text
                  style={[
                    styles.subTabText,
                    { color: active ? '#FFFFFF' : subTextColor },
                  ]}>
                  {t.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      {/* Main Content */}
      <ScrollView
        ref={mainScrollRef}
        style={{ flex: 1 }}
        contentContainerStyle={styles.scrollContent}
        automaticallyAdjustContentInsets={false}
        showsVerticalScrollIndicator={false}
        onScroll={handleMainScroll}
        onScrollBeginDrag={() => {
          readerReturnPositionRef.current = null;
        }}
        onScrollEndDrag={trackMainScrollOffset}
        onMomentumScrollEnd={trackMainScrollOffset}
        scrollEventThrottle={16}
        refreshControl={
          <RefreshControl
            refreshing={subTab === 'blindbox'
              ? currentBlindboxState?.status === 'refreshing'
              : feedState.refreshing}
            onRefresh={handleRefresh}
            tintColor="#007AFF"
          />
        }>
        {subTab === 'rank' && rankChannels.length > 0 && (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.channelStrip}>
            {rankChannels.map(({ entry }) => {
              const active = entry.id === activeRankChannel?.entry.id;
              return (
                <Pressable
                  key={entry.id}
                  onPress={() => setSelectedRankEntryId(entry.id)}
                  style={[
                    styles.channelPill,
                    active
                      ? { backgroundColor: '#007AFF', borderColor: '#007AFF' }
                      : { backgroundColor: cardBg, borderColor: dividerColor },
                  ]}>
                  <Text style={[styles.channelPillText, { color: active ? '#FFFFFF' : textColor }]}>
                    {entry.title}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        )}

        {/* Source's Own Real Categories + Venera filter options */}
        {subTab === 'category' && activeSource && (
          <View style={[styles.categoryPanel, { backgroundColor: cardBg, borderColor: dividerColor }]}>
            <View style={styles.catHeaderRow}>
              <Text style={[styles.catHeaderTitle, { color: subTextColor }]} numberOfLines={1}>
                {activeSource.name} · 共 {totalSourceCategoryCount} 个分类
              </Text>
              <View style={styles.catHeaderActions}>
                {activeSourceCatGroup && activeSourceCatGroup.entries.length > 10 && (
                  <Pressable
                    onPress={() => setCategoryExpanded((v) => !v)}
                    style={[styles.genreSwapBtn, { backgroundColor: subCardBg }]}>
                    <Text style={styles.genreSwapBtnText}>
                      {categoryExpanded
                        ? '收起'
                        : `展开 (${activeSourceCatGroup.entries.length})`}
                    </Text>
                  </Pressable>
                )}
                {activePool.length > 1 && (
                  <Pressable
                    onPress={() => setSourceSheetVisible(true)}
                    style={[styles.genreSwapBtn, { backgroundColor: subCardBg }]}>
                    <Text style={styles.genreSwapBtnText}>切换源</Text>
                  </Pressable>
                )}
              </View>
            </View>

            {loadingDynamicCats && (
              <View style={styles.dynamicCatLoadingRow}>
                <ActivityIndicator size="small" color="#007AFF" />
                <Text style={[styles.genreSourceText, { color: subTextColor }]}>
                  正在抓取「{activeSource.name}」的实时分类…
                </Text>
              </View>
            )}

            {/* Multi-group strip (e.g. 题材 / 地区 / 男频 / 女频) */}
            {sourceCategoryGroups.length > 1 && (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={{ gap: 6 }}>
                {sourceCategoryGroups.map((group, gIdx) => {
                  const active =
                    (sourceCategoryGroups[sourceCatGroupIdx] ? sourceCatGroupIdx : 0) === gIdx;
                  return (
                    <Pressable
                      key={`grp:${gIdx}:${group.title}`}
                      onPress={() => {
                        setSourceCatGroupIdx(gIdx);
                        setSourceCatEntryIdx(0);
                        setSelectedFilterValues([]);
                      }}
                      style={[
                        styles.catGroupPill,
                        active
                          ? { backgroundColor: 'rgba(0,122,255,0.14)', borderColor: '#007AFF' }
                          : { backgroundColor: 'transparent', borderColor: dividerColor },
                      ]}>
                      <Text
                        style={[
                          styles.catGroupPillText,
                          { color: active ? '#007AFF' : subTextColor },
                        ]}>
                        {group.title} ({group.entries.length})
                      </Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
            )}

            {/* Source's own real category tags */}
            {activeSourceCatGroup && activeSourceCatGroup.entries.length > 0 ? (
              !categoryExpanded && activeSourceCatGroup.entries.length > 10 ? (
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={{ gap: 7 }}>
                  {activeSourceCatGroup.entries.map((entry, idx) => {
                    const active = activeEntry?.id === entry.id;
                    return (
                      <Pressable
                        key={entry.id}
                        onPress={() => {
                          autoTriesRef.current[bookType] = 0;
                          setAutoSwitchHint(null);
                          setSourceCatEntryIdx(idx);
                          setSelectedFilterValues([]);
                        }}
                        style={[
                          styles.catTag,
                          active
                            ? { backgroundColor: '#007AFF', borderColor: '#007AFF' }
                            : { backgroundColor: subCardBg, borderColor: 'transparent' },
                        ]}>
                        <Text
                          style={[
                            styles.catTagText,
                            { color: active ? '#FFFFFF' : textColor },
                          ]}>
                          {entry.title}
                        </Text>
                      </Pressable>
                    );
                  })}
                </ScrollView>
              ) : (
                <View style={styles.categoryWrap}>
                  {activeSourceCatGroup.entries.map((entry, idx) => {
                    const active = activeEntry?.id === entry.id;
                    return (
                      <Pressable
                        key={entry.id}
                        onPress={() => {
                          autoTriesRef.current[bookType] = 0;
                          setAutoSwitchHint(null);
                          setSourceCatEntryIdx(idx);
                          setSelectedFilterValues([]);
                        }}
                        style={[
                          styles.catTag,
                          active
                            ? { backgroundColor: '#007AFF', borderColor: '#007AFF' }
                            : { backgroundColor: subCardBg, borderColor: 'transparent' },
                        ]}>
                        <Text
                          style={[
                            styles.catTagText,
                            { color: active ? '#FFFFFF' : textColor },
                          ]}>
                          {entry.title}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              )
            ) : !loadingDynamicCats ? (
              <Text style={[styles.genreSourceText, { color: subTextColor }]}>
                该源未提供独立分类标签，可点右上角「切换源」浏览其他源的分类。
              </Text>
            ) : null}

            {effectiveCaps && effectiveCaps.categoryOptions.length > 0 && (() => {
              const curCatName = activeEntry?.veneraCategory ?? activeEntry?.title ?? '';
              const visibleRows = effectiveCaps.categoryOptions
                .map((group, gIdx) => ({ group, gIdx }))
                .filter(({ group }) => {
                  if (group.showWhen && group.showWhen.length > 0) {
                    if (!group.showWhen.includes(curCatName)) return false;
                  }
                  if (group.notShowWhen && group.notShowWhen.length > 0) {
                    if (group.notShowWhen.includes(curCatName)) return false;
                  }
                  return true;
                });
              if (visibleRows.length === 0) return null;
              return (
                <View style={[styles.filterRows, { borderTopColor: dividerColor }]}>
                  {visibleRows.map(({ group, gIdx }) => (
                    <ScrollView
                      key={group.id}
                      horizontal
                      showsHorizontalScrollIndicator={false}
                      contentContainerStyle={{ gap: 6 }}>
                      {group.options.map((choice) => {
                        const active = activeFilterValues[gIdx] === choice.value;
                        return (
                          <Pressable
                            key={`${group.id}:${choice.value}`}
                            onPress={() => {
                              const next = [...activeFilterValues];
                              next[gIdx] = choice.value;
                              setSelectedFilterValues(next);
                            }}
                            style={[
                              styles.filterChip,
                              active
                                ? { backgroundColor: 'rgba(0,122,255,0.14)' }
                                : { backgroundColor: 'transparent' },
                            ]}>
                            <Text
                              style={[
                                styles.filterChipText,
                                { color: active ? '#007AFF' : subTextColor },
                              ]}>
                              {choice.label}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </ScrollView>
                  ))}
                </View>
              );
            })()}
          </View>
        )}

        {renderFeedBody()}
      </ScrollView>

      {/* Source Picker Sheet */}
      <Modal
        visible={sourceSheetVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setSourceSheetVisible(false)}>
        <View style={styles.modalOverlay}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => setSourceSheetVisible(false)}
          />
          <View style={[styles.modalSheet, { backgroundColor: cardBg }]}>
            <View style={styles.modalHeader}>
              <View style={{ flex: 1 }}>
                <Text style={[styles.modalTitle, { color: textColor }]}>
                  切换{bookType === 'comic' ? '漫画' : '小说'}发现源（{activePool.length}）
                </Text>
                <Text style={[styles.modalSub, { color: subTextColor }]}>
                  可用源与专属发现规则源已自动排在前面
                </Text>
              </View>
              <Pressable
                onPress={() => void handleQuickProbeSources()}
                disabled={probingSources}
                style={[styles.probeMiniBtn, { backgroundColor: subCardBg }]}>
                {probingSources ? (
                  <ActivityIndicator size="small" color="#007AFF" />
                ) : (
                  <Text style={styles.probeMiniBtnText}>快测可用</Text>
                )}
              </Pressable>
              <Pressable onPress={() => setSourceSheetVisible(false)}>
                <Text style={{ color: subTextColor, fontSize: 14 }}>关闭</Text>
              </Pressable>
            </View>

            <FlatList
              ref={sourceListRef}
              data={activePool}
              keyExtractor={(item) => item.source.id}
              style={{ maxHeight: 420 }}
              showsVerticalScrollIndicator={false}
              initialScrollIndex={activeSourceIndex > 0 ? activeSourceIndex : undefined}
              getItemLayout={(_, index) => ({
                length: SOURCE_OPTION_HEIGHT,
                offset: SOURCE_OPTION_HEIGHT * index,
                index,
              })}
              onScrollToIndexFailed={() => undefined}
              renderItem={({ item: { source, capabilities } }) => {
                const isCurrent = activeSource?.id === source.id;
                const health = getDiscoverSourceHealth(source.id);
                return (
                  <Pressable
                    onPress={() => handleSelectSource(source.id)}
                    style={[
                      styles.sourceOptionRow,
                      {
                        backgroundColor: isCurrent ? 'rgba(0,122,255,0.10)' : subCardBg,
                        borderColor: isCurrent ? '#007AFF' : dividerColor,
                        opacity: health?.status === 'fail' && !isCurrent ? 0.55 : 1,
                      },
                    ]}>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        <Text
                          style={[styles.sourceOptionName, { color: textColor }]}
                          numberOfLines={1}>
                          {source.name}
                        </Text>
                        {isCurrent && (
                          <View style={styles.currentTag}>
                            <Text style={styles.currentTagText}>当前</Text>
                          </View>
                        )}
                        {health?.status === 'ok' && (
                          <View style={styles.healthOkTag}>
                            <Text style={styles.healthOkText}>可用</Text>
                          </View>
                        )}
                        {health?.status === 'fail' && (
                          <View style={styles.healthFailTag}>
                            <Text style={styles.healthFailText}>失效</Text>
                          </View>
                        )}
                      </View>
                      <Text
                        style={[styles.sourceOptionMeta, { color: subTextColor }]}
                        numberOfLines={1}>
                        {capabilities.summary} · {source.groupName}
                      </Text>
                    </View>
                    {health?.status === 'ok' && health.latencyMs > 0 ? (
                      <Text style={styles.latencyText}>{health.latencyMs}ms</Text>
                    ) : source.latencyMs != null && source.latencyMs > 0 ? (
                      <Text style={styles.latencyText}>{source.latencyMs}ms</Text>
                    ) : null}
                  </Pressable>
                );
              }}
            />
          </View>
        </View>
      </Modal>

      {/* Book Detail In-Screen Bottom Sheet (avoids iOS native Modal vs router.push conflicts) */}
      {detailBook && (
        <View style={[StyleSheet.absoluteFill, styles.inScreenOverlay]}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => {
              if (!submittingAction) setDetailBook(null);
            }}
          />
          <View style={[styles.modalSheet, { backgroundColor: cardBg }]}>
            <View style={styles.detailTop}>
              <MultiCandidateCover
                candidates={buildCoverCandidates(
                  detailBook,
                  sources.find((s) => s.id === detailBook.sourceId)
                )}
                title={detailBook.title}
                coverColor={pickCoverColor(detailBook.title)}
                style={{ width: 88, height: 120, borderRadius: 10 }}
              />
              <View style={{ flex: 1, minWidth: 0, gap: 5 }}>
                <Text style={[styles.detailTitle, { color: textColor }]} numberOfLines={2}>
                  {detailBook.title}
                </Text>
                <Text style={[styles.detailAuthor, { color: subTextColor }]} numberOfLines={1}>
                  {detailBook.author}
                </Text>
                <View style={styles.detailPills}>
                  <View style={[styles.detailPill, { backgroundColor: subCardBg }]}>
                    <Text style={[styles.detailPillText, { color: subTextColor }]}>
                      {detailBook.bookType === 'comic' ? '漫画' : '小说'}
                    </Text>
                  </View>
                  <View style={[styles.detailPill, { backgroundColor: subCardBg }]}>
                    <Text style={[styles.detailPillText, { color: subTextColor }]} numberOfLines={1}>
                      {detailBook.sourceName}
                    </Text>
                  </View>
                </View>
                {detailBook.kind ? (
                  <Text style={[styles.detailKind, { color: subTextColor }]} numberOfLines={1}>
                    {detailBook.kind}
                  </Text>
                ) : null}
                {detailBook.latestChapter ? (
                  <Text style={[styles.detailKind, { color: subTextColor }]} numberOfLines={1}>
                    最新：{detailBook.latestChapter}
                  </Text>
                ) : null}
              </View>
            </View>

            {detailBook.intro ? (
              <ScrollView
                style={[styles.detailIntroBox, { backgroundColor: subCardBg }]}
                showsVerticalScrollIndicator={false}>
                <Text style={[styles.detailIntroText, { color: subTextColor }]}>
                  {detailBook.intro}
                </Text>
              </ScrollView>
            ) : null}

            {submittingAction && (
              <View style={[styles.detailStatusBanner, { backgroundColor: 'rgba(0,122,255,0.10)' }]}>
                <ActivityIndicator size="small" color="#007AFF" />
                <Text style={[styles.detailStatusText, { color: '#007AFF' }]}>
                  正在从「{detailBook.sourceName}」拉取章节目录…
                </Text>
              </View>
            )}

            {detailError && !submittingAction && (
              <View style={[styles.detailStatusBanner, { backgroundColor: 'rgba(255,59,48,0.12)' }]}>
                <Ionicons name="alert-circle-outline" size={16} color="#FF3B30" />
                <Text style={[styles.detailStatusText, { color: '#FF3B30' }]}>{detailError}</Text>
              </View>
            )}

            {detailNotice && !submittingAction && (
              <View style={[styles.detailStatusBanner, { backgroundColor: 'rgba(52,199,89,0.14)' }]}>
                <Ionicons name="checkmark-circle-outline" size={16} color="#34C759" />
                <Text style={[styles.detailStatusText, { color: '#34C759' }]}>{detailNotice}</Text>
              </View>
            )}

            <View style={styles.detailActions}>
              <Pressable
                onPress={() => void handleOpenOrAddDetail(detailBook, false)}
                disabled={submittingAction != null || isDetailInShelf}
                style={[
                  styles.detailSecondaryBtn,
                  { backgroundColor: subCardBg, opacity: isDetailInShelf ? 0.65 : 1 },
                ]}>
                {submittingAction === 'shelf' ? (
                  <ActivityIndicator size="small" color="#007AFF" />
                ) : (
                  <Text style={[styles.detailSecondaryText, { color: textColor }]}>
                    {isDetailInShelf ? '✓ 已在书架' : '+ 加书架'}
                  </Text>
                )}
              </Pressable>

              <Pressable
                onPress={() => handleSearchAcrossSources(detailBook)}
                disabled={submittingAction != null}
                style={[styles.detailSecondaryBtn, { backgroundColor: subCardBg }]}>
                <Text style={[styles.detailSecondaryText, { color: '#007AFF' }]}>全网换源</Text>
              </Pressable>

              <Pressable
                onPress={() => void handleOpenOrAddDetail(detailBook, true)}
                disabled={submittingAction != null}
                style={styles.detailPrimaryBtn}>
                {submittingAction === 'read' ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <Text style={styles.detailPrimaryText}>立即阅读</Text>
                )}
              </Pressable>
            </View>
          </View>
        </View>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  header: {
    paddingHorizontal: SCREEN_PADDING,
    paddingTop: 8,
    paddingBottom: 10,
    gap: 10,
  },
  headerTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  segmentControl: {
    flexDirection: 'row',
    padding: 3,
    borderRadius: 12,
  },
  segmentItem: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 9,
  },
  segmentItemActive: {
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.08,
    shadowRadius: 2,
    elevation: 1,
  },
  segmentText: {
    fontSize: 13,
    fontWeight: '600',
  },
  sourcePill: {
    flex: 1,
    maxWidth: 185,
    height: 36,
    paddingHorizontal: 11,
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  sourceDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  sourcePillText: {
    flex: 1,
    fontSize: 12,
    fontWeight: '600',
  },
  subTabRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  subTabBtn: {
    flex: 1,
    height: 34,
    borderRadius: 11,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  subTabText: {
    fontSize: 12,
    fontWeight: '600',
  },
  scrollContent: {
    paddingHorizontal: SCREEN_PADDING,
    paddingBottom: 32,
    gap: 12,
  },
  channelStrip: {
    gap: 8,
    paddingVertical: 2,
  },
  channelPill: {
    paddingHorizontal: 13,
    paddingVertical: 7,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
  },
  channelPillText: {
    fontSize: 12,
    fontWeight: '600',
  },
  categoryPanel: {
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 12,
    gap: 10,
  },
  catHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  catHeaderTitle: {
    flex: 1,
    fontSize: 12,
    fontWeight: '600',
  },
  catHeaderActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  dynamicCatLoadingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 4,
  },
  catGroupPill: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 9,
    borderWidth: StyleSheet.hairlineWidth,
  },
  catGroupPillText: {
    fontSize: 11,
    fontWeight: '600',
  },
  categoryWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 7,
  },
  catTag: {
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
  },
  catTagText: {
    fontSize: 12,
    fontWeight: '600',
  },
  genreSourceBar: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 9,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  genreSourceText: {
    flex: 1,
    fontSize: 11,
  },
  genreSwapBtn: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 8,
  },
  genreSwapBtnText: {
    color: '#007AFF',
    fontSize: 11,
    fontWeight: '600',
  },
  filterRows: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 10,
    gap: 6,
  },
  filterChip: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
  },
  filterChipText: {
    fontSize: 12,
    fontWeight: '600',
  },
  sectionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  sectionTitle: {
    fontSize: 16,
    fontWeight: '700',
  },
  sectionCount: {
    fontSize: 12,
  },
  horizCard: {
    width: 102,
    gap: 5,
  },
  gridWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: GRID_GAP,
  },
  gridCard: {
    gap: 5,
    marginBottom: 4,
  },
  gridTitle: {
    fontSize: 12,
    fontWeight: '600',
    lineHeight: 16,
  },
  gridSub: {
    fontSize: 11,
  },
  listCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 11,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
  },
  rankBadge: {
    width: 26,
    height: 26,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rankBadgeText: {
    fontSize: 12,
    fontWeight: '800',
  },
  listBody: {
    flex: 1,
    minWidth: 0,
    gap: 4,
  },
  listTitle: {
    fontSize: 15,
    fontWeight: '700',
  },
  listMeta: {
    fontSize: 12,
  },
  listIntro: {
    fontSize: 12,
    lineHeight: 17,
  },
  listLatest: {
    fontSize: 11,
    marginTop: 2,
  },
  footerStatusRow: {
    minHeight: 52,
    paddingVertical: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  footerStatusText: {
    fontSize: 12,
    fontWeight: '500',
  },
  probeMiniBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 10,
  },
  probeMiniBtnText: {
    color: '#007AFF',
    fontSize: 12,
    fontWeight: '600',
  },
  healthOkTag: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    backgroundColor: 'rgba(52, 199, 89, 0.16)',
  },
  healthOkText: {
    color: '#34C759',
    fontSize: 10,
    fontWeight: '700',
  },
  healthFailTag: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    backgroundColor: 'rgba(255, 59, 48, 0.14)',
  },
  healthFailText: {
    color: '#FF3B30',
    fontSize: 10,
    fontWeight: '700',
  },
  loadingWrap: {
    paddingVertical: 72,
    alignItems: 'center',
    gap: 12,
  },
  loadingText: {
    fontSize: 13,
  },
  emptyCard: {
    borderRadius: 18,
    padding: 26,
    alignItems: 'center',
    marginTop: 12,
    gap: 10,
  },
  emptyTitle: {
    fontSize: 15,
    fontWeight: '700',
  },
  emptySub: {
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 20,
  },
  errorBtnRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 4,
  },
  emptyPrimaryBtn: {
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 12,
    backgroundColor: '#007AFF',
  },
  emptyPrimaryText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '600',
  },
  emptySecondaryBtn: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 12,
    borderWidth: 1,
  },
  emptySecondaryText: {
    fontSize: 13,
    fontWeight: '600',
  },
  blindboxWrap: {
    alignItems: 'center',
    paddingTop: 12,
    gap: 8,
  },
  blindboxEyebrow: {
    color: '#007AFF',
    fontSize: 13,
    fontWeight: '700',
    letterSpacing: 1.2,
  },
  blindboxHint: {
    fontSize: 12,
    textAlign: 'center',
    marginBottom: 6,
  },
  blindboxCard: {
    width: '100%',
    borderRadius: 22,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 20,
    alignItems: 'center',
    gap: 10,
  },
  blindboxTitle: {
    fontSize: 17,
    fontWeight: '700',
    textAlign: 'center',
    marginTop: 4,
  },
  blindboxMeta: {
    fontSize: 12,
  },
  blindboxIntro: {
    fontSize: 13,
    lineHeight: 20,
    textAlign: 'center',
  },
  blindboxBtnRow: {
    flexDirection: 'row',
    gap: 10,
    width: '100%',
    marginTop: 8,
  },
  blindboxGhostBtn: {
    flex: 1,
    height: 44,
    borderRadius: 13,
    borderWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  blindboxGhostText: {
    color: '#007AFF',
    fontSize: 14,
    fontWeight: '600',
  },
  blindboxPrimaryBtn: {
    flex: 1,
    height: 44,
    borderRadius: 13,
    backgroundColor: '#007AFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  blindboxPrimaryText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    justifyContent: 'flex-end',
  },
  inScreenOverlay: {
    zIndex: 50,
    backgroundColor: 'rgba(0,0,0,0.45)',
    justifyContent: 'flex-end',
  },
  detailStatusBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 12,
  },
  detailStatusText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 17,
    fontWeight: '500',
  },
  modalSheet: {
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingHorizontal: 18,
    paddingTop: 18,
    paddingBottom: 34,
    gap: 14,
    width: '100%',
    maxWidth: 620,
    alignSelf: 'center',
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  modalTitle: {
    fontSize: 16,
    fontWeight: '700',
  },
  modalSub: {
    fontSize: 12,
    marginTop: 2,
  },
  sourceOptionRow: {
    height: 60,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    borderRadius: 14,
    borderWidth: 1,
    marginBottom: 8,
  },
  sourceOptionName: {
    fontSize: 14,
    fontWeight: '700',
    flexShrink: 1,
  },
  sourceOptionMeta: {
    fontSize: 12,
    marginTop: 3,
  },
  currentTag: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    backgroundColor: '#007AFF',
  },
  currentTagText: {
    color: '#FFFFFF',
    fontSize: 10,
    fontWeight: '700',
  },
  latencyText: {
    color: '#34C759',
    fontSize: 12,
    fontWeight: '600',
  },
  detailTop: {
    flexDirection: 'row',
    gap: 14,
  },
  detailTitle: {
    fontSize: 17,
    fontWeight: '700',
    lineHeight: 22,
  },
  detailAuthor: {
    fontSize: 13,
  },
  detailPills: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  detailPill: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
    maxWidth: 160,
  },
  detailPillText: {
    fontSize: 11,
    fontWeight: '600',
  },
  detailKind: {
    fontSize: 12,
  },
  detailIntroBox: {
    maxHeight: 120,
    borderRadius: 12,
    padding: 12,
  },
  detailIntroText: {
    fontSize: 13,
    lineHeight: 20,
  },
  detailActions: {
    flexDirection: 'row',
    gap: 8,
  },
  detailSecondaryBtn: {
    flex: 1,
    height: 44,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
  },
  detailSecondaryText: {
    fontSize: 13,
    fontWeight: '600',
  },
  detailPrimaryBtn: {
    flex: 1.2,
    height: 44,
    borderRadius: 13,
    backgroundColor: '#007AFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  detailPrimaryText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
  },
});
