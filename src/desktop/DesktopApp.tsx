import { Ionicons } from '@expo/vector-icons';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import {
  buildCoverRequestHeaders,
  MultiCandidateCover,
} from '@/components/BookCover';
import { getBookById } from '@/db/database';
import { DesktopBookshelf } from '@/desktop/DesktopBookshelf';
import { DesktopComicReader } from '@/desktop/DesktopComicReader';
import { DesktopDiscover } from '@/desktop/DesktopDiscover';
import { DesktopNovelReader } from '@/desktop/DesktopNovelReader';
import { DesktopSearch } from '@/desktop/DesktopSearch';
import { DesktopSettings } from '@/desktop/DesktopSettings';
import { DesktopSources } from '@/desktop/DesktopSources';
import { getDesktopPalette } from '@/desktop/desktopTheme';
import { useLibraryStore } from '@/store/useLibraryStore';
import { useReaderStore } from '@/store/useReaderStore';
import type { Book, BookSourceRecord, ReaderThemeId } from '@/types/models';
import { getDesktopApi } from '@/utils/desktopBridge';

type NavSection = 'shelf' | 'discover' | 'search' | 'sources' | 'settings';

interface ActiveReaderState {
  bookId: string;
  bookType: 'novel' | 'comic';
}

const NAV_ITEMS: { id: NavSection; label: string; icon: keyof typeof Ionicons.glyphMap }[] = [
  { id: 'shelf', label: '我的书架', icon: 'library-outline' },
  { id: 'discover', label: '精选发现', icon: 'compass-outline' },
  { id: 'search', label: '聚合搜索', icon: 'search-outline' },
  { id: 'sources', label: '书源管理', icon: 'server-outline' },
  { id: 'settings', label: '设置与存储', icon: 'settings-outline' },
];

