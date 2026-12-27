import { Ionicons } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Keyboard,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useColorScheme,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import {
  buildCoverRequestHeaders,
  type CoverCandidate,
  MultiCandidateCover,
} from '@/components/BookCover';
import { pickCoverColor } from '@/constants/reader-themes';
import type { AggregatedSearchBook, SearchBookCandidate } from '@/engine/legadoTypes';
import { fetchBookInfoAndToc, searchAllSources } from '@/engine/sourceRunner';
import { useLibraryStore } from '@/store/useLibraryStore';
import type { Book, BookSourceRecord } from '@/types/models';

const SEARCH_CACHE_TTL_MS = 5 * 60 * 1000;
const searchCache = new Map<string, { timestamp: number; results: AggregatedSearchBook[] }>();

function getCandidateKey(candidate: SearchBookCandidate): string {
  return `${candidate.sourceId}:${candidate.bookUrl}`;
}

function findNextUntriedCandidateIndex(
  candidates: SearchBookCandidate[],
  currentIdx: number,
  failedMap: Record<string, string>
): number {
  const total = candidates.length;
  for (let offset = 1; offset < total; offset++) {
    const idx = (currentIdx + offset) % total;
    const cand = candidates[idx];
    if (cand && !failedMap[getCandidateKey(cand)]) {
      return idx;
    }
  }
  return -1;
}

function buildOnlineBook(
  item: AggregatedSearchBook,
  sourceRecord: BookSourceRecord,
  candidate: SearchBookCandidate,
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
    candidate.bookUrl.split('').reduce((acc, c) => (acc * 31 + c.charCodeAt(0)) | 0, 7)
  ).toString(36);
  return {
    id: `online_${sourceRecord.id}_${hash}`,
    title: item.title,
    author: item.author,
    bookType: item.bookType,
    origin: 'online',
    inShelf,
    sourceId: sourceRecord.id,
    sourceName: sourceRecord.name,
    bookUrl: candidate.bookUrl,
    coverUrl: tocRes.coverUrl ?? candidate.coverUrl ?? item.coverUrl,
    coverColor: pickCoverColor(item.title),
    intro: tocRes.intro || candidate.intro || item.intro,
    totalChapters: tocRes.chapters.length,
    currentChapterIndex: 0,
    currentPageIndex: 0,
    latestChapterTitle:
      tocRes.latestChapter ||
      candidate.latestChapter ||
      item.latestChapter ||
      tocRes.chapters[tocRes.chapters.length - 1]?.title ||
      '',
    unreadCount: 0,
    lastReadAt: now,
    createdAt: now,
  };
}

