import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  useColorScheme,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import {
  cleanBaseUrl,
  mergeHeadersCaseInsensitive,
  parseSourceHeaders,
} from '@/engine/httpClient';
import { DEFAULT_USER_AGENT } from '@/engine/jsRunner';
import { parseRawLegadoSource } from '@/engine/sourceRunner';
import { pickAndParseLocalTxtBook } from '@/parsers/localBookImporter';
import { useLibraryStore } from '@/store/useLibraryStore';
import { useReaderStore } from '@/store/useReaderStore';
import type { Book, BookSourceRecord } from '@/types/models';

type ShelfFilter = 'all' | 'novel' | 'comic';

function calcProgressPercent(book: Book): number {
  if (book.totalChapters <= 1) return book.currentChapterIndex > 0 ? 100 : 0;
  return Math.min(100, Math.round(((book.currentChapterIndex + 1) / book.totalChapters) * 100));
}

function buildCoverHeaders(
  book: Book,
  sourceRecord?: BookSourceRecord
): Record<string, string> {
  const cleanSourceUrl = sourceRecord?.url ? cleanBaseUrl(sourceRecord.url) : '';
  const fallbackReferer = cleanSourceUrl || book.bookUrl || '';
  const base: Record<string, string> = {
    'User-Agent': DEFAULT_USER_AGENT,
    ...(fallbackReferer ? { Referer: fallbackReferer } : {}),
  };
  if (!sourceRecord) return base;
  const raw = parseRawLegadoSource(sourceRecord);
  if (!raw?.header) return base;
  return mergeHeadersCaseInsensitive(base, parseSourceHeaders(raw.header, cleanSourceUrl));
}

function ShelfCover({
  book,
  sourceRecord,
  variant,
  showTypeTag,
}: {
  book: Book;
  sourceRecord?: BookSourceRecord;
  variant: 'grid' | 'list';
  showTypeTag: boolean;
}) {
  const [failedUri, setFailedUri] = useState<string | null>(null);
  const hasRealCover = Boolean(book.coverUrl && failedUri !== book.coverUrl);

  const headers = useMemo(
    () => (hasRealCover ? buildCoverHeaders(book, sourceRecord) : undefined),
    [hasRealCover, book, sourceRecord]
  );

  const isComic = book.bookType === 'comic';
  const badgeLabel = isComic ? '漫画' : book.origin === 'local' ? '本地' : '小说';
  const badgeColor = isComic
    ? 'rgba(255, 107, 0, 0.88)'
    : book.origin === 'local'
      ? 'rgba(0, 0, 0, 0.56)'
      : 'rgba(0, 122, 255, 0.85)';

  if (variant === 'list') {
    return (
      <View style={[styles.listCover, { backgroundColor: book.coverColor }]}>
        {hasRealCover && book.coverUrl ? (
          <Image
            source={{ uri: book.coverUrl, headers }}
            style={StyleSheet.absoluteFill}
            contentFit="cover"
            cachePolicy="memory-disk"
            transition={150}
            onError={() => setFailedUri(book.coverUrl)}
          />
        ) : (
          <Text style={styles.listCoverTitle} numberOfLines={2}>
            {book.title}
          </Text>
        )}
      </View>
    );
  }

  return (
    <View style={styles.coverShadowWrap}>
      <View style={[styles.coverBox, { backgroundColor: book.coverColor }]}>
        {hasRealCover && book.coverUrl ? (
          <Image
            source={{ uri: book.coverUrl, headers }}
            style={StyleSheet.absoluteFill}
            contentFit="cover"
            cachePolicy="memory-disk"
            transition={150}
            onError={() => setFailedUri(book.coverUrl)}
          />
        ) : (
          <View style={styles.coverFallbackInner}>
            <View style={styles.coverLine} />
            <Text style={styles.coverTitle} numberOfLines={3}>
              {book.title}
            </Text>
            <Text style={styles.coverAuthor} numberOfLines={1}>
              {book.author}
            </Text>
          </View>
        )}

        {(showTypeTag || book.origin === 'local') && (
          <View style={[styles.typeBadge, { backgroundColor: badgeColor }]}>
            <Text style={styles.typeBadgeText}>{badgeLabel}</Text>
          </View>
        )}

        {book.unreadCount > 0 && (
          <View style={styles.unreadBadge}>
            <Text style={styles.unreadBadgeText}>{book.unreadCount}</Text>
          </View>
        )}
      </View>
    </View>
  );
}

