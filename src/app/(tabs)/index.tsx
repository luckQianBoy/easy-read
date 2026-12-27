import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { router } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  BackHandler,
  FlatList,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  useColorScheme,
  useWindowDimensions,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { BookCover } from '@/components/BookCover';
import { getChaptersByBookId } from '@/db/database';
import { pickAndParseLocalTxtBook } from '@/parsers/localBookImporter';
import { useLibraryStore } from '@/store/useLibraryStore';
import { useReaderStore } from '@/store/useReaderStore';
import type { Book, BookSourceRecord, Chapter } from '@/types/models';
import {
  getResponsiveGridCardWidth,
  getResponsiveGridColumns,
} from '@/utils/tabletLayout';

type ShelfFilter = 'all' | 'novel' | 'comic';

function calcProgressPercent(book: Book): number {
  if (book.totalChapters <= 1) return book.currentChapterIndex > 0 ? 100 : 0;
  return Math.min(100, Math.round(((book.currentChapterIndex + 1) / book.totalChapters) * 100));
}

export default function BookshelfScreen() {
  const isDark = useColorScheme() === 'dark';
  const { width: screenWidth } = useWindowDimensions();
  const books = useLibraryStore((s) => s.books);
  const sources = useLibraryStore((s) => s.sources);
  const addLocalBook = useLibraryStore((s) => s.addLocalBook);
  const removeBook = useLibraryStore((s) => s.removeBook);
  const checkShelfUpdates = useLibraryStore((s) => s.checkShelfUpdates);
  const checkingUpdates = useLibraryStore((s) => s.checkingShelfUpdates);
  const shelfLayout = useReaderStore((s) => s.shelfLayout);
  const setShelfLayout = useReaderStore((s) => s.setShelfLayout);
  const hideShelfCovers = useReaderStore((s) => s.hideShelfCovers);
  const [importing, setImporting] = useState(false);
  const [filter, setFilter] = useState<ShelfFilter>('all');
  const [checkStatus, setCheckStatus] = useState('');
  const [updateBookId, setUpdateBookId] = useState<string | null>(null);
  const [updateChapters, setUpdateChapters] = useState<Chapter[] | null>(null);
  const [updateChaptersError, setUpdateChaptersError] = useState(false);

  const sourceMap = useMemo(() => {
    const map = new Map<string, BookSourceRecord>();
    for (const s of sources) map.set(s.id, s);
    return map;
  }, [sources]);

  const novelCount = useMemo(
    () => books.filter((b) => b.bookType !== 'comic').length,
    [books]
  );
  const comicCount = useMemo(
    () => books.filter((b) => b.bookType === 'comic').length,
    [books]
  );

  const visibleBooks = useMemo(() => {
    if (filter === 'all') return books;
    if (filter === 'comic') return books.filter((b) => b.bookType === 'comic');
    return books.filter((b) => b.bookType !== 'comic');
  }, [books, filter]);
  const updateCount = visibleBooks.filter((book) => book.unreadCount > 0).length;
  const selectedBook = books.find((book) => book.id === updateBookId);
  const unreadChapterIndexes = selectedBook?.unreadChapterIndexes;

  useEffect(() => {
    if (!updateBookId) return;
    let active = true;
    const unread = new Set(unreadChapterIndexes);
    void getChaptersByBookId(updateBookId).then((chapters) => {
      if (active) setUpdateChapters(chapters.filter(({ chapterIndex }) => unread.has(chapterIndex)));
    }).catch(() => {
      if (active) setUpdateChaptersError(true);
    });
    return () => { active = false; };
  }, [updateBookId, unreadChapterIndexes]);

  useEffect(() => {
    if (!updateBookId) return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      setUpdateBookId(null);
      return true;
    });
    return () => back.remove();
  }, [updateBookId]);

  const bg = isDark ? '#000000' : '#F5F5F7';
  const cardBg = isDark ? '#1C1C1E' : '#FFFFFF';
  const segmentBg = isDark ? '#2C2C2E' : '#E5E5EA';
  const cardBorder = isDark ? '#2C2C2E' : '#E5E5EA';
  const textColor = isDark ? '#FFFFFF' : '#1C1C1E';
  const subTextColor = isDark ? '#8E8E93' : '#6E6E73';
  const updateColor = isDark ? '#FFAAA0' : '#AE3025';

  const handleImportTxt = async () => {
    setImporting(true);
    try {
      const result = await pickAndParseLocalTxtBook();
      if (result.canceled) return;
      if (result.error || !result.book || !result.chapters) {
        Alert.alert('导入失败', result.error ?? '未能解析该文件');
        return;
      }
      await addLocalBook(result.book, result.chapters);
      if (Platform.OS === 'ios') {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      }
      Alert.alert(
        '导入成功',
        `《${result.book.title}》已自动切分为 ${result.chapters.length} 章并加入书架。`
      );
    } finally {
      setImporting(false);
    }
  };

  const handleOpenBook = (book: Book, chapter?: Chapter) => {
    setUpdateBookId(null);
    router.push({
      pathname: '/reader/[id]',
      params: chapter ? { id: book.id, shelfChapterId: chapter.id } : { id: book.id },
    });
  };

  const handleCheckUpdates = async () => {
    setCheckStatus('');
    const { checkedCount, failedCount } = await checkShelfUpdates();
    if (checkedCount === 0) setCheckStatus('暂无可检查的在线书籍');
    else if (failedCount > 0) setCheckStatus(`${failedCount} 本检查失败`);
    else setCheckStatus('已检查');
  };

  const renderUpdateBadge = (book: Book, layout: 'grid' | 'list') => {
    if (book.unreadCount === 0) return null;
    const unit = book.bookType === 'comic' ? '话' : '章';
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`查看《${book.title}》更新的 ${book.unreadCount} ${unit}`}
        onPress={() => {
          setUpdateChapters(null);
          setUpdateChaptersError(false);
          setUpdateBookId(book.id);
        }}
        style={layout === 'grid' ? styles.gridUpdateTarget : styles.listUpdateTarget}>
        <Text style={[
          styles.updateBadge,
          layout === 'list' && { color: updateColor, backgroundColor: isDark ? '#472522' : '#FCE9E5' },
        ]}>
          更新{book.unreadCount > 99 ? '99+' : book.unreadCount}{unit}
        </Text>
      </Pressable>
    );
  };

  const handleLongPressBook = (book: Book) => {
    const unit = book.bookType === 'comic' ? '话' : '章';
    Alert.alert(book.title, `${book.author} · 共 ${book.totalChapters} ${unit}`, [
      { text: '取消', style: 'cancel' },
      {
        text: '移出书架',
        style: 'destructive',
        onPress: () => {
          void removeBook(book.id);
        },
      },
    ]);
  };

  const toggleLayout = () => {
    setShelfLayout(shelfLayout === 'grid' ? 'list' : 'grid');
  };

  const gridColumns = getResponsiveGridColumns(screenWidth);
  const gridGap = hideShelfCovers ? 10 : 12;
  const gridCardWidth = getResponsiveGridCardWidth(screenWidth, gridColumns, 16, gridGap);

  const renderGridItem = ({ item }: { item: Book }) => {
    const progress = calcProgressPercent(item);
    const unit = item.bookType === 'comic' ? '话' : '章';
    const isComic = item.bookType === 'comic';
    const srcRecord = item.sourceId ? sourceMap.get(item.sourceId) : undefined;

    if (hideShelfCovers) {
      const tagLabel = isComic ? '漫画' : item.origin === 'local' ? '本地' : '小说';
      const tagBg = isComic
        ? 'rgba(255, 107, 0, 0.14)'
        : item.origin === 'local'
          ? isDark
            ? 'rgba(255, 255, 255, 0.12)'
            : 'rgba(60, 60, 67, 0.08)'
          : 'rgba(0, 122, 255, 0.12)';
      const tagColor = isComic ? '#FF6B00' : item.origin === 'local' ? subTextColor : '#007AFF';

      return (
        <View style={[styles.gridCard, { width: gridCardWidth }]}>
          <Pressable
            onPress={() => handleOpenBook(item)}
            onLongPress={() => handleLongPressBook(item)}
            style={({ pressed }) => [
              styles.gridCompactCard,
              { backgroundColor: cardBg, borderColor: cardBorder },
              pressed && { opacity: 0.78 },
            ]}>
            <View style={[styles.gridCompactTag, { backgroundColor: tagBg }]}>
              <Text style={[styles.gridCompactTagText, { color: tagColor }]}>{tagLabel}</Text>
            </View>
            <Text style={[styles.gridTitleCompact, { color: textColor }]} numberOfLines={2}>
              {item.title}
            </Text>
            <Text style={[styles.gridSubCompact, { color: subTextColor }]} numberOfLines={1}>
              {progress > 0 ? `已读 ${progress}%` : `共 ${item.totalChapters} ${unit}`}
            </Text>
          </Pressable>
          {renderUpdateBadge(item, 'grid')}
        </View>
      );
    }

    return (
      <View style={[styles.gridCard, { width: gridCardWidth }]}>
        <Pressable
          onPress={() => handleOpenBook(item)}
          onLongPress={() => handleLongPressBook(item)}
          style={({ pressed }) => pressed && { opacity: 0.78 }}>
          <BookCover
            book={item}
            sourceRecord={srcRecord}
            variant="grid"
            showTypeTag={filter === 'all'}
          />
          <Text style={[styles.gridTitle, { color: textColor }]} numberOfLines={1}>
            {item.title}
          </Text>
          <Text style={[styles.gridSub, { color: subTextColor }]} numberOfLines={1}>
            {progress > 0 ? `已读 ${progress}%` : `共 ${item.totalChapters} ${unit}`}
          </Text>
        </Pressable>
        {renderUpdateBadge(item, 'grid')}
      </View>
    );
  };

  const renderListItem = ({ item }: { item: Book }) => {
    const progress = calcProgressPercent(item);
    const isComic = item.bookType === 'comic';
    const srcRecord = item.sourceId ? sourceMap.get(item.sourceId) : undefined;
    return (
      <View style={[styles.listCard, { backgroundColor: cardBg }]}>
        <Pressable
          onPress={() => handleOpenBook(item)}
          onLongPress={() => handleLongPressBook(item)}
          style={({ pressed }) => [
            styles.listPressable,
            hideShelfCovers && styles.listPressableCompact,
            pressed && { opacity: 0.8 },
          ]}>
          {!hideShelfCovers && (
            <BookCover book={item} sourceRecord={srcRecord} variant="list" />
          )}
          <View style={styles.listInfo}>
            <View style={styles.listRowTop}>
              <View
                style={[
                  styles.listTypeTag,
                  { backgroundColor: isComic ? 'rgba(255, 107, 0, 0.14)' : 'rgba(0, 122, 255, 0.12)' },
                ]}>
                <Text style={[styles.listTypeTagText, { color: isComic ? '#FF6B00' : '#007AFF' }]}>
                  {isComic ? '漫画' : '小说'}
                </Text>
              </View>
              <Text
                style={[
                  styles.listTitle,
                  hideShelfCovers && styles.listTitleCompact,
                  { color: textColor },
                ]}
                numberOfLines={1}>
                {item.title}
              </Text>
              <Text
                style={[
                  styles.listPercent,
                  hideShelfCovers && styles.listPercentCompact,
                  { color: subTextColor },
                ]}>
                {progress}%
              </Text>
            </View>
            <Text
              style={[
                styles.listMeta,
                hideShelfCovers && styles.listMetaCompact,
                { color: subTextColor },
              ]}
              numberOfLines={1}>
              {item.author} · {item.sourceName}
            </Text>
            <Text
              style={[
                styles.listLatest,
                hideShelfCovers && styles.listLatestCompact,
                { color: item.unreadCount > 0 ? updateColor : subTextColor },
              ]}
              numberOfLines={1}>
              {item.latestChapterTitle}
            </Text>
          </View>
        </Pressable>
        {renderUpdateBadge(item, 'list')}
      </View>
    );
  };

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: bg }]} edges={['top']}>
      <View style={styles.header}>
        <View style={styles.headerTopRow}>
          <Text style={[styles.headerTitle, { color: textColor }]} numberOfLines={1}>
            书架
          </Text>
          <View style={styles.headerActions}>
            <Pressable
              onPress={() => router.push('/stats')}
              style={[styles.iconButton, { backgroundColor: cardBg }]}
              accessibilityLabel="魔法研习统计">
              <Ionicons name="stats-chart-outline" size={17} color="#7C3AED" />
            </Pressable>
            <Pressable
              onPress={() => router.push('/history')}
              style={[styles.iconButton, { backgroundColor: cardBg }]}
              accessibilityLabel="阅读历史">
              <Ionicons name="time-outline" size={18} color={textColor} />
            </Pressable>
            <Pressable
              onPress={toggleLayout}
              style={[styles.iconButton, { backgroundColor: cardBg }]}
              accessibilityLabel="切换书架视图">
              <Ionicons
                name={shelfLayout === 'grid' ? 'list-outline' : 'grid-outline'}
                size={18}
                color={textColor}
              />
            </Pressable>
            <Pressable
              onPress={handleImportTxt}
              disabled={importing}
              style={({ pressed }) => [styles.importButton, pressed && { opacity: 0.85 }]}>
              {importing ? (
                <ActivityIndicator size="small" color="#FFFFFF" />
              ) : (
                <>
                  <Ionicons name="add" size={15} color="#FFFFFF" />
                  <Text style={styles.importButtonText}>导入</Text>
                </>
              )}
            </Pressable>
          </View>
        </View>
        <Text style={[styles.headerSubtitle, { color: subTextColor }]} numberOfLines={1}>
          小说 {novelCount} 本 · 漫画 {comicCount} 本 · {hideShelfCovers ? '长按书籍可管理' : '长按封面可管理'}
        </Text>
      </View>

      {/* All / Novel / Comic Filter Tabs */}
      <View style={styles.segmentWrap}>
        <View style={[styles.segmentControl, { backgroundColor: segmentBg }]}>
          {(
            [
              { id: 'all', label: `全部 (${books.length})` },
              { id: 'novel', label: `小说 (${novelCount})` },
              { id: 'comic', label: `漫画 (${comicCount})` },
            ] as const
          ).map((tab) => {
            const active = filter === tab.id;
            return (
              <Pressable
                key={tab.id}
                onPress={() => setFilter(tab.id)}
                style={[
                  styles.segmentItem,
                  active && [styles.segmentItemActive, { backgroundColor: cardBg }],
                ]}>
                <Text
                  style={[
                    styles.segmentText,
                    { color: active ? textColor : subTextColor },
                  ]}>
                  {tab.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      {books.length > 0 && (
        <View style={styles.updateRow}>
          <Text accessibilityLiveRegion="polite" style={[styles.updateStatus, { color: subTextColor }]}>
            {updateCount > 0 ? (
              <Text style={{ color: updateColor, fontWeight: '600' }}>{updateCount} 本有更新</Text>
            ) : '暂无更新'}
            {checkStatus ? ` · ${checkStatus}` : ''}
          </Text>
          <Pressable
            accessibilityRole="button"
            disabled={checkingUpdates}
            onPress={() => { void handleCheckUpdates(); }}
            style={styles.checkUpdates}>
            {checkingUpdates ? <ActivityIndicator size="small" color="#007AFF" /> : (
              <Ionicons name="refresh-outline" size={15} color="#007AFF" />
            )}
            <Text style={[styles.updateStatus, { color: isDark ? '#62AAFF' : '#0064D2' }]}>
              {checkingUpdates ? '检查中…' : '检查更新'}
            </Text>
          </Pressable>
        </View>
      )}

      {visibleBooks.length === 0 ? (
        <View style={styles.emptyBox}>
          <Ionicons
            name={filter === 'comic' ? 'images-outline' : 'book-outline'}
            size={44}
            color={subTextColor}
          />
          <Text style={[styles.emptyTitle, { color: textColor }]}>
            {filter === 'comic'
              ? '书架暂无漫画'
              : filter === 'novel'
                ? '书架暂无小说'
                : '书架空空如也'}
          </Text>
          <Text style={[styles.emptySub, { color: subTextColor }]}>
            {filter === 'comic'
              ? '前往「搜索」切到漫画标签，挑喜欢的漫画加入书架'
              : '点击右上角「导入 TXT」或前往「搜索」添加在线小说'}
          </Text>
        </View>
      ) : (
        <FlatList
          key={`${shelfLayout}:${filter}:${gridColumns}`}
          data={visibleBooks}
          keyExtractor={(item) => item.id}
          numColumns={shelfLayout === 'grid' ? gridColumns : 1}
          renderItem={shelfLayout === 'grid' ? renderGridItem : renderListItem}
          columnWrapperStyle={
            shelfLayout === 'grid'
              ? hideShelfCovers
                ? styles.gridRowCompact
                : styles.gridRow
              : undefined
          }
          contentContainerStyle={styles.listContainer}
          showsVerticalScrollIndicator={false}
        />
      )}

      {selectedBook && (
        <View style={[StyleSheet.absoluteFill, styles.updateOverlay]}>
          <Pressable
            accessible={false}
            style={StyleSheet.absoluteFill}
            onPress={() => setUpdateBookId(null)}
          />
          <SafeAreaView
            accessibilityViewIsModal
            edges={['bottom']}
            style={[styles.updateSheet, { backgroundColor: cardBg }]}>
            <View style={styles.sheetHeader}>
              <Text style={[styles.sheetTitle, { color: textColor }]} numberOfLines={2}>
                {selectedBook.title}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="关闭更新列表"
                onPress={() => setUpdateBookId(null)}
                style={styles.closeSheet}>
                <Ionicons name="close" size={22} color={textColor} />
              </Pressable>
            </View>
            {updateChaptersError ? (
              <Text style={{ color: updateColor }}>读取更新列表失败，请关闭后重试</Text>
            ) : updateChapters ? (
              <>
                <Text style={[styles.sheetSubtitle, { color: subTextColor }]}>
                  {updateChapters.length > 0
                    ? `新增 ${updateChapters.length} ${selectedBook.bookType === 'comic' ? '话' : '章'}`
                    : '暂无未读更新'}
                </Text>
                <FlatList
                  style={styles.updateChapters}
                  data={updateChapters}
                  keyExtractor={(chapter) => chapter.id}
                  renderItem={({ item }) => (
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => handleOpenBook(selectedBook, item)}
                      style={[styles.updateChapter, { borderTopColor: segmentBg }]}>
                      <Text numberOfLines={2} style={[styles.updateChapterTitle, { color: textColor }]}>
                        {item.title}
                      </Text>
                      <Ionicons name="chevron-forward" size={16} color={subTextColor} />
                    </Pressable>
                  )}
                />
                {updateChapters.length > 0 && (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => handleOpenBook(selectedBook, updateChapters[0])}
                    style={styles.readFirst}>
                    <Text style={styles.readFirstText}>从最早的更新开始读</Text>
                  </Pressable>
                )}
              </>
            ) : <ActivityIndicator color="#007AFF" />}
          </SafeAreaView>
        </View>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  header: {
    paddingHorizontal: 18,
    paddingTop: 8,
    paddingBottom: 10,
  },
  headerTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  headerTitle: { flex: 1, fontSize: 28, fontWeight: '700', letterSpacing: -0.4 },
  headerSubtitle: { fontSize: 12, marginTop: 4 },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 0 },
  iconButton: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  importButton: {
    height: 34,
    paddingHorizontal: 11,
    borderRadius: 17,
    backgroundColor: '#007AFF',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
  },
  importButtonText: { color: '#FFFFFF', fontSize: 13, fontWeight: '600' },
  segmentWrap: { paddingHorizontal: 16, paddingBottom: 2 },
  segmentControl: {
    flexDirection: 'row',
    borderRadius: 12,
    padding: 3,
    height: 36,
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
  listContainer: { paddingHorizontal: 16, paddingBottom: 28 },
  gridRow: { gap: 12, marginBottom: 18 },
  gridRowCompact: { gap: 10, marginBottom: 10 },
  gridCard: {},
  gridTitle: { fontSize: 13, fontWeight: '600', marginTop: 7 },
  gridSub: { fontSize: 11, marginTop: 2 },
  gridCompactCard: {
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 10,
    minHeight: 84,
    justifyContent: 'space-between',
  },
  gridCompactTag: {
    alignSelf: 'flex-start',
    paddingHorizontal: 5,
    paddingVertical: 1.5,
    borderRadius: 4,
  },
  gridCompactTagText: { fontSize: 9, fontWeight: '700' },
  gridTitleCompact: { fontSize: 11, fontWeight: '500', lineHeight: 15, marginTop: 6 },
  gridSubCompact: { fontSize: 10, marginTop: 4 },
  listCard: {
    borderRadius: 16,
    marginBottom: 10,
    flexDirection: 'row',
    alignItems: 'center',
  },
  listPressable: {
    minWidth: 0,
    flex: 1,
    padding: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  listPressableCompact: {
    paddingVertical: 10,
    paddingHorizontal: 12,
  },
  listInfo: { flex: 1 },
  listRowTop: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  listTypeTag: {
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: 5,
  },
  listTypeTagText: { fontSize: 10, fontWeight: '700' },
  listTitle: { fontSize: 15, fontWeight: '600', flex: 1 },
  listTitleCompact: { fontSize: 13, fontWeight: '500' },
  listPercent: { fontSize: 12 },
  listPercentCompact: { fontSize: 11 },
  listMeta: { fontSize: 12, marginTop: 4 },
  listMetaCompact: { fontSize: 11, marginTop: 3 },
  listLatest: { fontSize: 12, marginTop: 4 },
  listLatestCompact: { fontSize: 11, marginTop: 2 },
  emptyBox: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 32 },
  emptyTitle: { fontSize: 16, fontWeight: '600', marginTop: 12 },
  emptySub: { fontSize: 13, textAlign: 'center', marginTop: 6, lineHeight: 20 },
  updateRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingHorizontal: 16 },
  updateStatus: { fontSize: 12 },
  checkUpdates: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6 },
  gridUpdateTarget: { position: 'absolute', top: 0, right: 0, minWidth: 44, minHeight: 44, alignItems: 'flex-end', padding: 5 },
  listUpdateTarget: { minWidth: 44, minHeight: 44, justifyContent: 'center', paddingRight: 12 },
  updateBadge: { backgroundColor: '#B7362B', color: '#FFFFFF', borderRadius: 6, paddingHorizontal: 5, paddingVertical: 3, fontSize: 10, fontWeight: '700', overflow: 'hidden' },
  updateOverlay: { justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.4)', zIndex: 5 },
  updateSheet: {
    maxHeight: '75%',
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    paddingHorizontal: 18,
    paddingTop: 8,
    width: '100%',
    maxWidth: 600,
    alignSelf: 'center',
  },
  sheetHeader: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  sheetTitle: { flex: 1, fontSize: 19, fontWeight: '700' },
  closeSheet: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  sheetSubtitle: { fontSize: 13, marginBottom: 10 },
  updateChapters: { flexGrow: 0 },
  updateChapter: { minHeight: 46, paddingVertical: 8, borderTopWidth: StyleSheet.hairlineWidth, flexDirection: 'row', alignItems: 'center', gap: 8 },
  updateChapterTitle: { flex: 1, fontSize: 14 },
  readFirst: { minHeight: 44, marginVertical: 12, alignItems: 'center', justifyContent: 'center', borderRadius: 12, backgroundColor: '#006AD9' },
  readFirstText: { color: '#FFFFFF', fontSize: 14, fontWeight: '600' },
});