export function DesktopApp() {
  const books = useLibraryStore((s) => s.books);
  const history = useLibraryStore((s) => s.history);
  const sources = useLibraryStore((s) => s.sources);
  const readerTheme = useReaderStore((s) => s.theme);
  const setReaderTheme = useReaderStore((s) => s.setTheme);

  const [section, setSection] = useState<NavSection>('shelf');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [isDarkUi, setIsDarkUi] = useState(false);
  const lastLightReaderThemeRef = useRef<ReaderThemeId>('sepia');
  const [activeReader, setActiveReader] = useState<ActiveReaderState | null>(null);

  useEffect(() => {
    if (readerTheme !== 'dark') {
      lastLightReaderThemeRef.current = readerTheme;
    }
  }, [readerTheme]);

  const handleToggleDarkUi = useCallback(() => {
    const nextDark = !isDarkUi;
    setIsDarkUi(nextDark);
    if (nextDark) {
      if (readerTheme !== 'dark') {
        lastLightReaderThemeRef.current = readerTheme;
      }
      setReaderTheme('dark');
    } else if (readerTheme === 'dark') {
      setReaderTheme(lastLightReaderThemeRef.current);
    }
  }, [isDarkUi, readerTheme, setReaderTheme]);

  // Cross-source search handoff from Discover
  const [searchSeed, setSearchSeed] = useState<{
    query: string;
    type: 'novel' | 'comic';
    nonce: number;
  }>({ query: '', type: 'novel', nonce: 0 });

  // Global desktop toast
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const palette = useMemo(() => getDesktopPalette(isDarkUi), [isDarkUi]);

  const sourceMap = useMemo(() => {
    const map = new Map<string, BookSourceRecord>();
    for (const s of sources) map.set(s.id, s);
    return map;
  }, [sources]);

  const recentBook: Book | null = history[0] ?? books[0] ?? null;

  const notify = useCallback((message: string) => {
    setToast(message);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 3200);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  // Keep native Electron window title clean
  useEffect(() => {
    if (activeReader) return;
    const item = NAV_ITEMS.find((n) => n.id === section);
    getDesktopApi()?.setTitle(`${item ? item.label : '我的书架'} - 闪耀之书`);
  }, [section, activeReader]);

  const handleOpenBook = useCallback(
    async (bookId: string) => {
      const localFound =
        books.find((b) => b.id === bookId) ??
        history.find((b) => b.id === bookId) ??
        (await getBookById(bookId));
      const bookType: 'novel' | 'comic' =
        localFound?.bookType === 'comic' ? 'comic' : 'novel';
      setActiveReader({ bookId, bookType });
    },
    [books, history]
  );

  const handleCloseReader = useCallback(() => {
    setActiveReader(null);
    void getDesktopApi()?.setStealthMode(false);
  }, []);

  const handleCrossSourceSearch = useCallback((title: string, type: 'novel' | 'comic') => {
    setSearchSeed((prev) => ({ query: title, type, nonce: prev.nonce + 1 }));
    setSection('search');
  }, []);

  const handleOpenSettingsFromReader = useCallback(() => {
    setActiveReader(null);
    void getDesktopApi()?.setStealthMode(false);
    setSection('settings');
  }, []);

  return (
    <View style={[styles.root, { backgroundColor: palette.bg }]}>
      {activeReader ? (
        activeReader.bookType === 'comic' ? (
          <DesktopComicReader
            bookId={activeReader.bookId}
            palette={palette}
            onBack={handleCloseReader}
            onOpenSettings={handleOpenSettingsFromReader}
            onNotify={notify}
          />
        ) : (
          <DesktopNovelReader
            bookId={activeReader.bookId}
            palette={palette}
            onBack={handleCloseReader}
            onOpenSettings={handleOpenSettingsFromReader}
            onNotify={notify}
          />
        )
      ) : (
        <View style={styles.shell}>
          {/* Collapsible Left Navigation Sidebar */}
          <View
            style={[
              styles.sidebar,
              {
                width: sidebarCollapsed ? 68 : 220,
                backgroundColor: palette.sidebarBg,
                borderRightColor: palette.border,
              },
            ]}
          >
            {/* Brand Header */}
            <View style={[styles.brandRow, { borderBottomColor: palette.border }]}>
              <View style={[styles.brandLogo, { backgroundColor: palette.accent }]}>
                <Ionicons name="sparkles" size={16} color="#FFFFFF" />
              </View>
              {!sidebarCollapsed && (
                <View style={styles.brandTextWrap}>
                  <Text style={[styles.brandTitle, { color: palette.text }]} numberOfLines={1}>
                    闪耀之书
                  </Text>
                  <Text style={[styles.brandSub, { color: palette.subText }]} numberOfLines={1}>
                    Windows 桌面版
                  </Text>
                </View>
              )}
              <Pressable
                onPress={() => setSidebarCollapsed((v) => !v)}
                style={styles.collapseBtn}
              >
                <Ionicons
                  name={sidebarCollapsed ? 'chevron-forward' : 'chevron-back'}
                  size={16}
                  color={palette.subText}
                />
              </Pressable>
            </View>

            {/* Primary Nav Items */}
            <View style={styles.navList}>
              {NAV_ITEMS.map((item) => {
                const active = section === item.id;
                return (
                  <Pressable
                    key={item.id}
                    onPress={() => setSection(item.id)}
                    style={[
                      styles.navItem,
                      sidebarCollapsed && styles.navItemCollapsed,
                      active && { backgroundColor: palette.accentSoft },
                    ]}
                  >
                    <Ionicons
                      name={item.icon}
                      size={18}
                      color={active ? palette.accent : palette.subText}
                    />
                    {!sidebarCollapsed && (
                      <Text
                        style={[
                          styles.navLabel,
                          {
                            color: active ? palette.accent : palette.text,
                            fontWeight: active ? '700' : '500',
                          },
                        ]}
                        numberOfLines={1}
                      >
                        {item.label}
                      </Text>
                    )}
                    {!sidebarCollapsed && item.id === 'sources' && sources.length > 0 && (
                      <View style={[styles.navBadge, { backgroundColor: palette.subCardBg }]}>
                        <Text style={[styles.navBadgeText, { color: palette.subText }]}>
                          {sources.filter((s) => s.enabled).length}
                        </Text>
                      </View>
                    )}
                  </Pressable>
                );
              })}
            </View>

            {/* Bottom Area: Quick Continue Reading Card + Theme Toggle */}
            <View style={styles.sidebarFooter}>
              {recentBook && !sidebarCollapsed && (
                <Pressable
                  onPress={() => void handleOpenBook(recentBook.id)}
                  style={[
                    styles.continueCard,
                    { backgroundColor: palette.cardBg, borderColor: palette.border },
                  ]}
                >
                  <MultiCandidateCover
                    title={recentBook.title}
                    coverColor={recentBook.coverColor}
                    candidates={
                      recentBook.coverUrl
                        ? [
                            {
                              uri: recentBook.coverUrl,
                              headers: buildCoverRequestHeaders(recentBook.coverUrl, {
                                sourceRecord: recentBook.sourceId
                                  ? sourceMap.get(recentBook.sourceId)
                                  : undefined,
                                bookUrl: recentBook.bookUrl,
                              }),
                            },
                          ]
                        : []
                    }
                    style={styles.continueCoverBox}
                    titleLines={2}
                    titleFontSize={9}
                  />
                  <View style={styles.continueInfo}>
                    <Text style={[styles.continueHint, { color: palette.accent }]}>
                      继续阅读
                    </Text>
                    <Text style={[styles.continueTitle, { color: palette.text }]} numberOfLines={1}>
                      {recentBook.title}
                    </Text>
                    <Text style={[styles.continueMeta, { color: palette.subText }]} numberOfLines={1}>
                      第 {recentBook.currentChapterIndex + 1} / {Math.max(1, recentBook.totalChapters)}{' '}
                      {recentBook.bookType === 'comic' ? '话' : '章'}
                    </Text>
                  </View>
                </Pressable>
              )}

              <Pressable
                onPress={handleToggleDarkUi}
                style={[
                  styles.themeToggleBtn,
                  sidebarCollapsed && styles.navItemCollapsed,
                  { backgroundColor: palette.cardBg, borderColor: palette.border },
                ]}
              >
                <Ionicons
                  name={isDarkUi ? 'sunny-outline' : 'moon-outline'}
                  size={16}
                  color={palette.subText}
                />
                {!sidebarCollapsed && (
                  <Text style={[styles.themeToggleText, { color: palette.text }]}>
                    {isDarkUi ? '切换浅色模式' : '切换深色模式'}
                  </Text>
                )}
              </Pressable>
            </View>
          </View>

          {/* Main Workspace */}
          <View style={styles.mainContent}>
            {section === 'shelf' && (
              <DesktopBookshelf
                palette={palette}
                onOpenBook={(id) => void handleOpenBook(id)}
                onGoSearch={() => setSection('search')}
                onNotify={notify}
              />
            )}
            {section === 'discover' && (
              <DesktopDiscover
                palette={palette}
                onOpenBook={(id) => void handleOpenBook(id)}
                onCrossSourceSearch={handleCrossSourceSearch}
                onGoSources={() => setSection('sources')}
                onNotify={notify}
              />
            )}
            {section === 'search' && (
              <DesktopSearch
                palette={palette}
                initialQuery={searchSeed.query}
                initialType={searchSeed.type}
                searchNonce={searchSeed.nonce}
                onOpenBook={(id) => void handleOpenBook(id)}
                onGoSources={() => setSection('sources')}
                onNotify={notify}
              />
            )}
            {section === 'sources' && (
              <DesktopSources palette={palette} onNotify={notify} />
            )}
            {section === 'settings' && (
              <DesktopSettings
                palette={palette}
                isDarkUi={isDarkUi}
                onToggleDarkUi={handleToggleDarkUi}
                onNotify={notify}
              />
            )}
          </View>
        </View>
      )}

      {/* Global Floating Toast */}
      {toast && (
        <View style={styles.toastWrap} pointerEvents="none">
          <View
            style={[
              styles.toastPill,
              { backgroundColor: palette.isDark ? '#1F2937' : '#111827' },
            ]}
          >
            <Text style={styles.toastText}>{toast}</Text>
          </View>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  shell: { flex: 1, flexDirection: 'row' },
  sidebar: {
    borderRightWidth: 1,
    justifyContent: 'space-between',
  },
  brandRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 15,
    borderBottomWidth: 1,
    gap: 10,
  },
  brandLogo: {
    width: 30,
    height: 30,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  brandTextWrap: { flex: 1, minWidth: 0 },
  brandTitle: { fontSize: 14, fontWeight: '800' },
  brandSub: { fontSize: 10, marginTop: 1 },
  collapseBtn: { padding: 4 },
  navList: {
    flex: 1,
    paddingHorizontal: 10,
    paddingVertical: 14,
    gap: 5,
  },
  navItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 10,
  },
  navItemCollapsed: {
    justifyContent: 'center',
    paddingHorizontal: 0,
  },
  navLabel: { flex: 1, fontSize: 13 },
  navBadge: {
    paddingHorizontal: 7,
    paddingVertical: 1,
    borderRadius: 999,
  },
  navBadgeText: { fontSize: 11, fontWeight: '600' },
  sidebarFooter: {
    padding: 10,
    gap: 8,
  },
  continueCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 9,
    borderRadius: 11,
    borderWidth: 1,
  },
  continueCoverBox: {
    width: 42,
    height: 58,
    borderRadius: 7,
    overflow: 'hidden',
  },
  continueInfo: { flex: 1, minWidth: 0, gap: 2 },
  continueHint: { fontSize: 10, fontWeight: '700' },
  continueTitle: { fontSize: 12, fontWeight: '700' },
  continueMeta: { fontSize: 11 },
  themeToggleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 10,
    borderWidth: 1,
  },
  themeToggleText: { fontSize: 12, fontWeight: '600' },
  mainContent: { flex: 1, minWidth: 0 },
  toastWrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 24,
    alignItems: 'center',
  },
  toastPill: {
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 999,
    maxWidth: 520,
  },
  toastText: { color: '#F9FAFB', fontSize: 13, fontWeight: '600' },
});
