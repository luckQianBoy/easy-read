import { Ionicons } from '@expo/vector-icons';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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

import {
  buildCoverRequestHeaders,
  type CoverCandidate,
  MultiCandidateCover,
} from '@/components/BookCover';
import { pickCoverColor } from '@/constants/reader-themes';
import {
  loadDiscoverSourceHealthMap,
  saveDiscoverSourceHealthMap,
} from '@/db/database';
import type { DesktopPalette } from '@/desktop/desktopTheme';
import {
  type DiscoverableSourceItem,
  exportDiscoverSourceHealth,
  getDiscoverRankChannels,
  getDiscoverSourceHealth,
  hydrateDiscoverSourceHealth,
  listDiscoverableSources,
  loadDiscoverFeed,
  loadSourceCategoryGroups,
} from '@/engine/discoverService';
import type { DiscoverBookItem, DiscoverCategoryGroup, DiscoverEntry } from '@/engine/discoverTypes';
import { fetchBookInfoAndToc } from '@/engine/sourceRunner';
import { useLibraryStore } from '@/store/useLibraryStore';
import type { Book, BookSourceRecord } from '@/types/models';

type SubTab = 'rank' | 'category';

function buildBookFromDiscover(
  item: DiscoverBookItem,
  source: BookSourceRecord,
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
  const safeId = source.id.replace(/[^a-zA-Z0-9_-]/g, '_');
  return {
    id: `online_${safeId}_${hash}`,
    title: item.title,
    author: item.author,
    bookType: item.bookType,
    origin: 'online',
    inShelf,
    sourceId: source.id,
    sourceName: source.name,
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

export interface DesktopDiscoverProps {
  palette: DesktopPalette;
  onOpenBook: (bookId: string) => void;
  onCrossSourceSearch: (title: string, type: 'novel' | 'comic') => void;
  onGoSources: () => void;
  onNotify: (message: string) => void;
}

export function DesktopDiscover({
  palette,
  onOpenBook,
  onCrossSourceSearch,
  onGoSources,
  onNotify,
}: DesktopDiscoverProps) {
  const { width } = useWindowDimensions();
  const libraryReady = useLibraryStore((s) => s.ready);
  const sources = useLibraryStore((s) => s.sources);
  const addOnlineBook = useLibraryStore((s) => s.addOnlineBook);
  const prepareOnlinePreviewBook = useLibraryStore((s) => s.prepareOnlinePreviewBook);

  const [healthVersion, setHealthVersion] = useState(0);
  const [probingSources, setProbingSources] = useState(false);
  const [sourceQuery, setSourceQuery] = useState('');
  const healthSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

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
    void loadDiscoverSourceHealthMap()
      .then((healthMap) => {
        if (cancelled) return;
        hydrateDiscoverSourceHealth(healthMap);
        setHealthVersion((v) => v + 1);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      if (healthSaveTimerRef.current) clearTimeout(healthSaveTimerRef.current);
    };
  }, [libraryReady]);

  const novelPool = useMemo(() => {
    void healthVersion;
    return listDiscoverableSources(sources, 'novel');
  }, [sources, healthVersion]);
  const comicPool = useMemo(() => {
    void healthVersion;
    return listDiscoverableSources(sources, 'comic');
  }, [sources, healthVersion]);

  const [bookType, setBookType] = useState<'novel' | 'comic'>(() =>
    comicPool.length > 0 && novelPool.length === 0 ? 'comic' : 'novel'
  );
  const [subTab, setSubTab] = useState<SubTab>('rank');
  const [selectedSourceId, setSelectedSourceId] = useState<string | null>(null);
  const [sourceModalOpen, setSourceModalOpen] = useState(false);
  const [selectedRankId, setSelectedRankId] = useState<string | null>(null);
  const [catGroupIdx, setCatGroupIdx] = useState(0);
  const [catEntryIdx, setCatEntryIdx] = useState(0);
  const [dynamicGroups, setDynamicGroups] = useState<{
    sourceId: string;
    groups: DiscoverCategoryGroup[] | null;
  }>({ sourceId: '', groups: null });

  const [items, setItems] = useState<DiscoverBookItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [nextPageUrl, setNextPageUrl] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);

  const [detailItem, setDetailItem] = useState<DiscoverBookItem | null>(null);
  const [submitting, setSubmitting] = useState<'read' | 'shelf' | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const activePool: DiscoverableSourceItem[] = bookType === 'comic' ? comicPool : novelPool;
  const activeItem = useMemo(() => {
    if (activePool.length === 0) return null;
    if (selectedSourceId) {
      const hit = activePool.find((x) => x.source.id === selectedSourceId);
      if (hit) return hit;
    }
    return activePool[0];
  }, [activePool, selectedSourceId]);

  const activeSource = activeItem?.source ?? null;
  const activeCaps = activeItem?.capabilities ?? null;

  const rankChannels = useMemo(
    () => (activeCaps ? getDiscoverRankChannels(activeCaps) : []),
    [activeCaps]
  );
  const activeRankEntry =
    rankChannels.find((c) => c.entry.id === selectedRankId)?.entry ?? rankChannels[0]?.entry ?? null;

  useEffect(() => {
    if (subTab !== 'category' || !activeSource || !activeCaps?.hasDynamicCategories) return;
    if (dynamicGroups.sourceId === activeSource.id && dynamicGroups.groups) return;
    const ctrl = new AbortController();
    void loadSourceCategoryGroups(activeSource, activeCaps, {
      timeoutMs: 8000,
      signal: ctrl.signal,
    })
      .then((groups) => {
        if (!ctrl.signal.aborted) {
          setDynamicGroups({ sourceId: activeSource.id, groups });
        }
      })
      .catch(() => undefined);
    return () => ctrl.abort();
  }, [subTab, activeSource, activeCaps, dynamicGroups]);

  const catGroups: DiscoverCategoryGroup[] = useMemo(() => {
    if (!activeSource || !activeCaps) return [];
    const base =
      dynamicGroups.sourceId === activeSource.id && dynamicGroups.groups
        ? dynamicGroups.groups
        : activeCaps.categoryGroups;
    if (base.length > 0) return base;
    const fallback =
      activeCaps.rankEntries.length > 0 ? activeCaps.rankEntries : activeCaps.featuredEntries;
    return fallback.length > 0 ? [{ title: '频道', entries: fallback }] : [];
  }, [activeSource, activeCaps, dynamicGroups]);

  const activeCatGroup = catGroups[catGroupIdx] ?? catGroups[0] ?? null;
  const activeCatEntry =
    activeCatGroup?.entries[catEntryIdx] ?? activeCatGroup?.entries[0] ?? null;

  const activeEntry: DiscoverEntry | null =
    subTab === 'rank' ? activeRankEntry : activeCatEntry;

  const fetchFeed = useCallback(
    async (targetPage: number, pageUrl?: string) => {
      if (!activeSource || !activeEntry) return;
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;

      if (targetPage === 1) {
        setLoading(true);
        setError(null);
      } else {
        setLoadingMore(true);
      }
      try {
        const res = await loadDiscoverFeed(activeSource, activeEntry, targetPage, [], {
          timeoutMs: 9000,
          signal: ctrl.signal,
          nextPageUrl: pageUrl,
        });
        if (ctrl.signal.aborted) return;
        const flat =
          res.items.length > 0
            ? res.items
            : (res.sections ?? []).flatMap((s) => s.items);
        setItems((prev) => (targetPage === 1 ? flat : [...prev, ...flat]));
        setPage(targetPage);
        setHasMore(res.hasMore);
        setNextPageUrl(res.nextPageUrl);
        schedulePersistHealth();
      } catch (err) {
        if (!ctrl.signal.aborted) {
          setError(err instanceof Error ? err.message : '加载精选内容失败');
          schedulePersistHealth();
        }
      } finally {
        if (abortRef.current === ctrl) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [activeSource, activeEntry, schedulePersistHealth]
  );

  const handleQuickProbeSources = useCallback(async () => {
    if (probingSources || activePool.length === 0) return;
    setProbingSources(true);
    try {
      const targets = activePool
        .filter((item) => getDiscoverSourceHealth(item.source.id) == null)
        .slice(0, 16);
      const batch = targets.length > 0 ? targets : activePool.slice(0, 16);

      await Promise.all(
        batch.map(async ({ source, capabilities }) => {
          const entry = getDiscoverRankChannels(capabilities)[0]?.entry;
          if (!entry) return;
          try {
            await loadDiscoverFeed(source, entry, 1, [], { forceRefresh: true, timeoutMs: 5500 });
          } catch {
            // Failure is already recorded in discover health map
          }
        })
      );
      schedulePersistHealth();
    } finally {
      setProbingSources(false);
    }
  }, [probingSources, activePool, schedulePersistHealth]);

  const activeSourceHealth = useMemo(() => {
    void healthVersion;
    return activeSource ? getDiscoverSourceHealth(activeSource.id) : null;
  }, [activeSource, healthVersion]);

  const activeSourceLatencyMs =
    activeSourceHealth?.status === 'ok' && activeSourceHealth.latencyMs > 0
      ? activeSourceHealth.latencyMs
      : activeSource?.latencyMs != null && activeSource.latencyMs > 0
        ? activeSource.latencyMs
        : null;

  const filteredModalPool = useMemo(() => {
    const q = sourceQuery.trim().toLowerCase();
    if (!q) return activePool;
    return activePool.filter(
      ({ source, capabilities }) =>
        source.name.toLowerCase().includes(q) ||
        (source.groupName || '').toLowerCase().includes(q) ||
        capabilities.summary.toLowerCase().includes(q)
    );
  }, [activePool, sourceQuery]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      await Promise.resolve();
      if (cancelled) return;
      setItems([]);
      setPage(1);
      setHasMore(false);
      setNextPageUrl(undefined);
      if (activeSource && activeEntry) {
        void fetchFeed(1);
      }
    })();
    return () => {
      cancelled = true;
      abortRef.current?.abort();
    };
  }, [activeSource, activeEntry, fetchFeed]);

  const buildCover = (item: DiscoverBookItem): CoverCandidate[] => {
    const clean = item.coverUrl?.trim();
    if (!clean || !/^https?:\/\//i.test(clean)) return [];
    return [
      {
        uri: clean,
        headers: buildCoverRequestHeaders(clean, {
          sourceRecord: activeSource ?? undefined,
          bookUrl: item.bookUrl,
        }),
      },
    ];
  };

  const handleDetailAction = async (openImmediately: boolean) => {
    if (!detailItem) return;
    const sourceRecord = sources.find((s) => s.id === detailItem.sourceId) ?? activeSource;
    if (!sourceRecord) {
      onNotify('未找到该源配置，可点全网换源搜索');
      return;
    }
    setSubmitting(openImmediately ? 'read' : 'shelf');
    try {
      const tocRes = await fetchBookInfoAndToc(
        sourceRecord,
        detailItem.bookUrl,
        undefined,
        detailItem.latestChapter
      );
      if (tocRes.chapters.length === 0) throw new Error('未能解析出章节目录');
      const book = buildBookFromDiscover(detailItem, sourceRecord, tocRes, !openImmediately);
      if (openImmediately) {
        await prepareOnlinePreviewBook(book, tocRes.chapters);
        setDetailItem(null);
        onOpenBook(book.id);
      } else {
        await addOnlineBook(book, tocRes.chapters);
        onNotify(`《${book.title}》已加入书架`);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '加载目录失败，可尝试全网换源');
    } finally {
      setSubmitting(null);
    }
  };

  const contentWidth = Math.max(480, Math.min(1160, width - 260));
  const cols = contentWidth >= 980 ? 6 : contentWidth >= 780 ? 5 : contentWidth >= 580 ? 4 : 3;
  const gap = 16;
  const cardWidth = Math.floor((contentWidth - gap * (cols - 1)) / cols);

  return (
    <View style={[styles.root, { backgroundColor: palette.bg }]}>
      {/* Top Toolbar */}
      <View
        style={[
          styles.toolbar,
          { backgroundColor: palette.cardBg, borderBottomColor: palette.border },
        ]}>
        <View style={styles.toolbarGroup}>
          <Text style={[styles.title, { color: palette.text }]}>精选发现</Text>
          <View style={[styles.segmented, { backgroundColor: palette.subCardBg }]}>
            {(
              [
                { id: 'novel', label: `小说 (${novelPool.length})` },
                { id: 'comic', label: `漫画 (${comicPool.length})` },
              ] as const
            ).map((opt) => {
              const active = bookType === opt.id;
              return (
                <Pressable
                  key={opt.id}
                  onPress={() => {
                    setBookType(opt.id);
                    setSelectedSourceId(null);
                    setSelectedRankId(null);
                    setCatGroupIdx(0);
                    setCatEntryIdx(0);
                  }}
                  style={[styles.segBtn, active && { backgroundColor: palette.cardBg }]}>
                  <Text style={[styles.segText, { color: active ? palette.text : palette.subText }]}>
                    {opt.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <View style={[styles.segmented, { backgroundColor: palette.subCardBg }]}>
            {(
              [
                { id: 'rank', label: '榜单频道' },
                { id: 'category', label: '源分类' },
              ] as const
            ).map((opt) => {
              const active = subTab === opt.id;
              return (
                <Pressable
                  key={opt.id}
                  onPress={() => setSubTab(opt.id)}
                  style={[styles.segBtn, active && { backgroundColor: palette.cardBg }]}>
                  <Text style={[styles.segText, { color: active ? palette.text : palette.subText }]}>
                    {opt.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        <View style={styles.toolbarGroup}>
          {activeSource && (
            <Pressable
              onPress={() => setSourceModalOpen(true)}
              style={[
                styles.toolBtn,
                { borderColor: palette.border, backgroundColor: palette.subCardBg, maxWidth: 290 },
              ]}>
              <View
                style={[
                  styles.statusDot,
                  {
                    backgroundColor:
                      activeSourceHealth?.status === 'fail'
                        ? '#FF3B30'
                        : activeSourceHealth?.status === 'ok' || activeSourceLatencyMs != null
                          ? '#28A745'
                          : palette.subText,
                  },
                ]}
              />
              <Text style={[styles.segText, { color: palette.text, flexShrink: 1 }]} numberOfLines={1}>
                {activeSource.name}
              </Text>
              {activeSourceHealth?.status === 'fail' ? (
                <Text style={[styles.latencyPill, { color: '#FF3B30' }]}>失效</Text>
              ) : activeSourceLatencyMs != null ? (
                <Text
                  style={[
                    styles.latencyPill,
                    {
                      color:
                        activeSourceLatencyMs < 800
                          ? '#28A745'
                          : activeSourceLatencyMs < 2000
                            ? '#D97706'
                            : '#FF3B30',
                    },
                  ]}>
                  {activeSourceLatencyMs}ms
                </Text>
              ) : null}
              <Ionicons name="chevron-down" size={13} color={palette.subText} />
            </Pressable>
          )}
          <Pressable
            onPress={() => void fetchFeed(1)}
            style={[styles.toolBtn, { borderColor: palette.border, backgroundColor: palette.cardBg }]}>
            <Ionicons name="refresh-outline" size={14} color={palette.text} />
            <Text style={[styles.segText, { color: palette.text }]}>刷新</Text>
          </Pressable>
        </View>
      </View>

      {/* Channel / Category Strip */}
      {activeSource && (
        <View
          style={[
            styles.subBar,
            { backgroundColor: palette.cardBg, borderBottomColor: palette.border },
          ]}>
          {subTab === 'rank' ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow}>
              {rankChannels.map(({ entry }) => {
                const active = activeRankEntry?.id === entry.id;
                return (
                  <Pressable
                    key={entry.id}
                    onPress={() => setSelectedRankId(entry.id)}
                    style={[
                      styles.chip,
                      {
                        backgroundColor: active ? palette.accent : palette.subCardBg,
                      },
                    ]}>
                    <Text style={{ fontSize: 12, fontWeight: '600', color: active ? '#FFFFFF' : palette.text }}>
                      {entry.title}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          ) : (
            <View style={{ gap: 8 }}>
              {catGroups.length > 1 && (
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow}>
                  {catGroups.map((g, idx) => {
                    const active = idx === catGroupIdx;
                    return (
                      <Pressable
                        key={`${g.title}:${idx}`}
                        onPress={() => {
                          setCatGroupIdx(idx);
                          setCatEntryIdx(0);
                        }}
                        style={[
                          styles.chip,
                          { backgroundColor: active ? palette.accentSoft : 'transparent' },
                        ]}>
                        <Text
                          style={{
                            fontSize: 12,
                            fontWeight: '700',
                            color: active ? palette.accent : palette.subText,
                          }}>
                          {g.title}
                        </Text>
                      </Pressable>
                    );
                  })}
                </ScrollView>
              )}
              {activeCatGroup && (
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow}>
                  {activeCatGroup.entries.map((entry, idx) => {
                    const active = idx === catEntryIdx;
                    return (
                      <Pressable
                        key={entry.id}
                        onPress={() => setCatEntryIdx(idx)}
                        style={[
                          styles.chip,
                          { backgroundColor: active ? palette.accent : palette.subCardBg },
                        ]}>
                        <Text
                          style={{
                            fontSize: 12,
                            fontWeight: '600',
                            color: active ? '#FFFFFF' : palette.text,
                          }}>
                          {entry.title}
                        </Text>
                      </Pressable>
                    );
                  })}
                </ScrollView>
              )}
            </View>
          )}
        </View>
      )}

      {/* Feed Content */}
      <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollInner}>
        <View style={styles.centeredWrap}>
          {!activeSource ? (
            <View style={[styles.emptyCard, { backgroundColor: palette.cardBg, borderColor: palette.border }]}>
              <Ionicons name="sparkles-outline" size={40} color={palette.subText} />
              <Text style={[styles.emptyTitle, { color: palette.text }]}>
                暂无支持精选的{bookType === 'comic' ? '漫画' : '小说'}源
              </Text>
              <Text style={[styles.emptySub, { color: palette.subText }]}>
                先前往「书源管理」一键订阅 Tickmao 小说源或 Venera 漫画源即可逛精选榜单与分类。
              </Text>
              <Pressable
                onPress={onGoSources}
                style={[styles.primaryBtn, { backgroundColor: palette.accent, marginTop: 14 }]}>
                <Text style={styles.primaryBtnText}>前往书源管理</Text>
              </Pressable>
            </View>
          ) : loading && items.length === 0 ? (
            <View style={styles.loadingBox}>
              <ActivityIndicator size="large" color={palette.accent} />
              <Text style={[styles.emptySub, { color: palette.subText, marginTop: 10 }]}>
                正在从「{activeSource.name}」加载内容…
              </Text>
            </View>
          ) : error && items.length === 0 ? (
            <View style={[styles.emptyCard, { backgroundColor: palette.cardBg, borderColor: palette.border }]}>
              <Text style={[styles.emptyTitle, { color: palette.text }]}>加载失败</Text>
              <Text style={[styles.emptySub, { color: palette.subText }]}>{error}</Text>
              <View style={{ flexDirection: 'row', gap: 10, marginTop: 14 }}>
                <Pressable
                  onPress={() => void fetchFeed(1)}
                  style={[styles.toolBtn, { borderColor: palette.border }]}>
                  <Text style={[styles.segText, { color: palette.text }]}>重试</Text>
                </Pressable>
                <Pressable
                  onPress={() => setSourceModalOpen(true)}
                  style={[styles.primaryBtn, { backgroundColor: palette.accent }]}>
                  <Text style={styles.primaryBtnText}>切换其他源</Text>
                </Pressable>
              </View>
            </View>
          ) : (
            <>
              <View style={[styles.gridWrap, { gap }]}>
                {items.map((item, idx) => (
                  <Pressable
                    key={`${idx}:${item.sourceId}:${item.bookUrl}`}
                    onPress={() => setDetailItem(item)}
                    style={[styles.gridCard, { width: cardWidth }]}>
                    <MultiCandidateCover
                      candidates={buildCover(item)}
                      title={item.title}
                      coverColor={pickCoverColor(item.title)}
                      style={{ width: cardWidth, height: Math.round(cardWidth * 1.35), borderRadius: 10 }}
                    />
                    <Text style={[styles.cardTitle, { color: palette.text }]} numberOfLines={2}>
                      {item.title}
                    </Text>
                    <Text style={[styles.cardSub, { color: palette.subText }]} numberOfLines={1}>
                      {item.author || item.kind}
                    </Text>
                  </Pressable>
                ))}
              </View>

              {hasMore && (
                <View style={styles.loadMoreRow}>
                  <Pressable
                    disabled={loadingMore}
                    onPress={() => void fetchFeed(page + 1, nextPageUrl)}
                    style={[
                      styles.toolBtn,
                      { borderColor: palette.border, backgroundColor: palette.cardBg, paddingHorizontal: 22 },
                    ]}>
                    {loadingMore ? (
                      <ActivityIndicator size="small" color={palette.accent} />
                    ) : (
                      <Text style={[styles.segText, { color: palette.text }]}>加载下一页</Text>
                    )}
                  </Pressable>
                </View>
              )}
            </>
          )}
        </View>
      </ScrollView>

      {/* Centered Source Picker Dialog */}
      <Modal
        visible={sourceModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setSourceModalOpen(false)}>
        <View style={styles.dialogBackdrop}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setSourceModalOpen(false)} />
          <View
            style={[
              styles.dialogBox,
              {
                backgroundColor: palette.cardBg,
                borderColor: palette.border,
                maxWidth: 540,
                maxHeight: '80%',
              },
            ]}>
            <View style={styles.dialogHeader}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={[styles.dialogTitle, { color: palette.text }]}>
                  切换{bookType === 'comic' ? '漫画' : '小说'}发现源（{activePool.length}）
                </Text>
                <Text style={{ color: palette.subText, fontSize: 11, marginTop: 2 }}>
                  可用源与低延迟源已自动排在前面，可点右侧「快测可用」批量测速
                </Text>
              </View>
              <Pressable
                onPress={() => void handleQuickProbeSources()}
                disabled={probingSources}
                style={[
                  styles.probeBtn,
                  { backgroundColor: palette.accentSoft, borderColor: palette.border },
                ]}>
                {probingSources ? (
                  <ActivityIndicator size="small" color={palette.accent} />
                ) : (
                  <Text style={{ color: palette.accent, fontSize: 12, fontWeight: '600' }}>
                    快测可用
                  </Text>
                )}
              </Pressable>
              <Pressable onPress={() => setSourceModalOpen(false)} hitSlop={8}>
                <Ionicons name="close" size={20} color={palette.subText} />
              </Pressable>
            </View>

            <View
              style={[
                styles.modalSearchBox,
                { backgroundColor: palette.subCardBg, borderColor: palette.border },
              ]}>
              <Ionicons name="search-outline" size={14} color={palette.subText} />
              <TextInput
                value={sourceQuery}
                onChangeText={setSourceQuery}
                placeholder="筛选发现源名称或分组…"
                placeholderTextColor={palette.subText}
                style={[styles.modalSearchInput, { color: palette.text }]}
              />
              {sourceQuery.length > 0 && (
                <Pressable onPress={() => setSourceQuery('')} hitSlop={6}>
                  <Ionicons name="close-circle" size={15} color={palette.subText} />
                </Pressable>
              )}
            </View>

            <ScrollView style={{ maxHeight: 420 }}>
              {filteredModalPool.map(({ source, capabilities }) => {
                const current = source.id === activeSource?.id;
                const health = getDiscoverSourceHealth(source.id);
                const latencyMs =
                  health?.status === 'ok' && health.latencyMs > 0
                    ? health.latencyMs
                    : source.latencyMs != null && source.latencyMs > 0
                      ? source.latencyMs
                      : null;
                const isFailed = health?.status === 'fail' || source.latencyMs === -1;
                const latencyColor =
                  latencyMs == null
                    ? palette.subText
                    : latencyMs < 800
                      ? '#28A745'
                      : latencyMs < 2000
                        ? '#D97706'
                        : '#FF3B30';

                return (
                  <Pressable
                    key={source.id}
                    onPress={() => {
                      setSelectedSourceId(source.id);
                      setSelectedRankId(null);
                      setCatGroupIdx(0);
                      setCatEntryIdx(0);
                      setSourceModalOpen(false);
                    }}
                    style={[
                      styles.sourcePickRow,
                      {
                        borderBottomColor: palette.border,
                        opacity: isFailed && !current ? 0.55 : 1,
                      },
                      current && { backgroundColor: palette.accentSoft },
                    ]}>
                    <View style={{ flex: 1, minWidth: 0, marginRight: 10 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        <Text
                          style={{
                            color: current ? palette.accent : palette.text,
                            fontSize: 13,
                            fontWeight: current ? '700' : '600',
                            flexShrink: 1,
                          }}
                          numberOfLines={1}>
                          {source.name}
                        </Text>
                        {current && (
                          <View style={[styles.badgePill, { backgroundColor: palette.accentSoft }]}>
                            <Text style={{ color: palette.accent, fontSize: 10, fontWeight: '700' }}>
                              当前
                            </Text>
                          </View>
                        )}
                        {health?.status === 'ok' && (
                          <View style={[styles.badgePill, { backgroundColor: 'rgba(40,167,69,0.14)' }]}>
                            <Text style={{ color: '#28A745', fontSize: 10, fontWeight: '700' }}>
                              可用
                            </Text>
                          </View>
                        )}
                        {isFailed && (
                          <View style={[styles.badgePill, { backgroundColor: 'rgba(255,59,48,0.14)' }]}>
                            <Text style={{ color: '#FF3B30', fontSize: 10, fontWeight: '700' }}>
                              失效
                            </Text>
                          </View>
                        )}
                      </View>
                      <Text
                        style={{ color: palette.subText, fontSize: 11, marginTop: 2 }}
                        numberOfLines={1}>
                        {capabilities.summary}
                        {source.groupName ? ` · ${source.groupName}` : ''}
                      </Text>
                    </View>

                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      {latencyMs != null ? (
                        <Text style={{ color: latencyColor, fontSize: 12, fontWeight: '700' }}>
                          {latencyMs}ms
                        </Text>
                      ) : isFailed ? (
                        <Text style={{ color: '#FF3B30', fontSize: 11, fontWeight: '600' }}>
                          超时/失效
                        </Text>
                      ) : (
                        <Text style={{ color: palette.subText, fontSize: 11 }}>未测速</Text>
                      )}
                      {current && <Ionicons name="checkmark" size={16} color={palette.accent} />}
                    </View>
                  </Pressable>
                );
              })}
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* Centered Book Detail Dialog */}
      <Modal
        visible={detailItem !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setDetailItem(null)}>
        <View style={styles.dialogBackdrop}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setDetailItem(null)} />
          {detailItem && (
            <View
              style={[
                styles.detailDialog,
                { backgroundColor: palette.cardBg, borderColor: palette.border },
              ]}>
              <View style={styles.detailTop}>
                <MultiCandidateCover
                  candidates={buildCover(detailItem)}
                  title={detailItem.title}
                  coverColor={pickCoverColor(detailItem.title)}
                  style={{ width: 100, height: 136, borderRadius: 10 }}
                />
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={[styles.dialogTitle, { color: palette.text }]}>{detailItem.title}</Text>
                  <Text style={[styles.cardSub, { color: palette.subText, marginTop: 4 }]}>
                    {detailItem.author} · {detailItem.sourceName}
                  </Text>
                  <ScrollView style={{ maxHeight: 110, marginTop: 8 }}>
                    <Text style={{ color: palette.subText, fontSize: 12, lineHeight: 19 }}>
                      {detailItem.intro || '暂无作品简介'}
                    </Text>
                  </ScrollView>
                </View>
              </View>

              <View style={styles.detailActions}>
                <Pressable
                  onPress={() => {
                    const target = detailItem;
                    setDetailItem(null);
                    onCrossSourceSearch(target.title, target.bookType === 'comic' ? 'comic' : 'novel');
                  }}
                  style={[styles.toolBtn, { borderColor: palette.border }]}>
                  <Text style={[styles.segText, { color: palette.text }]}>全网换源</Text>
                </Pressable>
                <Pressable
                  disabled={submitting !== null}
                  onPress={() => void handleDetailAction(false)}
                  style={[styles.toolBtn, { borderColor: palette.border }]}>
                  {submitting === 'shelf' ? (
                    <ActivityIndicator size="small" color={palette.accent} />
                  ) : (
                    <Text style={[styles.segText, { color: palette.text }]}>+ 加入书架</Text>
                  )}
                </Pressable>
                <Pressable
                  disabled={submitting !== null}
                  onPress={() => void handleDetailAction(true)}
                  style={[styles.primaryBtn, { backgroundColor: palette.accent }]}>
                  {submitting === 'read' ? (
                    <ActivityIndicator size="small" color="#FFFFFF" />
                  ) : (
                    <Text style={styles.primaryBtnText}>立即阅读</Text>
                  )}
                </Pressable>
              </View>
            </View>
          )}
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  toolbar: {
    paddingHorizontal: 24,
    paddingVertical: 14,
    borderBottomWidth: 1,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  toolbarGroup: { flexDirection: 'row', alignItems: 'center', gap: 10, flexWrap: 'wrap' },
  title: { fontSize: 18, fontWeight: '700' },
  segmented: { flexDirection: 'row', padding: 3, borderRadius: 10, gap: 2 },
  segBtn: { paddingHorizontal: 11, height: 28, borderRadius: 7, justifyContent: 'center' },
  segText: { fontSize: 12, fontWeight: '600' },
  toolBtn: {
    height: 34,
    paddingHorizontal: 12,
    borderRadius: 9,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    maxWidth: 220,
  },
  primaryBtn: {
    height: 34,
    paddingHorizontal: 16,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryBtnText: { color: '#FFFFFF', fontSize: 12, fontWeight: '600' },
  subBar: { paddingHorizontal: 24, paddingVertical: 10, borderBottomWidth: 1 },
  chipRow: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  chip: { paddingHorizontal: 12, height: 28, borderRadius: 14, justifyContent: 'center' },
  scroll: { flex: 1 },
  scrollInner: { padding: 24, paddingBottom: 40 },
  centeredWrap: { maxWidth: 1160, width: '100%', alignSelf: 'center' },
  emptyCard: {
    borderRadius: 18,
    borderWidth: 1,
    padding: 48,
    alignItems: 'center',
    marginTop: 28,
  },
  emptyTitle: { fontSize: 16, fontWeight: '700', marginTop: 12 },
  emptySub: { fontSize: 13, marginTop: 6, textAlign: 'center' },
  loadingBox: { alignItems: 'center', paddingVertical: 72 },
  gridWrap: { flexDirection: 'row', flexWrap: 'wrap' },
  gridCard: { marginBottom: 8 },
  cardTitle: { fontSize: 13, fontWeight: '700', marginTop: 7, lineHeight: 18 },
  cardSub: { fontSize: 11, marginTop: 2 },
  loadMoreRow: { alignItems: 'center', marginTop: 22 },
  dialogBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.48)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  dialogBox: {
    width: '100%',
    maxWidth: 460,
    borderRadius: 16,
    borderWidth: 1,
    padding: 18,
    gap: 12,
  },
  dialogHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  dialogTitle: { fontSize: 16, fontWeight: '700' },
  statusDot: { width: 7, height: 7, borderRadius: 4 },
  latencyPill: { fontSize: 11, fontWeight: '700' },
  probeBtn: {
    height: 30,
    paddingHorizontal: 12,
    borderRadius: 8,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalSearchBox: {
    height: 34,
    borderRadius: 9,
    borderWidth: 1,
    paddingHorizontal: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  modalSearchInput: {
    flex: 1,
    fontSize: 12,
    paddingVertical: 0,
  },
  badgePill: {
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 5,
  },
  sourcePickRow: {
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 8,
  },
  detailDialog: {
    width: '100%',
    maxWidth: 520,
    borderRadius: 16,
    borderWidth: 1,
    padding: 20,
    gap: 16,
  },
  detailTop: { flexDirection: 'row', gap: 16 },
  detailActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 10 },
});