export default function BookshelfScreen() {
  const isDark = useColorScheme() === 'dark';
  const books = useLibraryStore((s) => s.books);
  const sources = useLibraryStore((s) => s.sources);
  const addLocalBook = useLibraryStore((s) => s.addLocalBook);
  const removeBook = useLibraryStore((s) => s.removeBook);
  const shelfLayout = useReaderStore((s) => s.shelfLayout);
  const setShelfLayout = useReaderStore((s) => s.setShelfLayout);
  const [importing, setImporting] = useState(false);
  const [filter, setFilter] = useState<ShelfFilter>('all');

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

  const bg = isDark ? '#000000' : '#F5F5F7';
  const cardBg = isDark ? '#1C1C1E' : '#FFFFFF';
  const segmentBg = isDark ? '#2C2C2E' : '#E5E5EA';
  const textColor = isDark ? '#FFFFFF' : '#1C1C1E';
  const subTextColor = isDark ? '#8E8E93' : '#6E6E73';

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

  const handleOpenBook = (book: Book) => {
    router.push({ pathname: '/reader/[id]', params: { id: book.id } });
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

  const renderGridItem = ({ item }: { item: Book }) => {
    const progress = calcProgressPercent(item);
    const unit = item.bookType === 'comic' ? '话' : '章';
    const srcRecord = item.sourceId ? sourceMap.get(item.sourceId) : undefined;
    return (
      <Pressable
        onPress={() => handleOpenBook(item)}
        onLongPress={() => handleLongPressBook(item)}
        style={({ pressed }) => [styles.gridCard, pressed && { opacity: 0.78 }]}>
        <ShelfCover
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
    );
  };

  const renderListItem = ({ item }: { item: Book }) => {
    const progress = calcProgressPercent(item);
    const isComic = item.bookType === 'comic';
    const srcRecord = item.sourceId ? sourceMap.get(item.sourceId) : undefined;
    return (
      <Pressable
        onPress={() => handleOpenBook(item)}
        onLongPress={() => handleLongPressBook(item)}
        style={({ pressed }) => [
          styles.listCard,
          { backgroundColor: cardBg },
          pressed && { opacity: 0.8 },
        ]}>
        <ShelfCover
          book={item}
          sourceRecord={srcRecord}
          variant="list"
          showTypeTag={false}
        />
        <View style={styles.listInfo}>
          <View style={styles.listRowTop}>
            <View
              style={[
                styles.listTypeTag,
                {
                  backgroundColor: isComic
                    ? 'rgba(255, 107, 0, 0.14)'
                    : 'rgba(0, 122, 255, 0.12)',
                },
              ]}>
              <Text
                style={[
                  styles.listTypeTagText,
                  { color: isComic ? '#FF6B00' : '#007AFF' },
                ]}>
                {isComic ? '漫画' : '小说'}
              </Text>
            </View>
            <Text style={[styles.listTitle, { color: textColor }]} numberOfLines={1}>
              {item.title}
            </Text>
            <Text style={[styles.listPercent, { color: subTextColor }]}>{progress}%</Text>
          </View>
          <Text style={[styles.listMeta, { color: subTextColor }]} numberOfLines={1}>
            {item.author} · {item.sourceName}
          </Text>
          <Text style={[styles.listLatest, { color: subTextColor }]} numberOfLines={1}>
            {item.latestChapterTitle}
          </Text>
        </View>
      </Pressable>
    );
  };

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: bg }]} edges={['top']}>
      <View style={styles.header}>
        <View>
          <Text style={[styles.headerTitle, { color: textColor }]}>书架</Text>
          <Text style={[styles.headerSubtitle, { color: subTextColor }]}>
            小说 {novelCount} 本 · 漫画 {comicCount} 本 · 长按封面可管理
          </Text>
        </View>
        <View style={styles.headerActions}>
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
                <Ionicons name="add" size={16} color="#FFFFFF" />
                <Text style={styles.importButtonText}>导入 TXT</Text>
              </>
            )}
          </Pressable>
        </View>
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
          key={`${shelfLayout}:${filter}`}
          data={visibleBooks}
          keyExtractor={(item) => item.id}
          numColumns={shelfLayout === 'grid' ? 3 : 1}
          renderItem={shelfLayout === 'grid' ? renderGridItem : renderListItem}
          columnWrapperStyle={shelfLayout === 'grid' ? styles.gridRow : undefined}
          contentContainerStyle={styles.listContainer}
          showsVerticalScrollIndicator={false}
        />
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
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  headerTitle: { fontSize: 28, fontWeight: '700', letterSpacing: -0.4 },
  headerSubtitle: { fontSize: 12, marginTop: 2 },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  iconButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  importButton: {
    height: 36,
    paddingHorizontal: 12,
    borderRadius: 18,
    backgroundColor: '#007AFF',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  importButtonText: { color: '#FFFFFF', fontSize: 13, fontWeight: '600' },
  segmentWrap: { paddingHorizontal: 16, paddingBottom: 12 },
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
  gridCard: { flex: 1, maxWidth: '31.5%' },
  coverShadowWrap: {
    aspectRatio: 0.72,
    borderRadius: 12,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.16,
    shadowRadius: 8,
    elevation: 3,
  },
  coverBox: {
    flex: 1,
    borderRadius: 12,
    overflow: 'hidden',
  },
  coverFallbackInner: {
    flex: 1,
    padding: 10,
    justifyContent: 'space-between',
  },
  coverLine: { height: 1, backgroundColor: 'rgba(255,255,255,0.22)' },
  coverTitle: { color: '#FFFFFF', fontSize: 13, fontWeight: '700', lineHeight: 18 },
  coverAuthor: { color: 'rgba(255,255,255,0.75)', fontSize: 11 },
  typeBadge: {
    position: 'absolute',
    top: 6,
    left: 6,
    borderRadius: 5,
    paddingHorizontal: 5,
    paddingVertical: 2,
  },
  typeBadgeText: { color: '#FFFFFF', fontSize: 10, fontWeight: '700' },
  unreadBadge: {
    position: 'absolute',
    top: 6,
    right: 6,
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: '#FF3B30',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 4,
  },
  unreadBadgeText: { color: '#FFFFFF', fontSize: 10, fontWeight: '700' },
  gridTitle: { fontSize: 13, fontWeight: '600', marginTop: 7 },
  gridSub: { fontSize: 11, marginTop: 2 },
  listCard: {
    borderRadius: 16,
    padding: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginBottom: 10,
  },
  listCover: {
    width: 48,
    height: 66,
    borderRadius: 8,
    overflow: 'hidden',
    padding: 6,
    justifyContent: 'flex-end',
  },
  listCoverTitle: { color: '#FFFFFF', fontSize: 10, fontWeight: '700' },
  listInfo: { flex: 1 },
  listRowTop: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  listTypeTag: {
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: 5,
  },
  listTypeTagText: { fontSize: 10, fontWeight: '700' },
  listTitle: { fontSize: 15, fontWeight: '600', flex: 1 },
  listPercent: { fontSize: 12 },
  listMeta: { fontSize: 12, marginTop: 4 },
  listLatest: { fontSize: 12, marginTop: 4 },
  emptyBox: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 32 },
  emptyTitle: { fontSize: 16, fontWeight: '600', marginTop: 12 },
  emptySub: { fontSize: 13, textAlign: 'center', marginTop: 6, lineHeight: 20 },
});
