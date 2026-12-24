import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import {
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

import { BookCover } from '@/components/BookCover';
import { useLibraryStore } from '@/store/useLibraryStore';
import { useReaderStore } from '@/store/useReaderStore';
import type { Book, BookSourceRecord } from '@/types/models';

type HistoryFilter = 'all' | 'novel' | 'comic';

function formatRelativeTime(timestamp?: number): string {
  if (!timestamp || timestamp <= 0) return '刚刚';
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (diffSec < 60) return '刚刚';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} 小时前`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay} 天前`;
  const d = new Date(timestamp);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

export default function ReadingHistoryScreen() {
  const isDark = useColorScheme() === 'dark';
  const history = useLibraryStore((s) => s.history);
  const sources = useLibraryStore((s) => s.sources);
  const refreshHistory = useLibraryStore((s) => s.refreshHistory);
  const addBookToShelf = useLibraryStore((s) => s.addBookToShelf);
  const removeFromHistory = useLibraryStore((s) => s.removeFromHistory);
  const clearHistory = useLibraryStore((s) => s.clearHistory);
  const hideShelfCovers = useReaderStore((s) => s.hideShelfCovers);

  const [filter, setFilter] = useState<HistoryFilter>('all');

  useFocusEffect(
    useCallback(() => {
      void refreshHistory();
    }, [refreshHistory])
  );

  const sourceMap = useMemo(() => {
    const map = new Map<string, BookSourceRecord>();
    for (const s of sources) map.set(s.id, s);
    return map;
  }, [sources]);

  const novelCount = useMemo(
    () => history.filter((b) => b.bookType !== 'comic').length,
    [history]
  );
  const comicCount = useMemo(
    () => history.filter((b) => b.bookType === 'comic').length,
    [history]
  );

  const visibleHistory = useMemo(() => {
    if (filter === 'all') return history;
    if (filter === 'comic') return history.filter((b) => b.bookType === 'comic');
    return history.filter((b) => b.bookType !== 'comic');
  }, [history, filter]);

  const bg = isDark ? '#000000' : '#F5F5F7';
  const cardBg = isDark ? '#1C1C1E' : '#FFFFFF';
  const segmentBg = isDark ? '#2C2C2E' : '#E5E5EA';
  const textColor = isDark ? '#FFFFFF' : '#1C1C1E';
  const subTextColor = isDark ? '#8E8E93' : '#6E6E73';

  const handleClearAll = () => {
    if (history.length === 0) return;
    Alert.alert(
      '清空阅读历史',
      '将清除所有阅读历史记录（已加入书架的书籍仍会保留在书架中）。确定清空吗？',
      [
        { text: '取消', style: 'cancel' },
        {
          text: '清空',
          style: 'destructive',
          onPress: () => {
            void clearHistory();
          },
        },
      ]
    );
  };

  const handleLongPressItem = (book: Book) => {
    Alert.alert(
      book.title,
      book.inShelf
        ? '仅移出阅读历史，不会从书架删除本书。'
        : '将移除该条阅读历史与临时缓存。',
      [
        { text: '取消', style: 'cancel' },
        {
          text: '删除记录',
          style: 'destructive',
          onPress: () => {
            void removeFromHistory(book.id);
          },
        },
      ]
    );
  };

  const handleAddToShelf = async (book: Book) => {
    await addBookToShelf(book.id);
    if (Platform.OS === 'ios') {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    }
  };

  const renderItem = ({ item }: { item: Book }) => {
    const isComic = item.bookType === 'comic';
    const unit = isComic ? '话' : '章';
    const srcRecord = item.sourceId ? sourceMap.get(item.sourceId) : undefined;
    const progressText = isComic
      ? `第 ${item.currentChapterIndex + 1} 话${item.currentPageIndex > 0 ? ` · 第 ${item.currentPageIndex + 1} 图` : ''}`
      : `第 ${item.currentChapterIndex + 1} ${unit}`;

    return (
      <Pressable
        onPress={() => router.push({ pathname: '/reader/[id]', params: { id: item.id } })}
        onLongPress={() => handleLongPressItem(item)}
        style={({ pressed }) => [
          styles.card,
          hideShelfCovers && styles.cardCompact,
          { backgroundColor: cardBg },
          pressed && { opacity: 0.82 },
        ]}>
        {!hideShelfCovers && (
          <BookCover book={item} sourceRecord={srcRecord} variant="list" />
        )}

        <View style={styles.infoCol}>
          <View style={styles.titleRow}>
            <View
              style={[
                styles.typeTag,
                {
                  backgroundColor: isComic
                    ? 'rgba(255, 107, 0, 0.14)'
                    : 'rgba(0, 122, 255, 0.12)',
                },
              ]}>
              <Text
                style={[styles.typeTagText, { color: isComic ? '#FF6B00' : '#007AFF' }]}>
                {isComic ? '漫画' : '小说'}
              </Text>
            </View>
            <Text
              style={[
                styles.bookTitle,
                hideShelfCovers && styles.bookTitleCompact,
                { color: textColor },
              ]}
              numberOfLines={1}>
              {item.title}
            </Text>
          </View>

          <Text
            style={[
              styles.metaLine,
              hideShelfCovers && styles.metaLineCompact,
              { color: subTextColor },
            ]}
            numberOfLines={1}>
            {item.author} · {item.sourceName}
          </Text>

          <Text
            style={[
              styles.progressLine,
              hideShelfCovers && styles.progressLineCompact,
              { color: subTextColor },
            ]}
            numberOfLines={1}>
            已读至 {progressText} · {formatRelativeTime(item.lastOpenedAt || item.lastReadAt)}
          </Text>
        </View>

        {item.inShelf ? (
          <View style={styles.inShelfTag}>
            <Ionicons name="checkmark" size={12} color="#34C759" />
            <Text style={styles.inShelfTagText}>在书架</Text>
          </View>
        ) : (
          <Pressable
            onPress={(e) => {
              e.stopPropagation();
              void handleAddToShelf(item);
            }}
            style={({ pressed }) => [styles.addBtn, pressed && { opacity: 0.8 }]}>
            <Text style={styles.addBtnText}>+ 书架</Text>
          </Pressable>
        )}
      </Pressable>
    );
  };

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: bg }]} edges={['top']}>
      {/* Top Bar */}
      <View style={styles.header}>
        <Pressable onPress={() => router.back()} style={styles.backBtn} hitSlop={8}>
          <Ionicons name="chevron-back" size={24} color="#007AFF" />
          <Text style={styles.backText}>书架</Text>
        </Pressable>
        <Text style={[styles.headerTitle, { color: textColor }]}>阅读历史</Text>
        <Pressable
          onPress={handleClearAll}
          disabled={history.length === 0}
          style={[styles.clearBtn, history.length === 0 && { opacity: 0.35 }]}
          hitSlop={8}>
          <Text style={styles.clearText}>清空</Text>
        </Pressable>
      </View>

      {/* Filter Tabs */}
      <View style={styles.segmentWrap}>
        <View style={[styles.segmentControl, { backgroundColor: segmentBg }]}>
          {(
            [
              { id: 'all', label: `全部 (${history.length})` },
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

      {visibleHistory.length === 0 ? (
        <View style={styles.emptyBox}>
          <Ionicons name="time-outline" size={44} color={subTextColor} />
          <Text style={[styles.emptyTitle, { color: textColor }]}>暂无阅读历史</Text>
          <Text style={[styles.emptySub, { color: subTextColor }]}>
            无论是从「搜索」试读还是从「书架」打开的书籍，都会自动记录在这里。
          </Text>
        </View>
      ) : (
        <FlatList
          data={visibleHistory}
          keyExtractor={(item) => item.id}
          renderItem={renderItem}
          contentContainerStyle={styles.listContent}
          showsVerticalScrollIndicator={false}
          ListFooterComponent={
            <Text style={[styles.footerHint, { color: subTextColor }]}>
              长按任意记录可单独删除 · 点击卡片续读上次进度
            </Text>
          }
        />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  header: {
    paddingHorizontal: 14,
    paddingTop: 6,
    paddingBottom: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  backBtn: { flexDirection: 'row', alignItems: 'center', width: 68 },
  backText: { color: '#007AFF', fontSize: 16, fontWeight: '500' },
  headerTitle: { fontSize: 17, fontWeight: '700' },
  clearBtn: { width: 68, alignItems: 'flex-end', paddingRight: 4 },
  clearText: { color: '#FF3B30', fontSize: 14, fontWeight: '600' },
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
  listContent: { paddingHorizontal: 16, paddingBottom: 32 },
  card: {
    borderRadius: 16,
    padding: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginBottom: 10,
  },
  cardCompact: {
    paddingVertical: 10,
    paddingHorizontal: 12,
  },
  infoCol: { flex: 1 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  typeTag: {
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: 5,
  },
  typeTagText: { fontSize: 10, fontWeight: '700' },
  bookTitle: { fontSize: 15, fontWeight: '600', flex: 1 },
  bookTitleCompact: { fontSize: 13, fontWeight: '500' },
  metaLine: { fontSize: 12, marginTop: 4 },
  metaLineCompact: { fontSize: 11, marginTop: 3 },
  progressLine: { fontSize: 11, marginTop: 4 },
  progressLineCompact: { fontSize: 10, marginTop: 2 },
  addBtn: {
    backgroundColor: '#007AFF',
    paddingHorizontal: 10,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
  },
  addBtnText: { color: '#FFFFFF', fontSize: 12, fontWeight: '700' },
  inShelfTag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    backgroundColor: 'rgba(52, 199, 89, 0.14)',
    paddingHorizontal: 8,
    height: 26,
    borderRadius: 13,
  },
  inShelfTagText: { color: '#34C759', fontSize: 11, fontWeight: '600' },
  emptyBox: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 32 },
  emptyTitle: { fontSize: 16, fontWeight: '600', marginTop: 12 },
  emptySub: { fontSize: 13, textAlign: 'center', marginTop: 6, lineHeight: 20 },
  footerHint: { fontSize: 11, textAlign: 'center', marginTop: 10 },
});
