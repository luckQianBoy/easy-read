import { Ionicons } from '@expo/vector-icons';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import {
  buildCoverRequestHeaders,
  type CoverCandidate,
  MultiCandidateCover,
} from '@/components/BookCover';
import { pickCoverColor } from '@/constants/reader-themes';
import type { DesktopPalette } from '@/desktop/desktopTheme';
import type { AggregatedSearchBook, SearchBookCandidate } from '@/engine/legadoTypes';
import { fetchBookInfoAndToc, searchAllSources } from '@/engine/sourceRunner';
import { useLibraryStore } from '@/store/useLibraryStore';
import type { Book, BookSourceRecord } from '@/types/models';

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

export interface DesktopSearchProps {
  palette: DesktopPalette;
  initialQuery?: string;
  initialType?: 'novel' | 'comic';
  searchNonce?: number;
  onOpenBook: (bookId: string) => void;
  onGoSources: () => void;
  onNotify: (message: string) => void;
}

export function DesktopSearch({
  palette,
  initialQuery,
  initialType,
  searchNonce,
  onOpenBook,
  onGoSources,
  onNotify,
}: DesktopSearchProps) {
  const books = useLibraryStore((s) => s.books);
  const sources = useLibraryStore((s) => s.sources);
  const addOnlineBook = useLibraryStore((s) => s.addOnlineBook);
  const prepareOnlinePreviewBook = useLibraryStore((s) => s.prepareOnlinePreviewBook);

  const [query, setQuery] = useState(initialQuery ?? '');
  const [searchType, setSearchType] = useState<'novel' | 'comic'>(initialType ?? 'novel');
  const [searching, setSearching] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [results, setResults] = useState<AggregatedSearchBook[]>([]);
  const [selectedBookIdx, setSelectedBookIdx] = useState(0);
  const [selectedCandidateIdx, setSelectedCandidateIdx] = useState(0);
  const [failedKeys, setFailedKeys] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState<'read' | 'shelf' | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const handledNonceRef = useRef<number>(0);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const enabledSources = useMemo(() => sources.filter((s) => s.enabled), [sources]);
  const sourceById = useMemo(() => {
    const map = new Map<string, BookSourceRecord>();
    for (const s of sources) map.set(s.id, s);
    return map;
  }, [sources]);

  const typedSources = useMemo(
    () => enabledSources.filter((s) => s.bookType === searchType),
    [enabledSources, searchType]
  );

  const runSearch = async (overrideQuery?: string, overrideType?: 'novel' | 'comic') => {
    const q = (overrideQuery ?? query).trim();
    const activeType = overrideType ?? searchType;
    if (!q) return;

    const pool = enabledSources.filter((s) => s.bookType === activeType);
    if (pool.length === 0) {
      onNotify(`暂无已启用的${activeType === 'comic' ? '漫画' : '小说'}源，请先去书源管理启用或订阅`);
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setSearching(true);
    setResults([]);
    setSelectedBookIdx(0);
    setSelectedCandidateIdx(0);
    setFailedKeys({});
    setProgress({ done: 0, total: pool.length });

    try {
      const aggregated = await searchAllSources(pool, q, {
        concurrency: 16,
        timeoutMs: 5000,
        signal: controller.signal,
        onProgress: (done, total, list) => {
          if (controller.signal.aborted) return;
          setProgress({ done, total });
          setResults(list);
        },
      });
      if (!controller.signal.aborted) {
        setResults(aggregated);
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setSearching(false);
      }
    }
  };

  useEffect(() => {
    if (!searchNonce || searchNonce === handledNonceRef.current || !initialQuery?.trim()) return;
    handledNonceRef.current = searchNonce;
    const t = initialType === 'comic' ? 'comic' : 'novel';
    setQuery(initialQuery);
    setSearchType(t);
    void runSearch(initialQuery, t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchNonce, initialQuery, initialType]);

  const buildCovers = (
    item: AggregatedSearchBook,
    preferred?: SearchBookCandidate | null
  ): CoverCandidate[] => {
    const out: CoverCandidate[] = [];
    const seen = new Set<string>();
    const push = (uri?: string | null, sourceId?: string, bookUrl?: string) => {
      const clean = uri?.trim();
      if (!clean || !/^https?:\/\//i.test(clean) || seen.has(clean)) return;
      seen.add(clean);
      const src = sourceId ? sourceById.get(sourceId) : undefined;
      out.push({ uri: clean, headers: buildCoverRequestHeaders(clean, { sourceRecord: src, bookUrl }) });
    };
    if (preferred?.coverUrl) push(preferred.coverUrl, preferred.sourceId, preferred.bookUrl);
    if (item.coverUrl) push(item.coverUrl, item.candidates[0]?.sourceId, item.candidates[0]?.bookUrl);
    for (const c of item.candidates) push(c.coverUrl, c.sourceId, c.bookUrl);
    return out;
  };

  const selectedBook = results[selectedBookIdx] ?? results[0] ?? null;
  const activeCandidate =
    selectedBook?.candidates[selectedCandidateIdx] ?? selectedBook?.candidates[0] ?? null;

  const isInShelf = useMemo(() => {
    if (!selectedBook) return false;
    return books.some(
      (b) =>
        b.inShelf &&
        (b.bookUrl === activeCandidate?.bookUrl ||
          (b.title === selectedBook.title && b.bookType === selectedBook.bookType))
    );
  }, [books, selectedBook, activeCandidate]);

  const handleOpenOrAdd = async (openImmediately: boolean) => {
    if (!selectedBook || !activeCandidate) return;
    const sourceRecord = sourceById.get(activeCandidate.sourceId);
    if (!sourceRecord) {
      onNotify('未找到对应书源配置');
      return;
    }

    if (searching) {
      abortRef.current?.abort();
      abortRef.current = null;
      setSearching(false);
    }

    const candKey = `${activeCandidate.sourceId}:${activeCandidate.bookUrl}`;
    setSubmitting(openImmediately ? 'read' : 'shelf');
    try {
      const tocRes = await fetchBookInfoAndToc(
        sourceRecord,
        activeCandidate.bookUrl,
        undefined,
        activeCandidate.latestChapter
      );
      if (tocRes.chapters.length === 0) {
        throw new Error('未能解析出章节目录');
      }
      const book = buildOnlineBook(
        selectedBook,
        sourceRecord,
        activeCandidate,
        tocRes,
        !openImmediately
      );
      if (openImmediately) {
        await prepareOnlinePreviewBook(book, tocRes.chapters);
        onOpenBook(book.id);
      } else {
        await addOnlineBook(book, tocRes.chapters);
        onNotify(`《${book.title}》已加入书架（${sourceRecord.name} · ${tocRes.chapters.length} 章）`);
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : '拉取目录失败';
      setFailedKeys((prev) => ({ ...prev, [candKey]: reason }));
      onNotify(`「${sourceRecord.name}」不可用：${reason}，可在右侧点选其他源`);
    } finally {
      setSubmitting(null);
    }
  };

  return (
    <View style={[styles.root, { backgroundColor: palette.bg }]}>
      {/* Top Search Bar */}
      <View
        style={[
          styles.topBar,
          { backgroundColor: palette.cardBg, borderBottomColor: palette.border },
        ]}>
        <View style={[styles.typeSegment, { backgroundColor: palette.subCardBg }]}>
          {(
            [
              { id: 'novel', label: '小说' },
              { id: 'comic', label: '漫画' },
            ] as const
          ).map((opt) => {
            const active = searchType === opt.id;
            return (
              <Pressable
                key={opt.id}
                onPress={() => {
                  if (opt.id === searchType) return;
                  abortRef.current?.abort();
                  setSearching(false);
                  setSearchType(opt.id);
                  setResults([]);
                  if (query.trim()) void runSearch(query, opt.id);
                }}
                style={[styles.segBtn, active && { backgroundColor: palette.cardBg }]}>
                <Text style={[styles.segText, { color: active ? palette.text : palette.subText }]}>
                  {opt.label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        <View
          style={[
            styles.inputWrap,
            { backgroundColor: palette.subCardBg, borderColor: palette.border },
          ]}>
          <Ionicons name="search-outline" size={16} color={palette.subText} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            onSubmitEditing={() => void runSearch()}
            placeholder={`搜索全网${searchType === 'comic' ? '漫画' : '小说'}书名或作者（回车搜索）`}
            placeholderTextColor={palette.subText}
            style={[styles.input, { color: palette.text }]}
          />
          {query.length > 0 && (
            <Pressable onPress={() => setQuery('')}>
              <Ionicons name="close-circle" size={16} color={palette.subText} />
            </Pressable>
          )}
        </View>

        <Pressable
          onPress={() =>
            searching ? (abortRef.current?.abort(), setSearching(false)) : void runSearch()
          }
          style={[
            styles.searchBtn,
            { backgroundColor: searching ? palette.danger : palette.accent },
          ]}>
          <Text style={styles.searchBtnText}>{searching ? '停止' : '搜索'}</Text>
        </Pressable>

        <Text style={[styles.scopeText, { color: palette.subText }]}>
          {searching
            ? `搜索中 ${progress.done}/${progress.total} 源 · 已聚 ${results.length} 本`
            : `已启用 ${typedSources.length} 条${searchType === 'comic' ? '漫画' : '小说'}源`}
        </Text>
      </View>

      {/* Master-Detail Split Workspace */}
      {results.length === 0 ? (
        <View style={styles.emptyWrap}>
          {searching ? (
            <>
              <ActivityIndicator size="large" color={palette.accent} />
              <Text style={[styles.emptyTitle, { color: palette.text }]}>
                正在并发检索 {progress.total} 个书源…
              </Text>
            </>
          ) : (
            <>
              <Ionicons name="search-outline" size={44} color={palette.subText} />
              <Text style={[styles.emptyTitle, { color: palette.text }]}>
                {typedSources.length === 0
                  ? `暂无已启用的${searchType === 'comic' ? '漫画' : '小说'}源`
                  : '输入书名或作者开始聚合搜索'}
              </Text>
              <Text style={[styles.emptySub, { color: palette.subText }]}>
                桌面双栏模式：左侧展示搜索结果，右侧直接查看简介并自由切换书源。
              </Text>
              {typedSources.length === 0 && (
                <Pressable
                  onPress={onGoSources}
                  style={[styles.searchBtn, { backgroundColor: palette.accent, marginTop: 14 }]}>
                  <Text style={styles.searchBtnText}>前往书源管理一键订阅</Text>
                </Pressable>
              )}
            </>
          )}
        </View>
      ) : (
        <View style={styles.splitBody}>
          {/* Left Master List */}
          <ScrollView
            style={[styles.leftPane, { borderRightColor: palette.border }]}
            contentContainerStyle={styles.leftPaneInner}>
            {results.map((item, idx) => {
              const active = idx === selectedBookIdx;
              return (
                <Pressable
                  key={`${item.bookType}:${item.title}:${item.author}:${idx}`}
                  onPress={() => {
                    setSelectedBookIdx(idx);
                    setSelectedCandidateIdx(0);
                    setFailedKeys({});
                  }}
                  style={[
                    styles.resultCard,
                    {
                      backgroundColor: active ? palette.cardBg : 'transparent',
                      borderColor: active ? palette.accent : palette.border,
                    },
                  ]}>
                  <MultiCandidateCover
                    title={item.title}
                    coverColor={pickCoverColor(item.title)}
                    candidates={buildCovers(item)}
                    style={styles.resultCover}
                  />
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={[styles.resultTitle, { color: palette.text }]} numberOfLines={1}>
                      {item.title}
                    </Text>
                    <Text style={[styles.resultAuthor, { color: palette.subText }]} numberOfLines={1}>
                      {item.author}
                    </Text>
                    <View style={[styles.countBadge, { backgroundColor: palette.accentSoft }]}>
                      <Text style={{ color: palette.accent, fontSize: 11, fontWeight: '600' }}>
                        {item.candidates.length} 个可用源
                      </Text>
                    </View>
                  </View>
                </Pressable>
              );
            })}
          </ScrollView>

          {/* Right Detail & Multi-Source Picker */}
          <ScrollView style={styles.rightPane} contentContainerStyle={styles.rightPaneInner}>
            {selectedBook && (
              <View style={styles.detailCol}>
                <View
                  style={[
                    styles.heroCard,
                    { backgroundColor: palette.cardBg, borderColor: palette.border },
                  ]}>
                  <MultiCandidateCover
                    title={selectedBook.title}
                    coverColor={pickCoverColor(selectedBook.title)}
                    candidates={buildCovers(selectedBook, activeCandidate)}
                    style={styles.heroCover}
                    titleLines={3}
                    titleFontSize={13}
                  />
                  <View style={{ flex: 1, minWidth: 0, justifyContent: 'space-between' }}>
                    <View>
                      <Text style={[styles.heroTitle, { color: palette.text }]}>
                        {selectedBook.title}
                      </Text>
                      <Text style={[styles.heroAuthor, { color: palette.subText }]}>
                        {selectedBook.author}
                        {selectedBook.kind ? ` · ${selectedBook.kind}` : ''} · 当前选中：
                        {activeCandidate?.sourceName ?? '未知'}
                      </Text>
                      <Text
                        style={[styles.heroIntro, { color: palette.subText }]}
                        numberOfLines={5}>
                        {activeCandidate?.intro || selectedBook.intro || '暂无作品简介'}
                      </Text>
                    </View>

                    <View style={styles.heroActions}>
                      <Pressable
                        disabled={submitting !== null}
                        onPress={() => void handleOpenOrAdd(true)}
                        style={[styles.heroPrimaryBtn, { backgroundColor: palette.accent }]}>
                        {submitting === 'read' ? (
                          <ActivityIndicator size="small" color="#FFFFFF" />
                        ) : (
                          <Text style={styles.searchBtnText}>使用该源立即阅读</Text>
                        )}
                      </Pressable>
                      <Pressable
                        disabled={submitting !== null || isInShelf}
                        onPress={() => void handleOpenOrAdd(false)}
                        style={[
                          styles.heroSecondaryBtn,
                          {
                            borderColor: palette.border,
                            backgroundColor: palette.subCardBg,
                            opacity: isInShelf ? 0.6 : 1,
                          },
                        ]}>
                        {submitting === 'shelf' ? (
                          <ActivityIndicator size="small" color={palette.accent} />
                        ) : (
                          <Text style={{ color: palette.text, fontSize: 13, fontWeight: '600' }}>
                            {isInShelf ? '已在书架' : '+ 加入书架'}
                          </Text>
                        )}
                      </Pressable>
                    </View>
                  </View>
                </View>

                <Text style={[styles.sectionHeading, { color: palette.subText }]}>
                  可选书源（共 {selectedBook.candidates.length} 条 · 按响应速度排序）
                </Text>

                <View
                  style={[
                    styles.sourceTable,
                    { backgroundColor: palette.cardBg, borderColor: palette.border },
                  ]}>
                  {selectedBook.candidates.map((cand, cIdx) => {
                    const key = `${cand.sourceId}:${cand.bookUrl}`;
                    const selected = cIdx === selectedCandidateIdx;
                    const err = failedKeys[key];
                    return (
                      <Pressable
                        key={key}
                        onPress={() => setSelectedCandidateIdx(cIdx)}
                        style={[
                          styles.sourceRow,
                          cIdx > 0 && { borderTopWidth: 1, borderTopColor: palette.border },
                          selected && { backgroundColor: palette.accentSoft },
                        ]}>
                        <Ionicons
                          name={selected ? 'radio-button-on' : 'radio-button-off'}
                          size={18}
                          color={selected ? palette.accent : palette.subText}
                        />
                        <View style={{ flex: 1, minWidth: 0 }}>
                          <Text style={[styles.sourceName, { color: palette.text }]} numberOfLines={1}>
                            {cand.sourceName}
                          </Text>
                          <Text style={[styles.sourceLatest, { color: palette.subText }]} numberOfLines={1}>
                            {cand.latestChapter || cand.bookUrl}
                          </Text>
                          {err && (
                            <Text style={{ color: palette.danger, fontSize: 11, marginTop: 2 }}>
                              失败：{err}
                            </Text>
                          )}
                        </View>
                        <Text style={{ color: palette.success, fontSize: 12, fontWeight: '600' }}>
                          {cand.latencyMs > 0 ? `${cand.latencyMs}ms` : ''}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            )}
          </ScrollView>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  topBar: {
    paddingHorizontal: 24,
    paddingVertical: 14,
    borderBottomWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    flexWrap: 'wrap',
  },
  typeSegment: { flexDirection: 'row', padding: 3, borderRadius: 10, gap: 2 },
  segBtn: { paddingHorizontal: 14, height: 30, borderRadius: 7, justifyContent: 'center' },
  segText: { fontSize: 12, fontWeight: '600' },
  inputWrap: {
    flex: 1,
    minWidth: 240,
    maxWidth: 480,
    height: 36,
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  input: { flex: 1, fontSize: 13, paddingVertical: 0 },
  searchBtn: {
    height: 36,
    paddingHorizontal: 18,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  searchBtnText: { color: '#FFFFFF', fontSize: 13, fontWeight: '600' },
  scopeText: { fontSize: 12 },
  emptyWrap: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 },
  emptyTitle: { fontSize: 16, fontWeight: '700', marginTop: 12 },
  emptySub: { fontSize: 13, marginTop: 6, textAlign: 'center' },
  splitBody: { flex: 1, flexDirection: 'row', minHeight: 0 },
  leftPane: { width: 340, flexGrow: 0, flexShrink: 0, borderRightWidth: 1 },
  leftPaneInner: { padding: 14, gap: 8 },
  resultCard: {
    borderRadius: 12,
    borderWidth: 1,
    padding: 10,
    flexDirection: 'row',
    gap: 11,
    alignItems: 'center',
  },
  resultCover: { width: 48, height: 66, borderRadius: 7 },
  resultTitle: { fontSize: 14, fontWeight: '700' },
  resultAuthor: { fontSize: 12, marginTop: 2 },
  countBadge: {
    alignSelf: 'flex-start',
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
    marginTop: 6,
  },
  rightPane: { flex: 1 },
  rightPaneInner: { padding: 24, paddingBottom: 40 },
  detailCol: { maxWidth: 740, width: '100%', alignSelf: 'center', gap: 16 },
  heroCard: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 20,
    flexDirection: 'row',
    gap: 20,
  },
  heroCover: { width: 112, height: 152, borderRadius: 10 },
  heroTitle: { fontSize: 20, fontWeight: '700' },
  heroAuthor: { fontSize: 13, marginTop: 6 },
  heroIntro: { fontSize: 13, lineHeight: 21, marginTop: 10 },
  heroActions: { flexDirection: 'row', gap: 10, marginTop: 16 },
  heroPrimaryBtn: {
    height: 38,
    paddingHorizontal: 20,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  heroSecondaryBtn: {
    height: 38,
    paddingHorizontal: 18,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sectionHeading: { fontSize: 12, fontWeight: '600', marginTop: 4 },
  sourceTable: { borderRadius: 14, borderWidth: 1, overflow: 'hidden' },
  sourceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  sourceName: { fontSize: 13, fontWeight: '700' },
  sourceLatest: { fontSize: 12, marginTop: 2 },
});