export default function SearchScreen() {
  const isDark = useColorScheme() === 'dark';
  const params = useLocalSearchParams<{ q?: string; type?: string; nonce?: string }>();
  const books = useLibraryStore((s) => s.books);
  const sources = useLibraryStore((s) => s.sources);
  const addOnlineBook = useLibraryStore((s) => s.addOnlineBook);
  const prepareOnlinePreviewBook = useLibraryStore((s) => s.prepareOnlinePreviewBook);

  const [query, setQuery] = useState('');
  const [searchType, setSearchType] = useState<'novel' | 'comic'>('novel');
  const [selectedGroup, setSelectedGroup] = useState<string>('ALL');
  const [searching, setSearching] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number }>({ done: 0, total: 0 });
  const [onlineResults, setOnlineResults] = useState<AggregatedSearchBook[]>([]);
  const [hasSearchedOnline, setHasSearchedOnline] = useState(false);
  const searchAbortRef = useRef<AbortController | null>(null);
  const handledDeepLinkRef = useRef<string>('');

  // Book Detail & Multi-Source Picker modal state
  const [detailBook, setDetailBook] = useState<AggregatedSearchBook | null>(null);
  const [selectedCandidateIndex, setSelectedCandidateIndex] = useState(0);
  const [failedSourceKeys, setFailedSourceKeys] = useState<Record<string, string>>({});
  const failedSourceKeysRef = useRef<Record<string, string>>({});
  const [submittingAction, setSubmittingAction] = useState<'read' | 'shelf' | null>(null);

  useEffect(() => {
    return () => {
      searchAbortRef.current?.abort();
    };
  }, []);

  const enabledSources = useMemo(() => sources.filter((s) => s.enabled), [sources]);
  const sourceById = useMemo(() => {
    const map = new Map<string, BookSourceRecord>();
    for (const s of sources) map.set(s.id, s);
    return map;
  }, [sources]);

  const buildBookCoverCandidates = (
    item: AggregatedSearchBook,
    preferredCandidate?: SearchBookCandidate | null
  ): CoverCandidate[] => {
    const out: CoverCandidate[] = [];
    const seen = new Set<string>();
    const pushOne = (uri: string, sourceRecord?: BookSourceRecord, bookUrl?: string) => {
      if (seen.has(uri)) return;
      seen.add(uri);
      out.push({
        uri,
        headers: buildCoverRequestHeaders(uri, { sourceRecord, bookUrl }),
      });
    };
    const push = (uri: string | null | undefined, sourceId?: string, bookUrl?: string) => {
      const clean = uri?.trim();
      if (!clean || !/^https?:\/\//i.test(clean)) return;
      const sourceRecord = sourceId ? sourceById.get(sourceId) : undefined;
      if (clean.startsWith('http://')) {
        // Try HTTPS upgrade first (works even under strict iOS ATS), then fall back to original HTTP
        pushOne(clean.replace(/^http:\/\//i, 'https://'), sourceRecord, bookUrl);
      }
      pushOne(clean, sourceRecord, bookUrl);
    };

    if (preferredCandidate?.coverUrl) {
      push(preferredCandidate.coverUrl, preferredCandidate.sourceId, preferredCandidate.bookUrl);
    }
    // Prefer HTTPS covers first, then fall back to HTTP covers across all matched sources
    for (const cand of item.candidates) {
      if (cand.coverUrl?.startsWith('https://')) {
        push(cand.coverUrl, cand.sourceId, cand.bookUrl);
      }
    }
    if (item.coverUrl) {
      push(item.coverUrl, item.candidates[0]?.sourceId, item.candidates[0]?.bookUrl);
    }
    for (const cand of item.candidates) {
      if (cand.coverUrl) {
        push(cand.coverUrl, cand.sourceId, cand.bookUrl);
      }
    }
    return out;
  };

  const novelSourceCount = useMemo(
    () => enabledSources.filter((s) => s.bookType === 'novel').length,
    [enabledSources]
  );
  const comicSourceCount = useMemo(
    () => enabledSources.filter((s) => s.bookType === 'comic').length,
    [enabledSources]
  );

  const typedEnabledSources = useMemo(
    () => enabledSources.filter((s) => s.bookType === searchType),
    [enabledSources, searchType]
  );

  const groupFilters = useMemo(() => {
    const counts = new Map<string, number>();
    for (const s of typedEnabledSources) {
      const g = s.groupName?.trim() || '默认分组';
      counts.set(g, (counts.get(g) ?? 0) + 1);
    }
    return Array.from(counts.entries()).map(([name, count]) => ({ name, count }));
  }, [typedEnabledSources]);

  const scopedSources = useMemo(() => {
    if (selectedGroup === 'ALL') return typedEnabledSources;
    return typedEnabledSources.filter((s) => (s.groupName?.trim() || '默认分组') === selectedGroup);
  }, [typedEnabledSources, selectedGroup]);

  const matchedLocalBooks = useMemo(() => {
    const byType = books.filter((b) => b.bookType === searchType);
    const q = query.trim().toLowerCase();
    if (!q) return byType;
    return byType.filter(
      (b) =>
        b.title.toLowerCase().includes(q) ||
        b.author.toLowerCase().includes(q) ||
        b.sourceName.toLowerCase().includes(q)
    );
  }, [books, query, searchType]);

  const bg = isDark ? '#000000' : '#F5F5F7';
  const cardBg = isDark ? '#1C1C1E' : '#FFFFFF';
  const inputBg = isDark ? '#2C2C2E' : '#E5E5EA';
  const sheetSubBg = isDark ? '#2C2C2E' : '#F2F2F7';
  const dividerColor = isDark ? '#2C2C2E' : '#E5E5EA';
  const textColor = isDark ? '#FFFFFF' : '#1C1C1E';
  const subTextColor = isDark ? '#8E8E93' : '#6E6E73';

  const stopOnlineSearch = () => {
    searchAbortRef.current?.abort();
    searchAbortRef.current = null;
    setSearching(false);
  };

  const handleOnlineSearch = async (
    forceRefresh = false,
    overrideGroup?: string,
    overrideType?: 'novel' | 'comic',
    overrideQuery?: string
  ) => {
    const trimmed = (overrideQuery ?? query).trim();
    if (!trimmed) return;
    Keyboard.dismiss();

    const activeType = overrideType ?? searchType;
    const activeGroup = overrideGroup ?? selectedGroup;
    const typePool = enabledSources.filter((s) => s.bookType === activeType);
    const targetSources =
      activeGroup === 'ALL'
        ? typePool
        : typePool.filter((s) => (s.groupName?.trim() || '默认分组') === activeGroup);

    if (targetSources.length === 0) {
      Alert.alert(
        activeType === 'comic' ? '暂无已启用的漫画源' : '暂无已启用的小说源',
        `请先在「书源」页导入并启用${activeType === 'comic' ? '漫画' : '小说'}书源。`
      );
      return;
    }

    // Cancel any previous in-flight search immediately so sockets stay free
    searchAbortRef.current?.abort();

    const cacheKey = `${activeType}::${activeGroup}::${trimmed.toLowerCase()}::${targetSources.length}`;
    if (!forceRefresh) {
      const cached = searchCache.get(cacheKey);
      if (cached && Date.now() - cached.timestamp < SEARCH_CACHE_TTL_MS) {
        setHasSearchedOnline(true);
        setOnlineResults(cached.results);
        setSearching(false);
        return;
      }
    }

    const controller = new AbortController();
    searchAbortRef.current = controller;
    setSearching(true);
    setHasSearchedOnline(true);
    setOnlineResults([]);
    setProgress({ done: 0, total: targetSources.length });

    try {
      const results = await searchAllSources(targetSources, trimmed, {
        concurrency: Platform.OS === 'android' ? 6 : 14,
        timeoutMs: 4500,
        signal: controller.signal,
        onProgress: (done, total, aggregated) => {
          if (controller.signal.aborted) return;
          setProgress({ done, total });
          setOnlineResults(aggregated);
        },
      });
      if (!controller.signal.aborted) {
        setOnlineResults(results);
        searchCache.set(cacheKey, { timestamp: Date.now(), results });
      }
    } finally {
      if (searchAbortRef.current === controller) {
        searchAbortRef.current = null;
        setSearching(false);
      }
    }
  };

  const handleSwitchSearchType = (nextType: 'novel' | 'comic') => {
    if (nextType === searchType) return;
    stopOnlineSearch();
    setSearchType(nextType);
    setSelectedGroup('ALL');
    setOnlineResults([]);
    if (query.trim() && hasSearchedOnline) {
      void handleOnlineSearch(false, 'ALL', nextType);
    }
  };

  useEffect(() => {
    const q = typeof params.q === 'string' ? params.q.trim() : '';
    if (!q) return;
    const targetType: 'novel' | 'comic' = params.type === 'comic' ? 'comic' : 'novel';
    const token = `${params.nonce ?? ''}|${targetType}|${q}`;
    if (handledDeepLinkRef.current === token) return;
    handledDeepLinkRef.current = token;
    const timer = setTimeout(() => {
      setQuery(q);
      setSearchType(targetType);
      setSelectedGroup('ALL');
      void handleOnlineSearch(false, 'ALL', targetType, q);
    }, 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.q, params.type, params.nonce]);

  const openBookDetail = (item: AggregatedSearchBook) => {
    // Stop lingering slow search requests so fetching TOC for this book gets full bandwidth!
    if (searching) {
      stopOnlineSearch();
    }
    setDetailBook(item);
    setSelectedCandidateIndex(0);
    failedSourceKeysRef.current = {};
    setFailedSourceKeys({});
    setSubmittingAction(null);
  };

  const handleFetchWithCandidate = async (
    item: AggregatedSearchBook,
    candidateIdx: number,
    openImmediately: boolean
  ) => {
    const candidate = item.candidates[candidateIdx];
    const sourceRecord = candidate ? sources.find((s) => s.id === candidate.sourceId) : null;
    if (!candidate || !sourceRecord) {
      Alert.alert('无法加载', '未找到对应书源配置');
      return;
    }

    const candKey = getCandidateKey(candidate);
    setSubmittingAction(openImmediately ? 'read' : 'shelf');

    try {
      const tocRes = await fetchBookInfoAndToc(sourceRecord, candidate.bookUrl, undefined, candidate.latestChapter);
      if (tocRes.chapters.length === 0) {
        throw new Error('未能解析出章节目录');
      }

      if (failedSourceKeysRef.current[candKey]) {
        const nextFailed = { ...failedSourceKeysRef.current };
        delete nextFailed[candKey];
        failedSourceKeysRef.current = nextFailed;
        setFailedSourceKeys(nextFailed);
      }

      const book = buildOnlineBook(item, sourceRecord, candidate, tocRes, !openImmediately);

      if (openImmediately) {
        // Preview/read directly WITHOUT adding to bookshelf unless it is already in shelf
        await prepareOnlinePreviewBook(book, tocRes.chapters);
        setDetailBook(null);
        router.push({ pathname: '/reader/[id]', params: { id: book.id } });
      } else {
        await addOnlineBook(book, tocRes.chapters);
        Alert.alert(
          '已加入书架',
          `已使用「${sourceRecord.name}」加入书架（共 ${tocRes.chapters.length} 章）。`
        );
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : '拉取目录失败';
      const nextFailed = { ...failedSourceKeysRef.current, [candKey]: reason };
      failedSourceKeysRef.current = nextFailed;
      setFailedSourceKeys(nextFailed);

      const nextIdx = findNextUntriedCandidateIndex(item.candidates, candidateIdx, nextFailed);

      if (nextIdx >= 0) {
        const nextCandidate = item.candidates[nextIdx];
        Alert.alert(
          `书源「${sourceRecord.name}」不可用`,
          `${reason}\n\n你可以直接在下方列表中选择其他书源，或点「试下一个源」（下一个：${nextCandidate.sourceName}）。`,
          [
            { text: '手动选源', style: 'cancel' },
            {
              text: '试下一个源',
              onPress: () => {
                setSelectedCandidateIndex(nextIdx);
                void handleFetchWithCandidate(item, nextIdx, openImmediately);
              },
            },
          ]
        );
      } else {
        Alert.alert(
          `书源「${sourceRecord.name}」不可用`,
          item.candidates.length > 1
            ? `${reason}\n\n所有候选书源均已尝试且不可用。`
            : reason
        );
      }
    } finally {
      setSubmittingAction(null);
    }
  };

  const activeCandidate =
    detailBook?.candidates[selectedCandidateIndex] ?? detailBook?.candidates[0] ?? null;

  const isDetailInShelf = useMemo(() => {
    if (!detailBook) return false;
    return books.some(
      (b) =>
        b.inShelf &&
        (b.bookUrl === activeCandidate?.bookUrl ||
          (b.title === detailBook.title && b.bookType === detailBook.bookType))
    );
  }, [books, detailBook, activeCandidate]);

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: bg }]} edges={['top']}>
      <View style={styles.header}>
        <Text style={[styles.title, { color: textColor }]}>聚合搜索</Text>
        <Text style={[styles.subtitle, { color: subTextColor }]}>
          当前仅搜{searchType === 'comic' ? '漫画' : '小说'}源（{scopedSources.length} 条）· 快源优先
        </Text>
      </View>

      {/* Novel / Comic Segmented Toggle */}
      <View style={styles.segmentWrap}>
        <View style={[styles.segmentControl, { backgroundColor: inputBg }]}>
          <Pressable
            onPress={() => handleSwitchSearchType('novel')}
            style={[
              styles.segmentItem,
              searchType === 'novel' && [styles.segmentItemActive, { backgroundColor: cardBg }],
            ]}>
            <Text
              style={[
                styles.segmentText,
                { color: searchType === 'novel' ? textColor : subTextColor },
              ]}>
              小说 ({novelSourceCount})
            </Text>
          </Pressable>
          <Pressable
            onPress={() => handleSwitchSearchType('comic')}
            style={[
              styles.segmentItem,
              searchType === 'comic' && [styles.segmentItemActive, { backgroundColor: cardBg }],
            ]}>
            <Text
              style={[
                styles.segmentText,
                { color: searchType === 'comic' ? textColor : subTextColor },
              ]}>
              漫画 ({comicSourceCount})
            </Text>
          </Pressable>
        </View>
      </View>

      <View style={styles.searchRow}>
        <View style={[styles.inputBox, { backgroundColor: inputBg }]}>
          <Ionicons name="search" size={16} color={subTextColor} />
          <TextInput
            value={query}
            onChangeText={(text) => {
              setQuery(text);
              if (!text.trim()) {
                stopOnlineSearch();
                setHasSearchedOnline(false);
                setOnlineResults([]);
              }
            }}
            onSubmitEditing={() => void handleOnlineSearch(false)}
            placeholder={
              searchType === 'comic'
                ? '输入漫画名或作者，回车搜漫画…'
                : '输入小说名或作者，回车搜小说…'
            }
            placeholderTextColor={subTextColor}
            style={[styles.input, { color: textColor }]}
            returnKeyType="search"
            clearButtonMode="while-editing"
          />
        </View>
        <Pressable
          onPress={() => (searching ? stopOnlineSearch() : void handleOnlineSearch(true))}
          disabled={!searching && !query.trim()}
          style={({ pressed }) => [
            styles.searchBtn,
            searching && { backgroundColor: '#FF3B30' },
            !searching && !query.trim() && { opacity: 0.6 },
            pressed && { opacity: 0.85 },
          ]}>
          <Text style={styles.searchBtnText}>{searching ? '停止' : '搜索'}</Text>
        </Pressable>
      </View>

      {/* Group Scope Filter Pills */}
      {groupFilters.length > 1 && (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={styles.groupFilterScroll}
          contentContainerStyle={styles.groupFilterRow}>
          <Pressable
            onPress={() => {
              setSelectedGroup('ALL');
              if (query.trim() && hasSearchedOnline) void handleOnlineSearch(false, 'ALL');
            }}
            style={[
              styles.groupPill,
              { backgroundColor: selectedGroup === 'ALL' ? '#007AFF' : cardBg },
            ]}>
            <Text
              style={[
                styles.groupPillText,
                { color: selectedGroup === 'ALL' ? '#FFFFFF' : textColor },
              ]}>
              全部 ({typedEnabledSources.length})
            </Text>
          </Pressable>
          {groupFilters.map((g) => {
            const active = selectedGroup === g.name;
            return (
              <Pressable
                key={g.name}
                onPress={() => {
                  setSelectedGroup(g.name);
                  if (query.trim() && hasSearchedOnline) void handleOnlineSearch(false, g.name);
                }}
                style={[
                  styles.groupPill,
                  { backgroundColor: active ? '#007AFF' : cardBg },
                ]}>
                <Text
                  style={[
                    styles.groupPillText,
                    { color: active ? '#FFFFFF' : textColor },
                  ]}>
                  {g.name} ({g.count})
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      )}

      {searching && (
        <View style={styles.progressRow}>
          <ActivityIndicator size="small" color="#007AFF" />
          <Text style={[styles.progressText, { color: subTextColor }]}>
            极速检索中 {progress.done} / {progress.total}（已命中 {onlineResults.length} 本 · 搜到即可点击）
          </Text>
        </View>
      )}

      {hasSearchedOnline ? (
        <FlatList
          data={onlineResults}
          keyExtractor={(item) => item.key}
          contentContainerStyle={styles.listContent}
          ListHeaderComponent={
            <Text style={[styles.sectionLabel, { color: subTextColor }]}>
              书源聚合结果（{onlineResults.length}）· 点击查看简介与选源
            </Text>
          }
          ListEmptyComponent={
            searching ? undefined : (
              <View style={[styles.emptyCard, { backgroundColor: cardBg }]}>
                <Text style={[styles.emptyTitle, { color: textColor }]}>未搜到匹配书籍</Text>
                <Text style={[styles.emptySub, { color: subTextColor }]}>
                  可能当前启用的书源已失效、需登录或使用复杂 JS 脚本。可到「书源」页点「调试」排查单个书源。
                </Text>
              </View>
            )
          }
          renderItem={({ item }) => (
            <Pressable
              onPress={() => openBookDetail(item)}
              style={({ pressed }) => [
                styles.card,
                { backgroundColor: cardBg },
                pressed && { opacity: 0.82 },
              ]}>
              <View style={styles.searchCardRow}>
                <MultiCandidateCover
                  title={item.title}
                  coverColor={pickCoverColor(item.title)}
                  candidates={buildBookCoverCandidates(item)}
                  style={styles.resultCover}
                  titleLines={2}
                  titleFontSize={11}
                />

                <View style={{ flex: 1 }}>
                  <View style={styles.cardTop}>
                    <Text style={[styles.bookTitle, { color: textColor, flex: 1 }]} numberOfLines={1}>
                      {item.title}
                    </Text>
                    <View style={styles.badge}>
                      <Text style={styles.badgeText}>{item.candidates.length} 个源</Text>
                    </View>
                  </View>

                  <Text style={[styles.bookMeta, { color: subTextColor }]} numberOfLines={1}>
                    {item.author}
                    {item.kind ? ` · ${item.kind}` : ''}
                  </Text>

                  {item.latestChapter ? (
                    <Text style={[styles.latestText, { color: subTextColor }]} numberOfLines={1}>
                      最新：{item.latestChapter}
                    </Text>
                  ) : null}

                  {item.intro ? (
                    <Text style={[styles.introText, { color: subTextColor }]} numberOfLines={2}>
                      {item.intro}
                    </Text>
                  ) : null}
                </View>
              </View>
            </Pressable>
          )}
        />
      ) : (
        <FlatList
          data={matchedLocalBooks}
          keyExtractor={(item) => item.id}
          contentContainerStyle={styles.listContent}
          ListHeaderComponent={
            <Text style={[styles.sectionLabel, { color: subTextColor }]}>
              {query.trim() ? `书架本地匹配（${matchedLocalBooks.length}）` : '最近在读'}
            </Text>
          }
          ListEmptyComponent={
              <View style={[styles.emptyCard, { backgroundColor: cardBg }]}>
                <Text style={[styles.emptyTitle, { color: textColor }]}>
                  书架内无匹配{searchType === 'comic' ? '漫画' : '小说'}
                </Text>
                <Text style={[styles.emptySub, { color: subTextColor }]}>
                  点击右上角蓝色「搜索」按钮，即可并发检索已启用的 {scopedSources.length} 个
                  {searchType === 'comic' ? '漫画' : '小说'}源。
                </Text>
              </View>
          }
          renderItem={({ item }) => (
            <Pressable
              onPress={() => router.push({ pathname: '/reader/[id]', params: { id: item.id } })}
              style={({ pressed }) => [
                styles.card,
                { backgroundColor: cardBg },
                pressed && { opacity: 0.8 },
              ]}>
              <View style={styles.cardTop}>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.bookTitle, { color: textColor }]} numberOfLines={1}>
                    {item.title}
                  </Text>
                  <Text style={[styles.bookMeta, { color: subTextColor }]} numberOfLines={1}>
                    {item.author} · {item.sourceName}
                  </Text>
                </View>
                <View style={styles.badge}>
                  <Text style={styles.badgeText}>
                    {item.bookType === 'comic' ? '漫画' : item.bookType === 'audio' ? '有声' : '小说'}
                  </Text>
                </View>
              </View>
              <Text style={[styles.latestText, { color: subTextColor }]} numberOfLines={1}>
                {item.latestChapterTitle}
              </Text>
            </Pressable>
          )}
        />
      )}

      {/* Book Detail & Multi-Source Picker Modal */}
      <Modal
        visible={detailBook != null}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setDetailBook(null)}>
        {detailBook && (
          <SafeAreaView style={[styles.detailSafe, { backgroundColor: bg }]}>
            {/* Top Bar */}
            <View style={[styles.detailHeader, { borderBottomColor: dividerColor }]}>
              <Text style={[styles.detailHeaderTitle, { color: textColor }]} numberOfLines={1}>
                书籍详情
              </Text>
              <Pressable
                onPress={() => setDetailBook(null)}
                style={[styles.closeBtn, { backgroundColor: sheetSubBg }]}
                hitSlop={8}>
                <Ionicons name="close" size={18} color={textColor} />
              </Pressable>
            </View>

            <ScrollView
              contentContainerStyle={styles.detailScroll}
              showsVerticalScrollIndicator={false}>
              {/* Book Hero Card */}
              <View style={[styles.heroCard, { backgroundColor: cardBg }]}>
                <View style={styles.heroRow}>
                  <MultiCandidateCover
                    title={detailBook.title}
                    coverColor={pickCoverColor(detailBook.title)}
                    candidates={buildBookCoverCandidates(detailBook, activeCandidate)}
                    style={styles.heroCover}
                    titleLines={3}
                    titleFontSize={13}
                  />

                  <View style={{ flex: 1, justifyContent: 'space-between' }}>
                    <View>
                      <Text style={[styles.heroTitle, { color: textColor }]}>
                        {detailBook.title}
                      </Text>
                      <Text style={[styles.heroAuthor, { color: subTextColor }]}>
                        {detailBook.author}
                        {detailBook.kind ? ` · ${detailBook.kind}` : ''}
                      </Text>
                    </View>
                    <View style={styles.heroSourceTag}>
                      <Text style={styles.heroSourceTagText} numberOfLines={1}>
                        当前选中：{activeCandidate?.sourceName ?? '未知书源'}
                      </Text>
                    </View>
                  </View>
                </View>

                {/* Intro */}
                <View style={[styles.introBox, { borderTopColor: dividerColor }]}>
                  <Text style={[styles.introLabel, { color: subTextColor }]}>内容简介</Text>
                  <Text style={[styles.introBody, { color: textColor }]}>
                    {activeCandidate?.intro || detailBook.intro || '暂无书籍简介'}
                  </Text>
                </View>
              </View>

              {/* Source Picker List */}
              <Text style={[styles.pickerHeading, { color: subTextColor }]}>
                选择书源（共 {detailBook.candidates.length} 个可用源 · 按响应速度排序）
              </Text>
              <View style={[styles.sourceListCard, { backgroundColor: cardBg }]}>
                {detailBook.candidates.map((cand, idx) => {
                  const isSelected = idx === selectedCandidateIndex;
                  const candKey = `${cand.sourceId}:${cand.bookUrl}`;
                  const errText = failedSourceKeys[candKey];
                  return (
                    <Pressable
                      key={candKey}
                      onPress={() => setSelectedCandidateIndex(idx)}
                      style={[
                        styles.sourcePickRow,
                        idx > 0 && {
                          borderTopWidth: StyleSheet.hairlineWidth,
                          borderTopColor: dividerColor,
                        },
                        isSelected && { backgroundColor: 'rgba(0,122,255,0.08)' },
                      ]}>
                      <Ionicons
                        name={isSelected ? 'checkmark-circle' : 'ellipse-outline'}
                        size={20}
                        color={isSelected ? '#007AFF' : subTextColor}
                      />
                      <View style={{ flex: 1 }}>
                        <View style={styles.sourcePickTop}>
                          <Text
                            style={[
                              styles.sourcePickName,
                              { color: isSelected ? '#007AFF' : textColor },
                            ]}
                            numberOfLines={1}>
                            {cand.sourceName}
                          </Text>
                          <Text style={[styles.sourcePickLatency, { color: subTextColor }]}>
                            {cand.latencyMs}ms
                          </Text>
                        </View>
                        <Text
                          style={[styles.sourcePickLatest, { color: subTextColor }]}
                          numberOfLines={1}>
                          {cand.latestChapter || cand.bookUrl}
                        </Text>
                        {errText ? (
                          <Text style={styles.sourcePickErr} numberOfLines={1}>
                            上次失败：{errText}
                          </Text>
                        ) : null}
                      </View>
                    </Pressable>
                  );
                })}
              </View>
            </ScrollView>

            {/* Bottom Action Footer */}
            <View
              style={[
                styles.detailFooter,
                { backgroundColor: cardBg, borderTopColor: dividerColor },
              ]}>
              <Pressable
                onPress={() =>
                  void handleFetchWithCandidate(detailBook, selectedCandidateIndex, false)
                }
                disabled={submittingAction != null}
                style={[styles.footerSecondaryBtn, { backgroundColor: sheetSubBg }]}>
                {submittingAction === 'shelf' ? (
                  <ActivityIndicator size="small" color={textColor} />
                ) : (
                  <Text style={[styles.footerSecondaryText, { color: textColor }]}>
                    {isDetailInShelf ? '✓ 已在书架' : '+ 加入书架'}
                  </Text>
                )}
              </Pressable>
              <Pressable
                onPress={() =>
                  void handleFetchWithCandidate(detailBook, selectedCandidateIndex, true)
                }
                disabled={submittingAction != null}
                style={styles.footerPrimaryBtn}>
                {submittingAction === 'read' ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <Text style={styles.footerPrimaryText}>开始阅读</Text>
                )}
              </Pressable>
            </View>
          </SafeAreaView>
        )}
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  header: { paddingHorizontal: 18, paddingTop: 8, paddingBottom: 10 },
  title: { fontSize: 28, fontWeight: '700', letterSpacing: -0.4 },
  subtitle: { fontSize: 12, marginTop: 3 },
  segmentWrap: { paddingHorizontal: 16, paddingBottom: 10 },
  segmentControl: {
    flexDirection: 'row',
    borderRadius: 12,
    padding: 3,
    height: 38,
  },
  segmentItem: {
    flex: 1,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentItemActive: {
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.08,
    shadowRadius: 3,
    elevation: 2,
  },
  segmentText: { fontSize: 13, fontWeight: '600' },
  searchRow: {
    paddingHorizontal: 16,
    paddingBottom: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  inputBox: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    height: 40,
    borderRadius: 12,
  },
  input: { flex: 1, fontSize: 14, paddingVertical: 0 },
  searchBtn: {
    height: 40,
    paddingHorizontal: 16,
    borderRadius: 12,
    backgroundColor: '#007AFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  searchBtnText: { color: '#FFFFFF', fontSize: 14, fontWeight: '600' },
  groupFilterScroll: { maxHeight: 36, marginBottom: 8 },
  groupFilterRow: { paddingHorizontal: 16, gap: 8, alignItems: 'center' },
  groupPill: {
    paddingHorizontal: 12,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
  },
  groupPillText: { fontSize: 12, fontWeight: '600' },
  progressRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 18,
    paddingBottom: 10,
  },
  progressText: { fontSize: 12 },
  listContent: { paddingHorizontal: 16, paddingBottom: 24 },
  sectionLabel: { fontSize: 12, fontWeight: '600', marginBottom: 8, paddingHorizontal: 4 },
  card: { borderRadius: 16, padding: 13, marginBottom: 10 },
  searchCardRow: { flexDirection: 'row', gap: 12 },
  resultCover: { width: 58, height: 80, borderRadius: 8 },
  resultCoverFallback: {
    width: 58,
    height: 80,
    borderRadius: 8,
    padding: 6,
    justifyContent: 'flex-end',
  },
  resultCoverText: { color: '#FFFFFF', fontSize: 11, fontWeight: '700' },
  cardTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  bookTitle: { fontSize: 15, fontWeight: '600' },
  bookMeta: { fontSize: 12, marginTop: 3 },
  badge: {
    backgroundColor: 'rgba(0,122,255,0.12)',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
  },
  badgeText: { color: '#007AFF', fontSize: 11, fontWeight: '600' },
  latestText: { fontSize: 12, marginTop: 5 },
  introText: { fontSize: 12, marginTop: 4, lineHeight: 17, opacity: 0.85 },
  emptyCard: { borderRadius: 16, padding: 18, alignItems: 'center' },
  emptyTitle: { fontSize: 14, fontWeight: '600' },
  emptySub: { fontSize: 12, textAlign: 'center', marginTop: 6, lineHeight: 18 },

  // Detail Modal
  detailSafe: { flex: 1 },
  detailHeader: {
    height: 52,
    paddingHorizontal: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  detailHeaderTitle: { fontSize: 17, fontWeight: '700' },
  closeBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
  },
  detailScroll: {
    padding: 16,
    paddingBottom: 28,
    width: '100%',
    maxWidth: 760,
    alignSelf: 'center',
  },
  heroCard: { borderRadius: 18, padding: 16 },
  heroRow: { flexDirection: 'row', gap: 14 },
  heroCover: { width: 82, height: 112, borderRadius: 10 },
  heroCoverFallback: {
    width: 82,
    height: 112,
    borderRadius: 10,
    padding: 8,
    justifyContent: 'flex-end',
  },
  heroCoverText: { color: '#FFFFFF', fontSize: 13, fontWeight: '700' },
  heroTitle: { fontSize: 19, fontWeight: '700', lineHeight: 25 },
  heroAuthor: { fontSize: 13, marginTop: 5 },
  heroSourceTag: {
    alignSelf: 'flex-start',
    backgroundColor: 'rgba(0,122,255,0.12)',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 8,
    marginTop: 8,
  },
  heroSourceTagText: { color: '#007AFF', fontSize: 12, fontWeight: '600' },
  introBox: {
    marginTop: 14,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  introLabel: { fontSize: 12, fontWeight: '600', marginBottom: 6 },
  introBody: { fontSize: 14, lineHeight: 22 },
  pickerHeading: {
    fontSize: 12,
    fontWeight: '600',
    marginTop: 18,
    marginBottom: 8,
    paddingHorizontal: 4,
  },
  sourceListCard: { borderRadius: 16, overflow: 'hidden' },
  sourcePickRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  sourcePickTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  sourcePickName: { fontSize: 14, fontWeight: '600', flex: 1 },
  sourcePickLatency: { fontSize: 11 },
  sourcePickLatest: { fontSize: 12, marginTop: 3 },
  sourcePickErr: { fontSize: 11, color: '#FF3B30', marginTop: 3 },
  detailFooter: {
    flexDirection: 'row',
    gap: 12,
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 16,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  footerSecondaryBtn: {
    flex: 1,
    height: 46,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  footerSecondaryText: { fontSize: 15, fontWeight: '600' },
  footerPrimaryBtn: {
    flex: 1.4,
    height: 46,
    borderRadius: 14,
    backgroundColor: '#007AFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  footerPrimaryText: { color: '#FFFFFF', fontSize: 15, fontWeight: '700' },
});
