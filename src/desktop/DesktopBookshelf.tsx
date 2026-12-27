import { Ionicons } from '@expo/vector-icons';
import { useMemo, useState } from 'react';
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

import { BookCover } from '@/components/BookCover';
import type { DesktopPalette } from '@/desktop/desktopTheme';
import { pickAndParseLocalTxtBook } from '@/parsers/localBookImporter';
import { useLibraryStore } from '@/store/useLibraryStore';
import { useReaderStore } from '@/store/useReaderStore';
import type { Book, BookSourceRecord } from '@/types/models';

type ShelfTab = 'all' | 'novel' | 'comic' | 'history';

function calcProgress(book: Book): number {
  if (book.totalChapters <= 1) return book.currentChapterIndex > 0 ? 100 : 0;
  return Math.min(100, Math.round(((book.currentChapterIndex + 1) / book.totalChapters) * 100));
}

export interface DesktopBookshelfProps {
  palette: DesktopPalette;
  onOpenBook: (bookId: string) => void;
  onGoSearch: () => void;
  onNotify: (message: string) => void;
}

export function DesktopBookshelf({
  palette,
  onOpenBook,
  onGoSearch,
  onNotify,
}: DesktopBookshelfProps) {
  const { width } = useWindowDimensions();
  const books = useLibraryStore((s) => s.books);
  const history = useLibraryStore((s) => s.history);
  const sources = useLibraryStore((s) => s.sources);
  const addLocalBook = useLibraryStore((s) => s.addLocalBook);
  const addBookToShelf = useLibraryStore((s) => s.addBookToShelf);
  const removeBook = useLibraryStore((s) => s.removeBook);
  const checkShelfUpdates = useLibraryStore((s) => s.checkShelfUpdates);
  const checkingUpdates = useLibraryStore((s) => s.checkingShelfUpdates);
  const shelfLayout = useReaderStore((s) => s.shelfLayout);
  const setShelfLayout = useReaderStore((s) => s.setShelfLayout);

  const [tab, setTab] = useState<ShelfTab>('all');
  const [filterQuery, setFilterQuery] = useState('');
  const [importing, setImporting] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Book | null>(null);

  const sourceMap = useMemo(() => {
    const map = new Map<string, BookSourceRecord>();
    for (const s of sources) map.set(s.id, s);
    return map;
  }, [sources]);

  const novelCount = useMemo(() => books.filter((b) => b.bookType !== 'comic').length, [books]);
  const comicCount = useMemo(() => books.filter((b) => b.bookType === 'comic').length, [books]);

  const activeList = useMemo(() => {
    const base =
      tab === 'history'
        ? history
        : tab === 'comic'
          ? books.filter((b) => b.bookType === 'comic')
          : tab === 'novel'
            ? books.filter((b) => b.bookType !== 'comic')
            : books;
    const q = filterQuery.trim().toLowerCase();
    if (!q) return base;
    return base.filter(
      (b) =>
        b.title.toLowerCase().includes(q) ||
        b.author.toLowerCase().includes(q) ||
        b.sourceName.toLowerCase().includes(q)
    );
  }, [books, history, tab, filterQuery]);

  // Estimate content area width (minus sidebar ~220px and horizontal padding)
  const contentWidth = Math.max(480, Math.min(1160, width - 260));
  const cols = contentWidth >= 980 ? 6 : contentWidth >= 780 ? 5 : contentWidth >= 580 ? 4 : 3;
  const cardGap = 18;
  const cardWidth = Math.floor((contentWidth - cardGap * (cols - 1)) / cols);

  const handleImportTxt = async () => {
    setImporting(true);
    try {
      const result = await pickAndParseLocalTxtBook();
      if (result.canceled) return;
      if (result.error || !result.book || !result.chapters) {
        onNotify(result.error ?? '导入 TXT 失败');
        return;
      }
      await addLocalBook(result.book, result.chapters);
      onNotify(`已导入《${result.book.title}》（共 ${result.chapters.length} 章）`);
    } finally {
      setImporting(false);
    }
  };

  const handleCheckUpdates = async () => {
    const { checkedCount, failedCount } = await checkShelfUpdates();
    if (checkedCount === 0) onNotify('暂无可检查的在线书籍');
    else if (failedCount > 0) onNotify(`更新检查完成，${failedCount} 本检查失败`);
    else onNotify(`已检查 ${checkedCount} 本书架更新`);
  };

  return (
    <View style={[styles.root, { backgroundColor: palette.bg }]}>
      {/* Desktop Top Toolbar */}
      <View
        style={[
          styles.toolbar,
          { backgroundColor: palette.cardBg, borderBottomColor: palette.border },
        ]}>
        <View style={styles.toolbarLeft}>
          <Text style={[styles.pageTitle, { color: palette.text }]}>我的书架</Text>
          <View style={[styles.segmented, { backgroundColor: palette.subCardBg }]}>
            {(
              [
                { id: 'all', label: `全部 (${books.length})` },
                { id: 'novel', label: `小说 (${novelCount})` },
                { id: 'comic', label: `漫画 (${comicCount})` },
                { id: 'history', label: `历史 (${history.length})` },
              ] as const
            ).map((opt) => {
              const active = tab === opt.id;
              return (
                <Pressable
                  key={opt.id}
                  onPress={() => setTab(opt.id)}
                  style={[
                    styles.segBtn,
                    active && { backgroundColor: palette.cardBg },
                  ]}>
                  <Text
                    style={[
                      styles.segText,
                      { color: active ? palette.text : palette.subText },
                    ]}>
                    {opt.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        <View style={styles.toolbarRight}>
          <View
            style={[
              styles.searchBox,
              { backgroundColor: palette.subCardBg, borderColor: palette.border },
            ]}>
            <Ionicons name="search-outline" size={14} color={palette.subText} />
            <TextInput
              value={filterQuery}
              onChangeText={setFilterQuery}
              placeholder="筛选书名 / 作者…"
              placeholderTextColor={palette.subText}
              style={[styles.searchInput, { color: palette.text }]}
            />
            {filterQuery.length > 0 && (
              <Pressable onPress={() => setFilterQuery('')}>
                <Ionicons name="close-circle" size={15} color={palette.subText} />
              </Pressable>
            )}
          </View>

          <Pressable
            onPress={() => setShelfLayout(shelfLayout === 'grid' ? 'list' : 'grid')}
            style={[styles.toolBtn, { borderColor: palette.border, backgroundColor: palette.cardBg }]}>
            <Ionicons
              name={shelfLayout === 'grid' ? 'list-outline' : 'grid-outline'}
              size={15}
              color={palette.text}
            />
          </Pressable>

          <Pressable
            onPress={() => void handleCheckUpdates()}
            disabled={checkingUpdates}
            style={[styles.toolBtn, { borderColor: palette.border, backgroundColor: palette.cardBg }]}>
            {checkingUpdates ? (
              <ActivityIndicator size="small" color={palette.accent} />
            ) : (
              <Ionicons name="refresh-outline" size={15} color={palette.text} />
            )}
            <Text style={[styles.toolBtnText, { color: palette.text }]}>检查更新</Text>
          </Pressable>

          <Pressable
            onPress={() => void handleImportTxt()}
            disabled={importing}
            style={[styles.primaryBtn, { backgroundColor: palette.accent }]}>
            {importing ? (
              <ActivityIndicator size="small" color="#FFFFFF" />
            ) : (
              <>
                <Ionicons name="add" size={16} color="#FFFFFF" />
                <Text style={styles.primaryBtnText}>导入 TXT</Text>
              </>
            )}
          </Pressable>
        </View>
      </View>

      {/* Main Scrollable Content */}
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollInner}
        showsVerticalScrollIndicator={false}>
        <View style={styles.centeredWrap}>
          {activeList.length === 0 ? (
            <View style={[styles.emptyCard, { backgroundColor: palette.cardBg, borderColor: palette.border }]}>
              <Ionicons name="book-outline" size={44} color={palette.subText} />
              <Text style={[styles.emptyTitle, { color: palette.text }]}>
                {filterQuery ? '未找到匹配的书籍' : tab === 'history' ? '暂无阅读历史' : '书架还是空的'}
              </Text>
              <Text style={[styles.emptySub, { color: palette.subText }]}>
                点击右上角「导入 TXT」加载本地小说，或去「聚合搜索 / 精选发现」找书加入书架。
              </Text>
              <Pressable
                onPress={onGoSearch}
                style={[styles.primaryBtn, { backgroundColor: palette.accent, marginTop: 14 }]}>
                <Text style={styles.primaryBtnText}>去聚合搜索找书</Text>
              </Pressable>
            </View>
          ) : shelfLayout === 'grid' ? (
            <View style={[styles.gridWrap, { gap: cardGap }]}>
              {activeList.map((book) => {
                const progress = calcProgress(book);
                const src = book.sourceId ? sourceMap.get(book.sourceId) : undefined;
                const unit = book.bookType === 'comic' ? '话' : '章';
                return (
                  <View key={book.id} style={[styles.gridCard, { width: cardWidth }]}>
                    <Pressable
                      onPress={() => onOpenBook(book.id)}
                      style={({ pressed }) => [pressed && { opacity: 0.85 }]}>
                      <View style={styles.coverBoxWrap}>
                        <BookCover
                          book={book}
                          sourceRecord={src}
                          variant="grid"
                          showTypeTag={tab === 'all' || tab === 'history'}
                        />
                        {book.unreadCount > 0 && (
                          <View style={styles.unreadPill}>
                            <Text style={styles.unreadPillText}>
                              更新 {book.unreadCount > 99 ? '99+' : book.unreadCount}
                            </Text>
                          </View>
                        )}
                      </View>
                      <Text
                        style={[styles.cardTitle, { color: palette.text }]}
                        numberOfLines={1}>
                        {book.title}
                      </Text>
                    </Pressable>
                    <View style={styles.cardFooterRow}>
                      <Text style={[styles.cardMeta, { color: palette.subText }]} numberOfLines={1}>
                        {progress > 0 ? `已读 ${progress}%` : `共 ${book.totalChapters} ${unit}`}
                      </Text>
                      {tab === 'history' && !book.inShelf ? (
                        <Pressable
                          onPress={() =>
                            void addBookToShelf(book.id).then(() =>
                              onNotify(`《${book.title}》已加入书架`)
                            )
                          }
                          hitSlop={6}>
                          <Text style={{ color: palette.accent, fontSize: 11, fontWeight: '600' }}>
                            +书架
                          </Text>
                        </Pressable>
                      ) : (
                        <Pressable
                          onPress={() => setDeleteTarget(book)}
                          hitSlop={6}
                          accessibilityLabel="移出书架">
                          <Ionicons name="trash-outline" size={13} color={palette.subText} />
                        </Pressable>
                      )}
                    </View>
                  </View>
                );
              })}
            </View>
          ) : (
            <View style={styles.listWrap}>
              {activeList.map((book) => {
                const progress = calcProgress(book);
                const src = book.sourceId ? sourceMap.get(book.sourceId) : undefined;
                const isComic = book.bookType === 'comic';
                return (
                  <View
                    key={book.id}
                    style={[
                      styles.listRow,
                      { backgroundColor: palette.cardBg, borderColor: palette.border },
                    ]}>
                    <Pressable
                      onPress={() => onOpenBook(book.id)}
                      style={styles.listMain}>
                      <BookCover book={book} sourceRecord={src} variant="list" />
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <View style={styles.listTitleRow}>
                          <View
                            style={[
                              styles.typeBadge,
                              {
                                backgroundColor: isComic
                                  ? 'rgba(245, 158, 11, 0.16)'
                                  : palette.accentSoft,
                              },
                            ]}>
                            <Text
                              style={{
                                fontSize: 10,
                                fontWeight: '700',
                                color: isComic ? '#D97706' : palette.accent,
                              }}>
                              {isComic ? '漫画' : '小说'}
                            </Text>
                          </View>
                          <Text style={[styles.listTitle, { color: palette.text }]} numberOfLines={1}>
                            {book.title}
                          </Text>
                          {book.unreadCount > 0 && (
                            <View style={styles.unreadInline}>
                              <Text style={styles.unreadPillText}>更新 {book.unreadCount}</Text>
                            </View>
                          )}
                        </View>
                        <Text style={[styles.listSub, { color: palette.subText }]} numberOfLines={1}>
                          {book.author} · {book.sourceName} · 进度 {progress}%
                        </Text>
                        <Text style={[styles.listSub, { color: palette.subText }]} numberOfLines={1}>
                          最新：{book.latestChapterTitle || '暂无章节信息'}
                        </Text>
                      </View>
                    </Pressable>
                    <View style={styles.listActions}>
                      <Pressable
                        onPress={() => onOpenBook(book.id)}
                        style={[styles.primaryBtn, { backgroundColor: palette.accent, height: 32 }]}>
                        <Text style={styles.primaryBtnText}>继续阅读</Text>
                      </Pressable>
                      <Pressable
                        onPress={() => setDeleteTarget(book)}
                        style={[
                          styles.toolBtn,
                          { borderColor: palette.border, height: 32, paddingHorizontal: 10 },
                        ]}>
                        <Ionicons name="trash-outline" size={14} color={palette.danger} />
                      </Pressable>
                    </View>
                  </View>
                );
              })}
            </View>
          )}
        </View>
      </ScrollView>

      {/* Centered Desktop Delete Confirm Dialog */}
      <Modal
        visible={deleteTarget !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setDeleteTarget(null)}>
        <View style={styles.dialogBackdrop}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setDeleteTarget(null)} />
          {deleteTarget && (
            <View
              style={[
                styles.dialogBox,
                { backgroundColor: palette.cardBg, borderColor: palette.border },
              ]}>
              <Text style={[styles.dialogTitle, { color: palette.text }]}>移出书架</Text>
              <Text style={[styles.dialogMsg, { color: palette.subText }]}>
                确定将《{deleteTarget.title}》从书架移出吗？本地缓存也会一并清理。
              </Text>
              <View style={styles.dialogActions}>
                <Pressable
                  onPress={() => setDeleteTarget(null)}
                  style={[styles.toolBtn, { borderColor: palette.border }]}>
                  <Text style={[styles.toolBtnText, { color: palette.text }]}>取消</Text>
                </Pressable>
                <Pressable
                  onPress={() => {
                    const target = deleteTarget;
                    setDeleteTarget(null);
                    void removeBook(target.id).then(() =>
                      onNotify(`已移出《${target.title}》`)
                    );
                  }}
                  style={[styles.primaryBtn, { backgroundColor: palette.danger }]}>
                  <Text style={styles.primaryBtnText}>确认移出</Text>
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
  toolbarLeft: { flexDirection: 'row', alignItems: 'center', gap: 16, flexWrap: 'wrap' },
  toolbarRight: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  pageTitle: { fontSize: 18, fontWeight: '700' },
  segmented: { flexDirection: 'row', padding: 3, borderRadius: 10, gap: 2 },
  segBtn: { paddingHorizontal: 11, height: 28, borderRadius: 7, justifyContent: 'center' },
  segText: { fontSize: 12, fontWeight: '600' },
  searchBox: {
    width: 190,
    height: 34,
    borderRadius: 9,
    borderWidth: 1,
    paddingHorizontal: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  searchInput: { flex: 1, fontSize: 12, paddingVertical: 0 },
  toolBtn: {
    height: 34,
    paddingHorizontal: 12,
    borderRadius: 9,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    justifyContent: 'center',
  },
  toolBtnText: { fontSize: 12, fontWeight: '600' },
  primaryBtn: {
    height: 34,
    paddingHorizontal: 14,
    borderRadius: 9,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    justifyContent: 'center',
  },
  primaryBtnText: { color: '#FFFFFF', fontSize: 12, fontWeight: '600' },
  scroll: { flex: 1 },
  scrollInner: { padding: 24, paddingBottom: 40 },
  centeredWrap: { maxWidth: 1160, width: '100%', alignSelf: 'center' },
  emptyCard: {
    borderRadius: 18,
    borderWidth: 1,
    padding: 48,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 28,
  },
  emptyTitle: { fontSize: 16, fontWeight: '700', marginTop: 12 },
  emptySub: { fontSize: 13, marginTop: 6, textAlign: 'center', lineHeight: 20 },
  gridWrap: { flexDirection: 'row', flexWrap: 'wrap' },
  gridCard: { marginBottom: 8 },
  coverBoxWrap: { position: 'relative' },
  unreadPill: {
    position: 'absolute',
    top: 7,
    right: 7,
    backgroundColor: '#DC2626',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  unreadInline: {
    backgroundColor: '#DC2626',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  unreadPillText: { color: '#FFFFFF', fontSize: 10, fontWeight: '700' },
  cardTitle: { fontSize: 13, fontWeight: '700', marginTop: 8 },
  cardFooterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 3,
    gap: 6,
  },
  cardMeta: { fontSize: 11, flex: 1 },
  listWrap: { gap: 10 },
  listRow: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  listMain: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 14, minWidth: 0 },
  listTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  typeBadge: { paddingHorizontal: 6, paddingVertical: 2, borderRadius: 5 },
  listTitle: { fontSize: 15, fontWeight: '700', flexShrink: 1 },
  listSub: { fontSize: 12, marginTop: 4 },
  listActions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  dialogBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.48)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  dialogBox: {
    width: '100%',
    maxWidth: 420,
    borderRadius: 16,
    borderWidth: 1,
    padding: 20,
    gap: 12,
  },
  dialogTitle: { fontSize: 16, fontWeight: '700' },
  dialogMsg: { fontSize: 13, lineHeight: 20 },
  dialogActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 6 },
});
