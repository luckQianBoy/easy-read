import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { router } from 'expo-router';
import { useState } from 'react';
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

import { pickAndParseLocalTxtBook } from '@/parsers/localBookImporter';
import { useLibraryStore } from '@/store/useLibraryStore';
import { useReaderStore } from '@/store/useReaderStore';
import type { Book } from '@/types/models';

function calcProgressPercent(book: Book): number {
  if (book.totalChapters <= 1) return book.currentChapterIndex > 0 ? 100 : 0;
  return Math.min(100, Math.round(((book.currentChapterIndex + 1) / book.totalChapters) * 100));
}

export default function BookshelfScreen() {
  const isDark = useColorScheme() === 'dark';
  const books = useLibraryStore((s) => s.books);
  const addLocalBook = useLibraryStore((s) => s.addLocalBook);
  const removeBook = useLibraryStore((s) => s.removeBook);
  const shelfLayout = useReaderStore((s) => s.shelfLayout);
  const setShelfLayout = useReaderStore((s) => s.setShelfLayout);
  const [importing, setImporting] = useState(false);

  const bg = isDark ? '#000000' : '#F5F5F7';
  const cardBg = isDark ? '#1C1C1E' : '#FFFFFF';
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
    Alert.alert(book.title, `${book.author} · 共 ${book.totalChapters} 章`, [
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
    return (
      <Pressable
        onPress={() => handleOpenBook(item)}
        onLongPress={() => handleLongPressBook(item)}
        style={({ pressed }) => [styles.gridCard, pressed && { opacity: 0.78 }]}>
        <View style={[styles.coverBox, { backgroundColor: item.coverColor }]}>
          <View style={styles.coverLine} />
          <Text style={styles.coverTitle} numberOfLines={3}>
            {item.title}
          </Text>
          <Text style={styles.coverAuthor} numberOfLines={1}>
            {item.author}
          </Text>
          {item.origin === 'local' && (
            <View style={styles.localBadge}>
              <Text style={styles.localBadgeText}>本地</Text>
            </View>
          )}
          {item.unreadCount > 0 && (
            <View style={styles.unreadBadge}>
              <Text style={styles.unreadBadgeText}>{item.unreadCount}</Text>
            </View>
          )}
        </View>
        <Text style={[styles.gridTitle, { color: textColor }]} numberOfLines={1}>
          {item.title}
        </Text>
        <Text style={[styles.gridSub, { color: subTextColor }]} numberOfLines={1}>
          {progress > 0 ? `已读 ${progress}%` : `共 ${item.totalChapters} 章`}
        </Text>
      </Pressable>
    );
  };

  const renderListItem = ({ item }: { item: Book }) => {
    const progress = calcProgressPercent(item);
    return (
      <Pressable
        onPress={() => handleOpenBook(item)}
        onLongPress={() => handleLongPressBook(item)}
        style={({ pressed }) => [
          styles.listCard,
          { backgroundColor: cardBg },
          pressed && { opacity: 0.8 },
        ]}>
        <View style={[styles.listCover, { backgroundColor: item.coverColor }]}>
          <Text style={styles.listCoverTitle} numberOfLines={2}>
            {item.title}
          </Text>
        </View>
        <View style={styles.listInfo}>
          <View style={styles.listRowTop}>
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
            共 {books.length} 本 · 长按封面可管理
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

      {books.length === 0 ? (
        <View style={styles.emptyBox}>
          <Ionicons name="book-outline" size={44} color={subTextColor} />
          <Text style={[styles.emptyTitle, { color: textColor }]}>书架空空如也</Text>
          <Text style={[styles.emptySub, { color: subTextColor }]}>
            点击右上角「导入 TXT」从 iPhone 文件中选择电子书
          </Text>
        </View>
      ) : (
        <FlatList
          key={shelfLayout}
          data={books}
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
    paddingBottom: 14,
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
  listContainer: { paddingHorizontal: 16, paddingBottom: 28 },
  gridRow: { gap: 12, marginBottom: 18 },
  gridCard: { flex: 1, maxWidth: '31.5%' },
  coverBox: {
    aspectRatio: 0.72,
    borderRadius: 12,
    padding: 10,
    justifyContent: 'space-between',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.16,
    shadowRadius: 8,
    elevation: 3,
  },
  coverLine: { height: 1, backgroundColor: 'rgba(255,255,255,0.22)' },
  coverTitle: { color: '#FFFFFF', fontSize: 13, fontWeight: '700', lineHeight: 18 },
  coverAuthor: { color: 'rgba(255,255,255,0.75)', fontSize: 11 },
  localBadge: {
    position: 'absolute',
    top: 7,
    left: 7,
    backgroundColor: 'rgba(0,0,0,0.45)',
    borderRadius: 5,
    paddingHorizontal: 5,
    paddingVertical: 2,
  },
  localBadgeText: { color: '#FFFFFF', fontSize: 10, fontWeight: '600' },
  unreadBadge: {
    position: 'absolute',
    top: 7,
    right: 7,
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
    padding: 6,
    justifyContent: 'flex-end',
  },
  listCoverTitle: { color: '#FFFFFF', fontSize: 10, fontWeight: '700' },
  listInfo: { flex: 1 },
  listRowTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  listTitle: { fontSize: 15, fontWeight: '600', flex: 1 },
  listPercent: { fontSize: 12 },
  listMeta: { fontSize: 12, marginTop: 4 },
  listLatest: { fontSize: 12, marginTop: 4 },
  emptyBox: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 32 },
  emptyTitle: { fontSize: 16, fontWeight: '600', marginTop: 12 },
  emptySub: { fontSize: 13, textAlign: 'center', marginTop: 6, lineHeight: 20 },
});
