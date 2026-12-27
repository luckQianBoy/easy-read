import { Ionicons } from '@expo/vector-icons';
import { type ComponentRef, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';

import { ReaderBrightnessSlider } from '@/components/reader/ReaderBrightnessSlider';
import { TtsSpeedSlider } from '@/components/reader/TtsSpeedSlider';
import {
  PAGE_TURN_MODES,
  READER_THEME_LIST,
  type ReaderThemeConfig,
} from '@/constants/reader-themes';
import {
  AZURE_STYLE_LABELS,
  AZURE_VOICE_PRESETS,
  getAzureVoicePreset,
  resolveSupportedStyle,
} from '@/engine/azureTtsConfig';
import type { BookCacheMode, BookCacheProgress } from '@/engine/chapterCacheManager';
import type { SearchBookCandidate } from '@/engine/legadoTypes';
import type {
  Chapter,
  ComicOrientation,
  ComicReadMode,
  PageTurnMode,
  ReaderFontId,
  ReaderThemeId,
  TtsEngineId,
} from '@/types/models';
import { filterTocChapters } from '@/utils/readerChrome';
import { READER_FONT_OPTIONS } from '@/utils/readerFonts';

const TOC_ITEM_HEIGHT = 40;

export type ActiveHudPanel = null | 'toc' | 'style' | 'tts' | 'source' | 'cache';
export type TtsStatus = 'idle' | 'playing' | 'paused';

export interface SystemVoiceOption {
  identifier: string;
  name: string;
  isEnhanced: boolean;
}

export interface ReaderHudProps {
  visible: boolean;
  topInset: number;
  bottomInset: number;
  leftInset?: number;
  rightInset?: number;
  bookTitle: string;
  isComicBook: boolean;
  isOnlineBook: boolean;
  inShelf: boolean;
  sourceId: string | null;
  sourceName: string;
  theme: ReaderThemeConfig;
  activePanel: ActiveHudPanel;
  chapters: Chapter[];
  currentChapterIndex: number;
  currentPageIndex: number;
  totalPages: number;
  fontSize: number;
  lineHeight: number;
  pageTurnMode: PageTurnMode;
  comicOrientation: ComicOrientation;
  comicReadMode: ComicReadMode;
  comicWebtoonWidthPct: number;
  comicWebtoonGap: boolean;
  comicCoverStandalone: boolean;
  readerBrightness: number;
  readerBrightnessFollowSystem: boolean;
  readerFont: ReaderFontId;
  volumeKeyPageTurn: boolean;
  ttsStatus: TtsStatus;
  ttsRate: number;
  ttsEngine: TtsEngineId;
  ttsSystemVoice: string;
  edgeVoice: string;
  systemVoices: SystemVoiceOption[];
  azureConfigured: boolean;
  azureVoice: string;
  azureStyle: string;
  ttsNotice: string | null;
  sleepTimerLabel: string;
  sleepTimerWaitingSentence: boolean;
  cacheProgress: BookCacheProgress | null;
  bookCacheSizeBytes: number;
  sourceCandidates: SearchBookCandidate[];
  searchingSources: boolean;
  sourceScanProgress?: { completed: number; total: number } | null;
  switchingSourceId: string | null;
  onBack: () => void;
  onCloseHud: () => void;
  onAddToShelf: () => void;
  onSetPanel: (panel: ActiveHudPanel) => void;
  onOpenTtsPanel: () => void;
  onSelectChapter: (index: number) => void;
  onPrevChapter: () => void;
  onNextChapter: () => void;
  onFontSizeChange: (delta: number) => void;
  onLineHeightChange: (delta: number) => void;
  onSelectTheme: (theme: ReaderThemeId) => void;
  onSelectPageTurnMode: (mode: PageTurnMode) => void;
  onSelectComicOrientation: (orientation: ComicOrientation) => void;
  onSelectComicReadMode: (mode: ComicReadMode) => void;
  onSelectComicWebtoonWidthPct: (pct: number) => void;
  onToggleComicWebtoonGap: (gap: boolean) => void;
  onToggleComicCoverStandalone: (standalone: boolean) => void;
  onChangeBrightness: (nextBrightness: number) => void;
  onToggleBrightnessFollowSystem: (follow: boolean) => void;
  onSelectReaderFont: (font: ReaderFontId) => void;
  onToggleVolumeKeyPageTurn: (enabled: boolean) => void;
  onToggleTtsPlayPause: () => void;
  onStopTts: () => void;
  onChangeTtsRate: (nextRate: number) => void;
  onSelectTtsEngine: (engine: TtsEngineId) => void;
  onSelectSystemVoice: (voiceId: string) => void;
  onSelectEdgeVoice: (voiceId: string) => void;
  onSelectAzureVoice: (voiceId: string) => void;
  onOpenTtsSettings: () => void;
  onOpenSleepTimer: () => void;
  onStartCache: (mode: BookCacheMode, selectedIndexes?: number[]) => void;
  onCancelCache: () => void;
  onClearBookCache: () => void;
  onOpenSourceSwitcher: () => void;
  onRefreshSources: () => void;
  onSelectSourceCandidate: (candidate: SearchBookCandidate) => void;
}

const SOURCE_ITEM_HEIGHT = 54;

export function ReaderHud(props: ReaderHudProps) {
  const {
    visible,
    topInset,
    bottomInset,
    leftInset = 0,
    rightInset = 0,
    bookTitle,
    isComicBook,
    isOnlineBook,
    inShelf,
    sourceId,
    sourceName,
    theme,
    activePanel,
    chapters,
    currentChapterIndex,
    currentPageIndex,
    totalPages,
    fontSize,
    lineHeight,
    pageTurnMode,
    comicOrientation,
    comicReadMode,
    comicWebtoonWidthPct,
    comicWebtoonGap,
    comicCoverStandalone,
    readerBrightness,
    readerBrightnessFollowSystem,
    readerFont,
    volumeKeyPageTurn,
    ttsStatus,
    ttsRate,
    ttsEngine,
    ttsSystemVoice,
    edgeVoice,
    systemVoices,
    azureConfigured,
    azureVoice,
    azureStyle,
    ttsNotice,
    sleepTimerLabel,
    sleepTimerWaitingSentence,
    cacheProgress,
    bookCacheSizeBytes,
    sourceCandidates,
    searchingSources,
    sourceScanProgress,
    switchingSourceId,
    onBack,
    onCloseHud,
    onAddToShelf,
    onSetPanel,
    onOpenTtsPanel,
    onSelectChapter,
    onPrevChapter,
    onNextChapter,
    onFontSizeChange,
    onLineHeightChange,
    onSelectTheme,
    onSelectPageTurnMode,
    onSelectComicOrientation,
    onSelectComicReadMode,
    onSelectComicWebtoonWidthPct,
    onToggleComicWebtoonGap,
    onToggleComicCoverStandalone,
    onChangeBrightness,
    onToggleBrightnessFollowSystem,
    onSelectReaderFont,
    onToggleVolumeKeyPageTurn,
    onToggleTtsPlayPause,
    onStopTts,
    onChangeTtsRate,
    onSelectTtsEngine,
    onSelectSystemVoice,
    onSelectEdgeVoice,
    onSelectAzureVoice,
    onOpenTtsSettings,
    onOpenSleepTimer,
    onStartCache,
    onCancelCache,
    onClearBookCache,
    onOpenSourceSwitcher,
    onRefreshSources,
    onSelectSourceCandidate,
  } = props;

  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const isWideHud = windowWidth >= 700;
  const isCompactLandscape = windowHeight < 520;
  const hudContentStyle = isWideHud ? styles.hudCenteredInner : undefined;
  const maxExpandablePanelHeight = isCompactLandscape
    ? Math.max(130, Math.round(windowHeight * 0.44))
    : Math.min(440, Math.round(windowHeight * 0.56));
  const tocListHeight = isCompactLandscape
    ? Math.max(92, maxExpandablePanelHeight - 86)
    : isWideHud
      ? Math.min(340, Math.round(windowHeight * 0.36))
      : 220;
  const sourceListHeight = isCompactLandscape
    ? Math.max(92, maxExpandablePanelHeight - 44)
    : 220;
  const comicCacheListHeight = isCompactLandscape
    ? Math.max(80, maxExpandablePanelHeight - 108)
    : 168;

  const [tocReversed, setTocReversed] = useState(false);
  const [tocQuery, setTocQuery] = useState('');
  const [selectedComicCacheIds, setSelectedComicCacheIds] = useState<Record<number, boolean>>({});
  const tocListRef = useRef<ComponentRef<typeof FlatList<Chapter>>>(null);
  const sourceScrollRef = useRef<ComponentRef<typeof ScrollView>>(null);

  const currentSourceIndex = useMemo(
    () => (sourceId ? sourceCandidates.findIndex((item) => item.sourceId === sourceId) : -1),
    [sourceCandidates, sourceId]
  );

  useEffect(() => {
    if (
      !visible ||
      activePanel !== 'source' ||
      currentSourceIndex <= 0 ||
      currentSourceIndex >= sourceCandidates.length
    ) {
      return;
    }
    const timer = setTimeout(() => {
      sourceScrollRef.current?.scrollTo({
        y: Math.max(0, (currentSourceIndex - 1) * SOURCE_ITEM_HEIGHT),
        animated: false,
      });
    }, 50);
    return () => clearTimeout(timer);
  }, [visible, activePanel, currentSourceIndex, sourceCandidates.length]);

  const orderedChapters = useMemo(
    () => filterTocChapters(chapters, tocQuery, tocReversed),
    [chapters, tocQuery, tocReversed]
  );

  const cachedChapterCount = useMemo(
    () => chapters.reduce((acc, c) => acc + (c.isCached ? 1 : 0), 0),
    [chapters]
  );
  const cachedComicImagesCount = useMemo(
    () => (isComicBook ? chapters.reduce((acc, c) => acc + (c.isCached ? c.wordCount : 0), 0) : 0),
    [isComicBook, chapters]
  );
  const selectedComicIndexes = useMemo(
    () =>
      isComicBook
        ? chapters
            .filter((c) => !c.isCached && Boolean(selectedComicCacheIds[c.chapterIndex]))
            .map((c) => c.chapterIndex)
        : [],
    [isComicBook, chapters, selectedComicCacheIds]
  );
  const allChaptersCached = chapters.length > 0 && cachedChapterCount >= chapters.length;
  const isCaching = cacheProgress?.status === 'running';
  const cacheRunningPct =
    isCaching && cacheProgress && cacheProgress.total > 0
      ? Math.min(99, Math.round((cacheProgress.completed / cacheProgress.total) * 100))
      : 0;
  const overallCacheRatio =
    chapters.length === 0 ? 0 : Math.min(1, cachedChapterCount / chapters.length);

  const ttsActive = ttsStatus !== 'idle';

  if (!visible) {
    if (!isComicBook && ttsActive) {
      return (
        <View
          style={[
            styles.floatingTtsBar,
            {
              bottom: Math.max(42, bottomInset + 32),
              right: Math.max(16, rightInset + 12),
              backgroundColor: theme.hudBackground,
              borderColor: theme.border,
            },
          ]}>
          <Pressable onPress={onOpenTtsPanel} style={styles.floatingTtsInfo} hitSlop={6}>
            <Ionicons
              name={ttsStatus === 'playing' ? 'volume-high' : 'pause-circle-outline'}
              size={16}
              color={theme.accent}
            />
            <Text style={[styles.floatingTtsLabel, { color: theme.text }]}>
              {ttsStatus === 'playing' ? '朗读中' : '已暂停'} · {currentPageIndex + 1}/{Math.max(1, totalPages)}
            </Text>
          </Pressable>
          {Boolean(sleepTimerLabel) && (
            <Pressable
              onPress={onOpenSleepTimer}
              style={[styles.floatingTimerPill, { backgroundColor: 'rgba(0,122,255,0.14)' }]}
              hitSlop={6}
              accessibilityLabel="听书定时关闭">
              <Ionicons name="moon-outline" size={12} color={theme.accent} />
              <Text style={[styles.floatingTimerText, { color: theme.accent }]}>
                {sleepTimerLabel}
              </Text>
            </Pressable>
          )}
          <Pressable
            onPress={onToggleTtsPlayPause}
            style={[styles.floatingTtsIconBtn, { backgroundColor: theme.accent }]}
            hitSlop={6}
            accessibilityLabel={ttsStatus === 'playing' ? '暂停听书' : '继续听书'}>
            <Ionicons
              name={ttsStatus === 'playing' ? 'pause' : 'play'}
              size={14}
              color="#FFFFFF"
            />
          </Pressable>
          <Pressable
            onPress={onStopTts}
            style={[styles.floatingTtsIconBtn, { backgroundColor: 'rgba(255,59,48,0.14)' }]}
            hitSlop={6}
            accessibilityLabel="停止听书">
            <Ionicons name="stop" size={14} color="#FF3B30" />
          </Pressable>
        </View>
      );
    }
    return null;
  }

  const currentListPosition = orderedChapters.findIndex(
    (c) => c.chapterIndex === currentChapterIndex
  );
  const tocInitialIndex =
    currentListPosition >= 0
      ? Math.max(0, Math.min(Math.max(0, orderedChapters.length - 1), currentListPosition - 2))
      : 0;

  const formatCacheBytes = (bytes: number): string => {
    if (bytes <= 0) return '0 MB';
    if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  const renderHighlightedTitle = (title: string, active: boolean) => {
    const q = tocQuery.trim();
    if (!q) return title;
    const idx = title.toLowerCase().indexOf(q.toLowerCase());
    if (idx < 0) return title;
    return (
      <>
        {title.slice(0, idx)}
        <Text
          style={{
            color: active ? theme.accent : theme.accent,
            backgroundColor: 'rgba(0,122,255,0.18)',
            fontWeight: '700',
          }}>
          {title.slice(idx, idx + q.length)}
        </Text>
        {title.slice(idx + q.length)}
      </>
    );
  };

  const progressRatio =
    chapters.length <= 1 ? 1 : (currentChapterIndex + 1) / chapters.length;
  const hasPreviousChapter = currentChapterIndex > 0;
  const hasNextChapter = currentChapterIndex < chapters.length - 1;

  const togglePanel = (p: Exclude<ActiveHudPanel, null>) => {
    onSetPanel(activePanel === p ? null : p);
  };

  return (
    <>
      {/* Full-screen transparent backdrop so tapping any gap outside HUD bars always closes HUD */}
      <Pressable
        accessible={false}
        onPress={onCloseHud}
        style={[StyleSheet.absoluteFill, styles.hudDismissBackdrop]}
      />

      {/* Top Bar */}
      <View
        style={[
          styles.topBar,
          {
            paddingTop: isCompactLandscape ? Math.max(6, topInset + 2) : Math.max(12, topInset + 4),
            paddingBottom: isCompactLandscape ? 6 : 10,
            paddingLeft: Math.max(14, leftInset + 8),
            paddingRight: Math.max(14, rightInset + 8),
            backgroundColor: theme.hudBackground,
            borderBottomColor: theme.border,
          },
        ]}>
        <View style={[styles.topBarInner, hudContentStyle]}>
        <Pressable onPress={onBack} style={styles.backBtn} hitSlop={8}>
          <Ionicons name="chevron-back" size={22} color={theme.accent} />
          <Text style={[styles.backText, { color: theme.accent }]}>
            {inShelf ? '书架' : '返回'}
          </Text>
        </Pressable>
        <View style={styles.titleBox}>
          <Text style={[styles.bookTitle, { color: theme.text }]} numberOfLines={1}>
            {bookTitle}
          </Text>
          <Text style={[styles.sourceSub, { color: theme.subText }]} numberOfLines={1}>
            {sourceName}
          </Text>
        </View>
        <View style={styles.topRightActions}>
          {!isComicBook && Boolean(sleepTimerLabel) && (
            <Pressable
              onPress={onOpenSleepTimer}
              style={[
                styles.switchSourcePill,
                styles.topTimerPill,
                { backgroundColor: 'rgba(0,122,255,0.14)' },
              ]}
              hitSlop={8}>
              <Ionicons name="moon-outline" size={12} color={theme.accent} />
              <Text style={[styles.topTimerText, { color: theme.accent }]}>
                {sleepTimerLabel}
              </Text>
            </Pressable>
          )}
          {!inShelf && (
            <Pressable
              onPress={onAddToShelf}
              style={[styles.switchSourcePill, { backgroundColor: theme.accent }]}
              hitSlop={8}>
              <Text style={{ color: '#FFFFFF', fontSize: 12, fontWeight: '600' }}>
                + 书架
              </Text>
            </Pressable>
          )}
          {isOnlineBook && (
            <Pressable
              onPress={() => togglePanel('cache')}
              style={[
                styles.switchSourcePill,
                {
                  backgroundColor:
                    activePanel === 'cache' || isCaching
                      ? theme.accent
                      : 'rgba(0,122,255,0.12)',
                },
              ]}
              hitSlop={8}>
              <Text
                style={{
                  color: activePanel === 'cache' || isCaching ? '#FFFFFF' : theme.accent,
                  fontSize: 12,
                  fontWeight: '600',
                }}>
                {isCaching ? `缓存 ${cacheRunningPct}%` : allChaptersCached ? '已缓存' : '缓存'}
              </Text>
            </Pressable>
          )}
          <Pressable
            onPress={onOpenSourceSwitcher}
            style={[
              styles.switchSourcePill,
              {
                backgroundColor:
                  activePanel === 'source' ? theme.accent : 'rgba(0,122,255,0.12)',
              },
            ]}
            hitSlop={8}>
            <Text
              style={{
                color: activePanel === 'source' ? '#FFFFFF' : theme.accent,
                fontSize: 12,
                fontWeight: '600',
              }}>
              换源
            </Text>
          </Pressable>
          <Pressable
            onPress={onCloseHud}
            accessibilityRole="button"
            accessibilityLabel="收起菜单"
            style={[
              styles.closeHudBtn,
              { backgroundColor: theme.isDark ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.06)' },
            ]}
            hitSlop={8}>
            <Ionicons name="close" size={16} color={theme.text} />
          </Pressable>
        </View>
        </View>
      </View>

      {/* Bottom Sheet HUD */}
      <View
        style={[
          styles.bottomBar,
          {
            paddingBottom: isCompactLandscape ? Math.max(6, bottomInset + 2) : Math.max(14, bottomInset + 6),
            paddingLeft: leftInset,
            paddingRight: rightInset,
            backgroundColor: theme.hudBackground,
            borderTopColor: theme.border,
          },
        ]}>
        <View style={hudContentStyle}>
        {/* Expandable Panel: TOC with Quick Search & Jump */}
        {activePanel === 'toc' && (
          <View style={[styles.panelBox, { borderBottomColor: theme.border }]}>
            <View style={styles.tocHeaderRow}>
              <Text style={[styles.panelTitle, { color: theme.subText, marginBottom: 0 }]}>
                目录（第 {currentChapterIndex + 1} / {chapters.length} {isComicBook ? '话' : '章'}
                {isOnlineBook ? ` · ${isComicBook ? '已离线' : '已缓存'} ${cachedChapterCount}` : ''}）
              </Text>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <Pressable
                  onPress={() => {
                    if (tocQuery) setTocQuery('');
                    const targetPos = tocReversed
                      ? Math.max(0, chapters.length - 1 - currentChapterIndex)
                      : currentChapterIndex;
                    setTimeout(() => {
                      tocListRef.current?.scrollToIndex({
                        index: Math.max(0, Math.min(chapters.length - 1, targetPos)),
                        animated: true,
                        viewPosition: 0.3,
                      });
                    }, 30);
                  }}
                  hitSlop={6}
                  style={styles.tocSortBtn}>
                  <Ionicons name="locate-outline" size={14} color={theme.accent} />
                  <Text style={{ color: theme.accent, fontSize: 12, fontWeight: '600' }}>定位</Text>
                </Pressable>
                <Pressable
                  onPress={() => setTocReversed((r) => !r)}
                  hitSlop={6}
                  style={styles.tocSortBtn}>
                  <Ionicons name="swap-vertical-outline" size={14} color={theme.accent} />
                  <Text style={{ color: theme.accent, fontSize: 12, fontWeight: '600' }}>
                    {tocReversed ? '倒序' : '正序'}
                  </Text>
                </Pressable>
              </View>
            </View>

            {/* Quick Chapter Number / Keyword Search Box */}
            <View
              style={[
                styles.tocSearchBox,
                {
                  backgroundColor: theme.isDark ? 'rgba(255,255,255,0.06)' : theme.background,
                  borderColor: theme.border,
                },
              ]}>
              <Ionicons name="search-outline" size={14} color={theme.subText} />
              <TextInput
                value={tocQuery}
                onChangeText={setTocQuery}
                placeholder={`搜${isComicBook ? '话数' : '章号'}或关键词，如 ${Math.min(chapters.length, currentChapterIndex + 1)}`}
                placeholderTextColor={theme.subText}
                returnKeyType="search"
                autoCorrect={false}
                style={[styles.tocSearchInput, { color: theme.text }]}
              />
              {tocQuery.length > 0 && (
                <Pressable onPress={() => setTocQuery('')} hitSlop={8}>
                  <Ionicons name="close-circle" size={16} color={theme.subText} />
                </Pressable>
              )}
            </View>

            {orderedChapters.length === 0 ? (
              <View style={styles.tocEmptyBox}>
                <Text style={{ color: theme.subText, fontSize: 12 }}>
                  未找到包含「{tocQuery.trim()}」的{isComicBook ? '话数' : '章节'}
                </Text>
              </View>
            ) : (
              <FlatList
                ref={tocListRef}
                key={`${tocReversed ? 'desc' : 'asc'}:${tocQuery.trim() ? 'filtered' : 'all'}`}
                data={orderedChapters}
                keyExtractor={(item) => item.id}
                style={[styles.tocList, { height: tocListHeight }]}
                keyboardShouldPersistTaps="handled"
                getItemLayout={(_, index) => ({
                  length: TOC_ITEM_HEIGHT,
                  offset: TOC_ITEM_HEIGHT * index,
                  index,
                })}
                initialScrollIndex={
                  !tocQuery.trim() && orderedChapters.length > 0 ? tocInitialIndex : undefined
                }
                onScrollToIndexFailed={() => undefined}
                initialNumToRender={20}
                maxToRenderPerBatch={30}
                windowSize={7}
                renderItem={({ item }) => {
                  const active = item.chapterIndex === currentChapterIndex;
                  return (
                    <Pressable
                      onPress={() => {
                        setTocQuery('');
                        onSelectChapter(item.chapterIndex);
                      }}
                      style={[
                        styles.tocItem,
                        active && { backgroundColor: 'rgba(0,122,255,0.12)' },
                      ]}>
                      <Text
                        style={[
                          styles.tocItemText,
                          { color: active ? theme.accent : theme.text },
                          active && { fontWeight: '700' },
                        ]}
                        numberOfLines={1}>
                        {renderHighlightedTitle(item.title, active)}
                      </Text>
                      {active ? (
                        <Text style={{ color: theme.accent, fontSize: 11, fontWeight: '600' }}>
                          当前
                        </Text>
                      ) : isOnlineBook && item.isCached ? (
                        <Text style={{ color: '#28A745', fontSize: 10, fontWeight: '600' }}>
                          {isComicBook ? '已离线' : '已缓存'}
                        </Text>
                      ) : null}
                    </Pressable>
                  );
                }}
              />
            )}
          </View>
        )}

        {/* Expandable Panel: Style, Brightness, Font, Volume-Key & Page Turn Mode */}
        {activePanel === 'style' && (
          <ScrollView
            style={[
              styles.panelBoxScrollable,
              { borderBottomColor: theme.border, maxHeight: maxExpandablePanelHeight },
            ]}
            contentContainerStyle={[
              styles.panelBoxScrollContent,
              isCompactLandscape && styles.panelBoxCompact,
              { gap: isCompactLandscape ? 9 : 12 },
            ]}
            showsVerticalScrollIndicator={false}
            bounces={false}>
            {/* In-App Soft Brightness Slider (shared by Novel & Comic) */}
            <ReaderBrightnessSlider
              brightness={readerBrightness}
              followSystem={readerBrightnessFollowSystem}
              theme={theme}
              onChangeBrightness={onChangeBrightness}
              onToggleFollowSystem={onToggleBrightnessFollowSystem}
            />

            {isComicBook ? (
              <>
                {/* Comic Reading Mode: Webtoon / RTL Double Spread / RTL Single / LTR Single */}
                <View style={{ gap: 6 }}>
                  <Text style={[styles.controlLabel, { color: theme.subText }]}>阅读方式</Text>
                  <View style={styles.pillRow}>
                    {(
                      [
                        { id: 'vertical', label: '条漫' },
                        { id: 'double_rtl', label: '日漫双页' },
                        { id: 'rtl', label: '日漫单页' },
                        { id: 'horizontal', label: '左→右' },
                      ] as const
                    ).map((opt) => {
                      const active = comicReadMode === opt.id;
                      return (
                        <Pressable
                          key={opt.id}
                          onPress={() => onSelectComicReadMode(opt.id)}
                          style={[
                            styles.modeBtn,
                            {
                              borderColor: active ? theme.accent : theme.border,
                              backgroundColor: active ? theme.accent : 'transparent',
                            },
                          ]}>
                          <Text
                            style={{
                              fontSize: 12,
                              fontWeight: '600',
                              color: active ? '#FFFFFF' : theme.text,
                            }}>
                            {opt.label}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>

                {/* Screen Orientation: Auto / Portrait / Landscape */}
                <View style={styles.controlRow}>
                  <Text style={[styles.controlLabel, { color: theme.subText }]}>屏幕方向</Text>
                  <View style={[styles.pillRow, { flex: 1, maxWidth: 240 }]}>
                    {(
                      [
                        { id: 'auto', label: '自动' },
                        { id: 'portrait', label: '竖屏' },
                        { id: 'landscape', label: '横屏' },
                      ] as const
                    ).map((opt) => {
                      const active = comicOrientation === opt.id;
                      return (
                        <Pressable
                          key={opt.id}
                          onPress={() => onSelectComicOrientation(opt.id)}
                          style={[
                            styles.modeBtn,
                            {
                              borderColor: active ? theme.accent : theme.border,
                              backgroundColor: active ? theme.accent : 'transparent',
                            },
                          ]}>
                          <Text
                            style={{
                              fontSize: 12,
                              fontWeight: '600',
                              color: active ? '#FFFFFF' : theme.text,
                            }}>
                            {opt.label}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>

                {/* Webtoon-specific controls */}
                {comicReadMode === 'vertical' && (
                  <>
                    <View style={{ gap: 6 }}>
                      <Text style={[styles.controlLabel, { color: theme.subText }]}>条漫宽度</Text>
                      <View style={styles.pillRow}>
                        {(
                          [
                            { value: 0, label: '自动' },
                            { value: 65, label: '65%' },
                            { value: 80, label: '80%' },
                            { value: 90, label: '90%' },
                            { value: 100, label: '全宽' },
                          ] as const
                        ).map((opt) => {
                          const active = comicWebtoonWidthPct === opt.value;
                          return (
                            <Pressable
                              key={opt.value}
                              onPress={() => onSelectComicWebtoonWidthPct(opt.value)}
                              style={[
                                styles.modeBtn,
                                {
                                  borderColor: active ? theme.accent : theme.border,
                                  backgroundColor: active ? theme.accent : 'transparent',
                                },
                              ]}>
                              <Text
                                style={{
                                  fontSize: 11,
                                  fontWeight: '600',
                                  color: active ? '#FFFFFF' : theme.text,
                                }}>
                                {opt.label}
                              </Text>
                            </Pressable>
                          );
                        })}
                      </View>
                    </View>
                    <View style={styles.controlRow}>
                      <Text style={[styles.controlLabel, { color: theme.subText }]}>
                        页间留缝（关闭为无缝拼接）
                      </Text>
                      <Switch
                        value={comicWebtoonGap}
                        onValueChange={onToggleComicWebtoonGap}
                        trackColor={{ false: theme.border, true: theme.accent }}
                      />
                    </View>
                  </>
                )}

                {/* Double-page spread controls */}
                {comicReadMode === 'double_rtl' && (
                  <View style={styles.controlRow}>
                    <Text style={[styles.controlLabel, { color: theme.subText }]}>
                      封面单页独立对齐
                    </Text>
                    <Switch
                      value={comicCoverStandalone}
                      onValueChange={onToggleComicCoverStandalone}
                      trackColor={{ false: theme.border, true: theme.accent }}
                    />
                  </View>
                )}

                <Text style={{ color: theme.subText, fontSize: 11, lineHeight: 16 }}>
                  {comicReadMode === 'vertical'
                    ? '条漫模式：超长韩漫条图自动高清切片防模糊 · 支持双指缩放与双击放大。'
                    : comicReadMode === 'double_rtl'
                      ? '日漫双页：平板横屏自动双页并排，跨页宽图自动整屏铺满，点左边缘下一页。'
                      : comicReadMode === 'rtl'
                        ? '日漫单页：点左边缘翻下一页、右边缘回上一页，支持双指缩放。'
                        : '普通单页：点右边缘翻下一页、左边缘回上一页，支持双指缩放。'}
                </Text>
              </>
            ) : (
              <>
                {/* Font Size & Line Height */}
                <View style={styles.controlRow}>
                  <Text style={[styles.controlLabel, { color: theme.subText }]}>字号</Text>
                  <View style={styles.stepperGroup}>
                    <Pressable
                      onPress={() => onFontSizeChange(-1)}
                      style={[styles.stepBtn, { borderColor: theme.border }]}>
                      <Text style={{ color: theme.text, fontWeight: '600' }}>A-</Text>
                    </Pressable>
                    <Text style={[styles.stepValue, { color: theme.text }]}>{fontSize}</Text>
                    <Pressable
                      onPress={() => onFontSizeChange(1)}
                      style={[styles.stepBtn, { borderColor: theme.border }]}>
                      <Text style={{ color: theme.text, fontWeight: '600' }}>A+</Text>
                    </Pressable>
                  </View>
                </View>

                <View style={styles.controlRow}>
                  <Text style={[styles.controlLabel, { color: theme.subText }]}>行距</Text>
                  <View style={styles.stepperGroup}>
                    <Pressable
                      onPress={() => onLineHeightChange(-0.1)}
                      style={[styles.stepBtn, { borderColor: theme.border }]}>
                      <Text style={{ color: theme.text, fontWeight: '600' }}>密</Text>
                    </Pressable>
                    <Text style={[styles.stepValue, { color: theme.text }]}>
                      {lineHeight.toFixed(1)}
                    </Text>
                    <Pressable
                      onPress={() => onLineHeightChange(0.1)}
                      style={[styles.stepBtn, { borderColor: theme.border }]}>
                      <Text style={{ color: theme.text, fontWeight: '600' }}>松</Text>
                    </Pressable>
                  </View>
                </View>

                {/* Font Family Selector */}
                <View style={{ gap: 6 }}>
                  <Text style={[styles.controlLabel, { color: theme.subText }]}>字体</Text>
                  <View style={styles.pillRow}>
                    {READER_FONT_OPTIONS.map((opt) => {
                      const active = readerFont === opt.id;
                      return (
                        <Pressable
                          key={opt.id}
                          onPress={() => onSelectReaderFont(opt.id)}
                          style={[
                            styles.modeBtn,
                            {
                              borderColor: active ? theme.accent : theme.border,
                              backgroundColor: active ? theme.accent : 'transparent',
                            },
                          ]}>
                          <Text
                            style={{
                              fontSize: 12,
                              fontWeight: '600',
                              color: active ? '#FFFFFF' : theme.text,
                            }}>
                            {opt.label}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>

                {/* Volume Key Page Turn Switch */}
                <View style={styles.controlRow}>
                  <View style={{ flex: 1, marginRight: 10 }}>
                    <Text style={[styles.controlLabel, { color: theme.text }]}>音量键翻页</Text>
                    <Text style={{ color: theme.subText, fontSize: 11, marginTop: 1 }}>
                      单手按音量 +/− 上下翻页（听书时自动恢复为调节音量）
                    </Text>
                  </View>
                  <Switch
                    value={volumeKeyPageTurn}
                    onValueChange={onToggleVolumeKeyPageTurn}
                    trackColor={{ false: theme.border, true: '#34C759' }}
                  />
                </View>

                {/* 5 Page Turn Modes */}
                <View style={{ gap: 8 }}>
                  <View style={styles.controlRow}>
                    <Text style={[styles.controlLabel, { color: theme.subText }]}>翻页</Text>
                    <Text style={{ color: theme.subText, fontSize: 11 }}>
                      {PAGE_TURN_MODES.find((m) => m.id === pageTurnMode)?.description}
                    </Text>
                  </View>
                  <View style={styles.pillRow}>
                    {PAGE_TURN_MODES.map((m) => {
                      const active = pageTurnMode === m.id;
                      return (
                        <Pressable
                          key={m.id}
                          onPress={() => onSelectPageTurnMode(m.id)}
                          style={[
                            styles.modeBtn,
                            {
                              borderColor: active ? theme.accent : theme.border,
                              backgroundColor: active ? theme.accent : 'transparent',
                            },
                          ]}>
                          <Text
                            style={{
                              fontSize: 12,
                              fontWeight: '600',
                              color: active ? '#FFFFFF' : theme.text,
                            }}>
                            {m.label}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>
              </>
            )}

            {/* 4 Reading Themes */}
            <View style={styles.controlRow}>
              <Text style={[styles.controlLabel, { color: theme.subText }]}>主题</Text>
              <View style={styles.themeRow}>
                {READER_THEME_LIST.map((item) => {
                  const active = item.id === theme.id;
                  return (
                    <Pressable
                      key={item.id}
                      onPress={() => onSelectTheme(item.id)}
                      style={[
                        styles.themeChip,
                        {
                          backgroundColor: item.background,
                          borderColor: active ? '#007AFF' : item.border,
                          borderWidth: active ? 2 : 1,
                        },
                      ]}>
                      <Text style={{ color: item.text, fontSize: 12, fontWeight: '600' }}>
                        {item.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          </ScrollView>
        )}

        {/* Expandable Panel: Source Switcher */}
        {activePanel === 'source' && (
          <View style={[styles.panelBox, { borderBottomColor: theme.border }]}>
            <View style={styles.tocHeaderRow}>
              <Text style={[styles.panelTitle, { color: theme.subText, marginBottom: 0 }]}>
                一键换源 · {bookTitle}
                {sourceCandidates.length > 0 ? `（${sourceCandidates.length}）` : ''}
              </Text>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                {searchingSources ? (
                  <>
                    {sourceScanProgress && sourceScanProgress.total > 0 && (
                      <Text style={{ color: theme.subText, fontSize: 11 }}>
                        {sourceScanProgress.completed}/{sourceScanProgress.total}
                      </Text>
                    )}
                    <ActivityIndicator size="small" color={theme.accent} />
                  </>
                ) : (
                  <Pressable onPress={onRefreshSources} hitSlop={8} style={styles.tocSortBtn}>
                    <Ionicons name="refresh-outline" size={14} color={theme.accent} />
                    <Text style={{ color: theme.accent, fontSize: 12, fontWeight: '600' }}>
                      重新搜源
                    </Text>
                  </Pressable>
                )}
              </View>
            </View>
            {sourceCandidates.length === 0 ? (
              <Text style={{ color: theme.subText, fontSize: 12, paddingVertical: 14 }}>
                {searchingSources
                  ? '正在并发检索其他可用书源…'
                  : '未找到其他可用书源，可在「书源」页导入更多书源。'}
              </Text>
            ) : (
              <ScrollView
                ref={sourceScrollRef}
                style={[styles.sourceList, { maxHeight: sourceListHeight }]}
                showsVerticalScrollIndicator
                nestedScrollEnabled>
                {sourceCandidates.map((item, index) => {
                  const isCurrent = item.sourceId === sourceId;
                  const isSwitching = switchingSourceId === item.sourceId;
                  return (
                    <Pressable
                      key={`${item.sourceId}:${item.bookUrl}:${index}`}
                      onPress={() => onSelectSourceCandidate(item)}
                      disabled={switchingSourceId != null}
                      style={[
                        styles.sourceItem,
                        isCurrent && { backgroundColor: 'rgba(0,122,255,0.12)' },
                      ]}>
                      <View style={{ flex: 1 }}>
                        <Text
                          style={{
                            color: isCurrent ? theme.accent : theme.text,
                            fontSize: 13,
                            fontWeight: isCurrent ? '700' : '600',
                          }}
                          numberOfLines={1}>
                          {index + 1}. {String(item.sourceName ?? '未知书源')}
                        </Text>
                        <Text
                          style={{ color: theme.subText, fontSize: 11, marginTop: 2 }}
                          numberOfLines={1}>
                          {String(item.latestChapter || item.author || '')}
                        </Text>
                      </View>
                      {isSwitching ? (
                        <ActivityIndicator size="small" color={theme.accent} />
                      ) : (
                        <Text
                          style={{
                            color: isCurrent ? theme.accent : theme.subText,
                            fontSize: 11,
                            fontWeight: isCurrent ? '700' : '500',
                          }}>
                          {isCurrent
                            ? '当前源'
                            : item.latencyMs > 0
                              ? `${item.latencyMs}ms`
                              : ''}
                        </Text>
                      )}
                    </Pressable>
                  );
                })}
              </ScrollView>
            )}
          </View>
        )}

        {/* Expandable Panel: Chapter / Comic Episode Offline Cache */}
        {activePanel === 'cache' && isOnlineBook && (
          <View style={[styles.panelBox, { borderBottomColor: theme.border, gap: 11 }]}>
            <View style={styles.tocHeaderRow}>
              <View style={{ flex: 1 }}>
                <Text style={{ color: theme.text, fontSize: 13, fontWeight: '600' }}>
                  {isComicBook
                    ? `漫画离线缓存 · 已离线 ${cachedChapterCount} / ${chapters.length} 话`
                    : `离线缓存 · 已缓存 ${cachedChapterCount} / ${chapters.length} 章`}
                </Text>
                <Text style={{ color: theme.subText, fontSize: 11, marginTop: 2 }} numberOfLines={2}>
                  {isCaching && cacheProgress
                    ? `正在后台缓存 ${cacheProgress.completed} / ${cacheProgress.total} ${isComicBook ? '话' : '章'}${
                        cacheProgress.detailText ? `（${cacheProgress.detailText}）` : ''
                      }${cacheProgress.failed > 0 ? ` · 失败 ${cacheProgress.failed}` : ''}`
                    : isComicBook
                      ? `已存 ${cachedComicImagesCount} 张高清漫图 · 约 ${formatCacheBytes(bookCacheSizeBytes)}（含加密图反混淆直出）`
                      : allChaptersCached
                        ? '全书章节均已缓存到本地，弱网或离线均可流畅阅读'
                        : cacheProgress?.status === 'done' && cacheProgress.failed > 0
                          ? `本次缓存完成，成功 ${cacheProgress.succeeded} 章，失败 ${cacheProgress.failed} 章（可重新点缓存补全）`
                          : '阅读时已自动预缓存后 5 章，也可手动缓存更多章节'}
                </Text>
              </View>
              {isCaching && <ActivityIndicator size="small" color={theme.accent} />}
            </View>

            <View style={[styles.progressTrack, { backgroundColor: theme.border, height: 5 }]}>
              <View
                style={[
                  styles.progressFill,
                  {
                    backgroundColor: theme.accent,
                    width: `${Math.round(overallCacheRatio * 100)}%`,
                  },
                ]}
              />
            </View>

            {/* Comic Episode Multi-Select Picker */}
            {isComicBook && !isCaching && !allChaptersCached && (
              <FlatList
                data={chapters}
                keyExtractor={(item) => item.id}
                style={[styles.comicCacheList, { maxHeight: comicCacheListHeight }]}
                initialScrollIndex={Math.max(0, Math.min(chapters.length - 1, currentChapterIndex))}
                getItemLayout={(_, index) => ({
                  length: 38,
                  offset: 38 * index,
                  index,
                })}
                onScrollToIndexFailed={() => undefined}
                renderItem={({ item }) => {
                  const checked = Boolean(selectedComicCacheIds[item.chapterIndex]);
                  const isCurrent = item.chapterIndex === currentChapterIndex;
                  return (
                    <Pressable
                      disabled={item.isCached}
                      onPress={() =>
                        setSelectedComicCacheIds((prev) => ({
                          ...prev,
                          [item.chapterIndex]: !prev[item.chapterIndex],
                        }))
                      }
                      style={[
                        styles.comicCacheRow,
                        {
                          borderColor: checked ? theme.accent : theme.border,
                          backgroundColor: item.isCached
                            ? 'rgba(52,199,89,0.10)'
                            : checked
                              ? 'rgba(0,122,255,0.12)'
                              : 'transparent',
                        },
                      ]}>
                      <Text
                        style={{
                          flex: 1,
                          fontSize: 12,
                          color: item.isCached ? theme.subText : theme.text,
                          fontWeight: isCurrent ? '700' : '500',
                        }}
                        numberOfLines={1}>
                        {item.title}
                        {isCurrent ? '（当前）' : ''}
                      </Text>
                      <Text
                        style={{
                          fontSize: 11,
                          fontWeight: '600',
                          color: item.isCached
                            ? '#28A745'
                            : checked
                              ? theme.accent
                              : theme.subText,
                        }}>
                        {item.isCached
                          ? `✓ 已离线${item.wordCount > 0 ? ` · ${item.wordCount}图` : ''}`
                          : checked
                            ? '✓ 已选'
                            : '勾选'}
                      </Text>
                    </Pressable>
                  );
                }}
              />
            )}

            <View style={styles.cacheBtnRow}>
              {isCaching ? (
                <Pressable
                  onPress={onCancelCache}
                  style={[styles.cacheActionBtn, { borderColor: '#FF3B30', borderWidth: 1 }]}>
                  <Text style={{ color: '#FF3B30', fontSize: 13, fontWeight: '600' }}>
                    停止缓存
                  </Text>
                </Pressable>
              ) : isComicBook ? (
                <>
                  {selectedComicIndexes.length > 0 ? (
                    <Pressable
                      onPress={() => {
                        onStartCache('selected', selectedComicIndexes);
                        setSelectedComicCacheIds({});
                      }}
                      style={[styles.cacheActionBtn, { backgroundColor: theme.accent }]}>
                      <Text style={{ color: '#FFFFFF', fontSize: 12, fontWeight: '600' }}>
                        缓存已选（{selectedComicIndexes.length} 话）
                      </Text>
                    </Pressable>
                  ) : (
                    <Pressable
                      onPress={() => onStartCache('ahead10')}
                      disabled={allChaptersCached}
                      style={[
                        styles.cacheActionBtn,
                        {
                          borderColor: theme.border,
                          borderWidth: 1,
                          opacity: allChaptersCached ? 0.45 : 1,
                        },
                      ]}>
                      <Text style={{ color: theme.text, fontSize: 12, fontWeight: '600' }}>
                        缓存后 10 话
                      </Text>
                    </Pressable>
                  )}
                  <Pressable
                    onPress={() => onStartCache('all')}
                    disabled={allChaptersCached}
                    style={[
                      styles.cacheActionBtn,
                      {
                        backgroundColor: allChaptersCached ? theme.border : theme.accent,
                      },
                    ]}>
                    <Text
                      style={{
                        color: allChaptersCached ? theme.subText : '#FFFFFF',
                        fontSize: 12,
                        fontWeight: '600',
                      }}>
                      {allChaptersCached ? '✓ 全本已离线' : '缓存全部话数'}
                    </Text>
                  </Pressable>
                </>
              ) : (
                <>
                  <Pressable
                    onPress={() => onStartCache('ahead50')}
                    disabled={allChaptersCached}
                    style={[
                      styles.cacheActionBtn,
                      {
                        borderColor: theme.border,
                        borderWidth: 1,
                        opacity: allChaptersCached ? 0.45 : 1,
                      },
                    ]}>
                    <Text style={{ color: theme.text, fontSize: 13, fontWeight: '600' }}>
                      缓存后 50 章
                    </Text>
                  </Pressable>
                  <Pressable
                    onPress={() => onStartCache('all')}
                    disabled={allChaptersCached}
                    style={[
                      styles.cacheActionBtn,
                      {
                        backgroundColor: allChaptersCached ? theme.border : theme.accent,
                      },
                    ]}>
                    <Text
                      style={{
                        color: allChaptersCached ? theme.subText : '#FFFFFF',
                        fontSize: 13,
                        fontWeight: '600',
                      }}>
                      {allChaptersCached ? '✓ 全文已缓存' : '缓存全文'}
                    </Text>
                  </Pressable>
                </>
              )}
            </View>

            {!isCaching && cachedChapterCount > 0 && (
              <Pressable
                onPress={onClearBookCache}
                style={[styles.cacheClearBtn, { borderColor: theme.border }]}>
                <Ionicons name="trash-outline" size={14} color="#FF3B30" />
                <Text style={{ color: '#FF3B30', fontSize: 12, fontWeight: '600' }}>
                  清空本书缓存（{cachedChapterCount} {isComicBook ? '话' : '章'}
                  {bookCacheSizeBytes > 0 ? ` · ${formatCacheBytes(bookCacheSizeBytes)}` : ''}）
                </Text>
              </Pressable>
            )}
          </View>
        )}

        {/* Expandable Panel: TTS */}
        {activePanel === 'tts' && (
          <View style={[styles.panelBox, { borderBottomColor: theme.border, gap: 10 }]}>
            <View style={styles.controlRow}>
              <View style={{ flex: 1, marginRight: 10 }}>
                <Text style={{ color: theme.text, fontSize: 13, fontWeight: '600' }}>
                  {ttsEngine === 'edge'
                    ? `Edge 免费情感 · ${getAzureVoicePreset(edgeVoice).label}`
                    : ttsEngine === 'azure' && azureConfigured
                      ? `Azure 情感 · ${getAzureVoicePreset(azureVoice).label}（${
                          AZURE_STYLE_LABELS[resolveSupportedStyle(azureVoice, azureStyle)] ?? '默认'
                        }）`
                      : '系统离线听书（AVSpeech）'}
                </Text>
                <Text style={{ color: theme.subText, fontSize: 11, marginTop: 2 }} numberOfLines={2}>
                  {ttsNotice
                    ? ttsNotice
                    : sleepTimerWaitingSentence
                      ? '定时已到 · 播完当前句自动停止'
                      : ttsStatus === 'playing'
                        ? sleepTimerLabel
                          ? `正在朗读 · 第 ${currentPageIndex + 1} / ${Math.max(1, totalPages)} 页 · 定时 ${sleepTimerLabel}`
                          : `正在朗读 · 第 ${currentPageIndex + 1} / ${Math.max(1, totalPages)} 页`
                        : ttsStatus === 'paused'
                          ? sleepTimerLabel
                            ? `已暂停 · 定时 ${sleepTimerLabel}（继续后恢复）`
                            : `已暂停 · 第 ${currentPageIndex + 1} / ${Math.max(1, totalPages)} 页`
                          : `从当前页（第 ${currentPageIndex + 1} / ${Math.max(1, totalPages)} 页）开始朗读`}
                </Text>
              </View>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <Pressable
                  onPress={onToggleTtsPlayPause}
                  style={[styles.ttsPlayBtn, { backgroundColor: theme.accent }]}>
                  <Text style={{ color: '#FFFFFF', fontSize: 12, fontWeight: '600' }}>
                    {ttsStatus === 'playing'
                      ? '暂停'
                      : ttsStatus === 'paused'
                        ? '继续'
                        : '开始听书'}
                  </Text>
                </Pressable>
                {ttsActive && (
                  <Pressable
                    onPress={onStopTts}
                    style={[styles.ttsStopBtn, { borderColor: '#FF3B30' }]}>
                    <Text style={{ color: '#FF3B30', fontSize: 12, fontWeight: '600' }}>停止</Text>
                  </Pressable>
                )}
              </View>
            </View>

            {/* Scheme A: Tactile Speed Slider + Steppers + Quick Preset Pills */}
            <TtsSpeedSlider
              rate={ttsRate}
              theme={theme}
              onCommitRate={onChangeTtsRate}
            />

            {/* Engine Switcher Row */}
            <View style={styles.ttsEngineRow}>
              <Pressable
                onPress={() => onSelectTtsEngine('edge')}
                style={[
                  styles.ttsEnginePill,
                  {
                    borderColor: ttsEngine === 'edge' ? theme.accent : theme.border,
                    backgroundColor: ttsEngine === 'edge' ? theme.accent : 'transparent',
                  },
                ]}>
                <Text
                  style={{
                    color: ttsEngine === 'edge' ? '#FFFFFF' : theme.text,
                    fontSize: 11,
                    fontWeight: '600',
                  }}>
                  Edge 免费
                </Text>
              </Pressable>
              <Pressable
                onPress={() => onSelectTtsEngine('system')}
                style={[
                  styles.ttsEnginePill,
                  {
                    borderColor: ttsEngine === 'system' ? theme.accent : theme.border,
                    backgroundColor: ttsEngine === 'system' ? theme.accent : 'transparent',
                  },
                ]}>
                <Text
                  style={{
                    color: ttsEngine === 'system' ? '#FFFFFF' : theme.text,
                    fontSize: 11,
                    fontWeight: '600',
                  }}>
                  系统离线
                </Text>
              </Pressable>
              <Pressable
                onPress={() => onSelectTtsEngine('azure')}
                style={[
                  styles.ttsEnginePill,
                  {
                    borderColor: ttsEngine === 'azure' ? theme.accent : theme.border,
                    backgroundColor: ttsEngine === 'azure' ? theme.accent : 'transparent',
                  },
                ]}>
                <Text
                  style={{
                    color: ttsEngine === 'azure' ? '#FFFFFF' : theme.text,
                    fontSize: 11,
                    fontWeight: '600',
                  }}>
                  Azure
                </Text>
              </Pressable>
              <View style={{ flex: 1 }} />
              <Pressable
                onPress={onOpenSleepTimer}
                hitSlop={6}
                style={[
                  styles.ttsTimerPill,
                  {
                    borderColor: sleepTimerLabel ? theme.accent : theme.border,
                    backgroundColor: sleepTimerLabel ? 'rgba(0,122,255,0.14)' : 'transparent',
                  },
                ]}>
                <Ionicons
                  name="moon-outline"
                  size={12}
                  color={sleepTimerLabel ? theme.accent : theme.text}
                />
                <Text
                  style={[
                    styles.ttsTimerPillText,
                    { color: sleepTimerLabel ? theme.accent : theme.text },
                  ]}>
                  {sleepTimerLabel || '定时'}
                </Text>
              </Pressable>
              <Pressable onPress={onOpenTtsSettings} style={styles.ttsConfigLink} hitSlop={6}>
                <Ionicons name="settings-outline" size={13} color={theme.accent} />
                <Text style={{ color: theme.accent, fontSize: 11, fontWeight: '600' }}>设置</Text>
              </Pressable>
            </View>

            {/* Voice Selector */}
            {ttsEngine === 'edge' ? (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.voiceChipRow}>
                {AZURE_VOICE_PRESETS.map((v) => {
                  const active = edgeVoice === v.id;
                  return (
                    <Pressable
                      key={v.id}
                      onPress={() => onSelectEdgeVoice(v.id)}
                      style={[
                        styles.voiceChip,
                        {
                          borderColor: active ? theme.accent : theme.border,
                          backgroundColor: active ? 'rgba(0,122,255,0.14)' : 'transparent',
                        },
                      ]}>
                      <Text
                        style={{
                          color: active ? theme.accent : theme.text,
                          fontSize: 11,
                          fontWeight: active ? '700' : '500',
                        }}>
                        {v.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
            ) : ttsEngine === 'azure' ? (
              azureConfigured ? (
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.voiceChipRow}>
                  {AZURE_VOICE_PRESETS.map((v) => {
                    const active = azureVoice === v.id;
                    return (
                      <Pressable
                        key={v.id}
                        onPress={() => onSelectAzureVoice(v.id)}
                        style={[
                          styles.voiceChip,
                          {
                            borderColor: active ? theme.accent : theme.border,
                            backgroundColor: active ? 'rgba(0,122,255,0.14)' : 'transparent',
                          },
                        ]}>
                        <Text
                          style={{
                            color: active ? theme.accent : theme.text,
                            fontSize: 11,
                            fontWeight: active ? '700' : '500',
                          }}>
                          {v.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </ScrollView>
              ) : (
                <Pressable
                  onPress={onOpenTtsSettings}
                  style={[styles.azurePromptBanner, { borderColor: theme.border }]}>
                  <Text style={{ color: theme.subText, fontSize: 11, flex: 1 }}>
                    尚未填写 Azure 免费 Key（每月 50 万字免费，含晓晓/云希/云健情感音色）
                  </Text>
                  <Text style={{ color: theme.accent, fontSize: 11, fontWeight: '600' }}>
                    去配置 →
                  </Text>
                </Pressable>
              )
            ) : systemVoices.length > 0 ? (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.voiceChipRow}>
                {systemVoices.slice(0, 12).map((v) => {
                  const active = ttsSystemVoice === v.identifier;
                  return (
                    <Pressable
                      key={v.identifier}
                      onPress={() => onSelectSystemVoice(v.identifier)}
                      style={[
                        styles.voiceChip,
                        {
                          borderColor: active ? theme.accent : theme.border,
                          backgroundColor: active ? 'rgba(0,122,255,0.14)' : 'transparent',
                        },
                      ]}>
                      <Text
                        style={{
                          color: active ? theme.accent : theme.text,
                          fontSize: 11,
                          fontWeight: active ? '700' : '500',
                        }}>
                        {v.name}
                        {v.isEnhanced ? ' · 增强' : ''}
                      </Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
            ) : null}
          </View>
        )}

        {/* Chapter Progress Row */}
        <View style={[styles.chapterRow, isCompactLandscape && styles.chapterRowCompact]}>
          <Pressable
            accessibilityRole="button"
            onPress={onPrevChapter}
            disabled={!hasPreviousChapter}
            style={[
              styles.chapterNavButton,
              isCompactLandscape && styles.chapterNavButtonCompact,
              !hasPreviousChapter && styles.chapterNavDisabled,
            ]}>
            <Text style={[styles.chapterNavLabel, { color: theme.text }]}>上一章</Text>
          </Pressable>
          <View style={[styles.progressTrack, { backgroundColor: theme.border }]}>
            <View
              style={[
                styles.progressFill,
                {
                  backgroundColor: theme.accent,
                  width: `${Math.round(progressRatio * 100)}%`,
                },
              ]}
            />
          </View>
          <Pressable
            accessibilityRole="button"
            onPress={onNextChapter}
            disabled={!hasNextChapter}
            style={[
              styles.chapterNavButton,
              styles.nextChapterButton,
              isCompactLandscape && styles.chapterNavButtonCompact,
              !hasNextChapter && styles.chapterNavDisabled,
            ]}>
            <Text style={[styles.chapterNavLabel, { color: theme.text }]}>下一章</Text>
          </Pressable>
        </View>

        {/* Action Toolbar */}
        <View style={[styles.actionRow, isCompactLandscape && styles.actionRowCompact]}>
          <Pressable onPress={() => togglePanel('toc')} style={styles.actionBtn}>
            <Ionicons
              name="list-outline"
              size={20}
              color={activePanel === 'toc' ? theme.accent : theme.text}
            />
            <Text
              style={[
                styles.actionLabel,
                { color: activePanel === 'toc' ? theme.accent : theme.text },
              ]}>
              目录
            </Text>
          </Pressable>

          <Pressable onPress={() => togglePanel('style')} style={styles.actionBtn}>
            <Ionicons
              name={isComicBook ? 'options-outline' : 'text-outline'}
              size={20}
              color={activePanel === 'style' ? theme.accent : theme.text}
            />
            <Text
              style={[
                styles.actionLabel,
                { color: activePanel === 'style' ? theme.accent : theme.text },
              ]}>
              {isComicBook ? '阅读设置' : '排版翻页'}
            </Text>
          </Pressable>

          {isComicBook ? (
            <Pressable
              onPress={() =>
                onSelectComicOrientation(
                  comicOrientation === 'landscape' ? 'portrait' : 'landscape'
                )
              }
              style={styles.actionBtn}>
              <Ionicons
                name={
                  comicOrientation === 'landscape'
                    ? 'phone-portrait-outline'
                    : 'phone-landscape-outline'
                }
                size={20}
                color={comicOrientation === 'landscape' ? theme.accent : theme.text}
              />
              <Text
                style={[
                  styles.actionLabel,
                  { color: comicOrientation === 'landscape' ? theme.accent : theme.text },
                ]}>
                {comicOrientation === 'landscape' ? '切回竖屏' : '横屏阅读'}
              </Text>
            </Pressable>
          ) : (
            <Pressable onPress={() => togglePanel('tts')} style={styles.actionBtn}>
              <Ionicons
                name={
                  ttsStatus === 'playing'
                    ? 'volume-high'
                    : ttsStatus === 'paused'
                      ? 'pause-circle-outline'
                      : 'headset-outline'
                }
                size={20}
                color={activePanel === 'tts' || ttsActive ? theme.accent : theme.text}
              />
              <Text
                style={[
                  styles.actionLabel,
                  { color: activePanel === 'tts' || ttsActive ? theme.accent : theme.text },
                ]}>
                {sleepTimerLabel
                  ? sleepTimerLabel
                  : ttsStatus === 'playing'
                    ? '朗读中'
                    : ttsStatus === 'paused'
                      ? '已暂停'
                      : '听书'}
              </Text>
            </Pressable>
          )}

          <Pressable
            onPress={() => onSelectTheme(theme.id === 'dark' ? 'sepia' : 'dark')}
            style={styles.actionBtn}>
            <Ionicons
              name={theme.id === 'dark' ? 'sunny-outline' : 'moon-outline'}
              size={20}
              color={theme.text}
            />
            <Text style={[styles.actionLabel, { color: theme.text }]}>
              {theme.id === 'dark' ? '日间' : '夜间'}
            </Text>
          </Pressable>
        </View>
        </View>
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  hudDismissBackdrop: {
    zIndex: 25,
  },
  topBar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 30,
    paddingHorizontal: 14,
    paddingBottom: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  topBarInner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    width: '100%',
  },
  hudCenteredInner: {
    maxWidth: 780,
    width: '100%',
    alignSelf: 'center',
  },
  backBtn: { flexDirection: 'row', alignItems: 'center', width: 64 },
  backText: { fontSize: 15, fontWeight: '500' },
  titleBox: { flex: 1, alignItems: 'center', paddingHorizontal: 8 },
  bookTitle: { fontSize: 15, fontWeight: '700' },
  sourceSub: { fontSize: 11, marginTop: 1 },
  topRightActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  switchSourcePill: {
    paddingHorizontal: 11,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  closeHudBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sourceList: { maxHeight: 220 },
  sourceItem: {
    height: SOURCE_ITEM_HEIGHT,
    paddingHorizontal: 10,
    borderRadius: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  bottomBar: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    zIndex: 30,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  panelBox: {
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  panelBoxScrollable: {
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  panelBoxScrollContent: {
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  panelBoxCompact: {
    paddingVertical: 10,
  },
  panelTitle: { fontSize: 12, fontWeight: '600', marginBottom: 8 },
  tocHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  tocSortBtn: { flexDirection: 'row', alignItems: 'center', gap: 3, paddingVertical: 2 },
  tocSearchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    height: 34,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 10,
    marginBottom: 8,
  },
  tocSearchInput: {
    flex: 1,
    fontSize: 12,
    paddingVertical: 0,
  },
  tocEmptyBox: {
    height: 110,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tocList: { height: 220 },
  comicCacheList: {
    maxHeight: 168,
  },
  comicCacheRow: {
    height: 34,
    marginBottom: 4,
    paddingHorizontal: 10,
    borderRadius: 9,
    borderWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  tocItem: {
    height: TOC_ITEM_HEIGHT,
    paddingHorizontal: 10,
    borderRadius: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  tocItemText: { fontSize: 13, flex: 1 },
  controlRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  controlLabel: { fontSize: 13, fontWeight: '500' },
  stepperGroup: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  stepBtn: {
    width: 48,
    height: 30,
    borderRadius: 8,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepValue: { width: 32, textAlign: 'center', fontSize: 13, fontWeight: '600' },
  pillRow: { flexDirection: 'row', gap: 6 },
  modeBtn: {
    flex: 1,
    height: 32,
    borderRadius: 9,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  themeRow: { flexDirection: 'row', gap: 8 },
  themeChip: {
    paddingHorizontal: 11,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ttsRateBtn: {
    height: 34,
    paddingHorizontal: 10,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ttsPlayBtn: {
    height: 34,
    paddingHorizontal: 14,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ttsStopBtn: {
    height: 34,
    paddingHorizontal: 12,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ttsEngineRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  ttsEnginePill: {
    height: 26,
    paddingHorizontal: 10,
    borderRadius: 13,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ttsTimerPill: {
    height: 26,
    paddingHorizontal: 9,
    borderRadius: 13,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  ttsTimerPillText: {
    fontSize: 11,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  topTimerPill: {
    flexDirection: 'row',
    gap: 4,
    paddingHorizontal: 9,
  },
  topTimerText: {
    fontSize: 11,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  floatingTimerPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 8,
    height: 24,
    borderRadius: 12,
  },
  floatingTimerText: {
    fontSize: 11,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  ttsConfigLink: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  voiceChipRow: {
    gap: 6,
    paddingVertical: 2,
  },
  voiceChip: {
    height: 26,
    paddingHorizontal: 10,
    borderRadius: 8,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  azurePromptBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
  },
  cacheBtnRow: {
    flexDirection: 'row',
    gap: 10,
  },
  cacheActionBtn: {
    flex: 1,
    height: 36,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cacheClearBtn: {
    height: 34,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  floatingTtsBar: {
    position: 'absolute',
    zIndex: 35,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 6,
    paddingLeft: 12,
    paddingRight: 8,
    borderRadius: 22,
    borderWidth: StyleSheet.hairlineWidth,
    shadowColor: '#000',
    shadowOpacity: 0.14,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
    elevation: 4,
  },
  floatingTtsInfo: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingRight: 2,
  },
  floatingTtsLabel: {
    fontSize: 12,
    fontWeight: '600',
  },
  floatingTtsIconBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chapterRow: {
    paddingHorizontal: 18,
    paddingTop: 12,
    paddingBottom: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  chapterRowCompact: {
    paddingTop: 4,
    paddingBottom: 2,
  },
  chapterNavButton: {
    minWidth: 56,
    minHeight: 48,
    alignItems: 'flex-start',
    justifyContent: 'center',
  },
  chapterNavButtonCompact: {
    minHeight: 32,
  },
  nextChapterButton: { alignItems: 'flex-end' },
  chapterNavLabel: { fontSize: 15, fontWeight: '500' },
  chapterNavDisabled: { opacity: 0.35 },
  progressTrack: { flex: 1, height: 4, borderRadius: 2, overflow: 'hidden' },
  progressFill: { height: '100%', borderRadius: 2 },
  actionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    paddingTop: 6,
  },
  actionRowCompact: {
    paddingTop: 2,
  },
  actionBtn: { alignItems: 'center', gap: 3, paddingHorizontal: 12, paddingVertical: 4 },
  actionLabel: { fontSize: 11, fontWeight: '500' },
});
