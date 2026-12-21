import { Ionicons } from '@expo/vector-icons';
import { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import {
  PAGE_TURN_MODES,
  READER_THEME_LIST,
  type ReaderThemeConfig,
} from '@/constants/reader-themes';
import type { SearchBookCandidate } from '@/engine/legadoTypes';
import type {
  Chapter,
  ComicOrientation,
  ComicReadMode,
  PageTurnMode,
  ReaderThemeId,
} from '@/types/models';

const TOC_ITEM_HEIGHT = 40;

export type ActiveHudPanel = null | 'toc' | 'style' | 'tts' | 'source';
export type TtsStatus = 'idle' | 'playing' | 'paused';

export interface ReaderHudProps {
  visible: boolean;
  topInset: number;
  bottomInset: number;
  leftInset?: number;
  rightInset?: number;
  bookTitle: string;
  isComicBook: boolean;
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
  ttsStatus: TtsStatus;
  ttsRate: number;
  sourceCandidates: SearchBookCandidate[];
  searchingSources: boolean;
  switchingSourceId: string | null;
  onBack: () => void;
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
  onToggleTtsPlayPause: () => void;
  onStopTts: () => void;
  onCycleTtsRate: () => void;
  onOpenSourceSwitcher: () => void;
  onSelectSourceCandidate: (candidate: SearchBookCandidate) => void;
}

export function ReaderHud(props: ReaderHudProps) {
  const {
    visible,
    topInset,
    bottomInset,
    leftInset = 0,
    rightInset = 0,
    bookTitle,
    isComicBook,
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
    ttsStatus,
    ttsRate,
    sourceCandidates,
    searchingSources,
    switchingSourceId,
    onBack,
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
    onToggleTtsPlayPause,
    onStopTts,
    onCycleTtsRate,
    onOpenSourceSwitcher,
    onSelectSourceCandidate,
  } = props;

  const [tocReversed, setTocReversed] = useState(false);

  const orderedChapters = useMemo(
    () => (tocReversed ? [...chapters].reverse() : chapters),
    [chapters, tocReversed]
  );

  const ttsActive = ttsStatus !== 'idle';

  if (!visible) {
    if (!isComicBook && ttsActive) {
      return (
        <View
          style={[
            styles.floatingTtsBar,
            {
              bottom: Math.max(20, bottomInset + 12),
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

  const currentListPosition = tocReversed
    ? Math.max(0, chapters.length - 1 - currentChapterIndex)
    : currentChapterIndex;
  const tocInitialIndex = Math.max(
    0,
    Math.min(Math.max(0, orderedChapters.length - 1), currentListPosition - 2)
  );

  const progressRatio =
    chapters.length <= 1 ? 1 : (currentChapterIndex + 1) / chapters.length;

  const togglePanel = (p: Exclude<ActiveHudPanel, null>) => {
    onSetPanel(activePanel === p ? null : p);
  };

  return (
    <>
      {/* Top Bar */}
      <View
        style={[
          styles.topBar,
          {
            paddingTop: Math.max(12, topInset + 4),
            paddingLeft: Math.max(14, leftInset + 8),
            paddingRight: Math.max(14, rightInset + 8),
            backgroundColor: theme.hudBackground,
            borderBottomColor: theme.border,
          },
        ]}>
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
        </View>
      </View>

      {/* Bottom Sheet HUD */}
      <View
        style={[
          styles.bottomBar,
          {
            paddingBottom: Math.max(14, bottomInset + 6),
            paddingLeft: leftInset,
            paddingRight: rightInset,
            backgroundColor: theme.hudBackground,
            borderTopColor: theme.border,
          },
        ]}>
        {/* Expandable Panel: TOC */}
        {activePanel === 'toc' && (
          <View style={[styles.panelBox, { borderBottomColor: theme.border }]}>
            <View style={styles.tocHeaderRow}>
              <Text style={[styles.panelTitle, { color: theme.subText, marginBottom: 0 }]}>
                目录（第 {currentChapterIndex + 1} / {chapters.length} 章）
              </Text>
              <Pressable
                onPress={() => setTocReversed((r) => !r)}
                style={styles.tocSortBtn}>
                <Ionicons name="swap-vertical-outline" size={14} color={theme.accent} />
                <Text style={{ color: theme.accent, fontSize: 12, fontWeight: '600' }}>
                  {tocReversed ? '倒序' : '正序'}
                </Text>
              </Pressable>
            </View>
            <FlatList
              key={tocReversed ? 'desc' : 'asc'}
              data={orderedChapters}
              keyExtractor={(item) => item.id}
              style={styles.tocList}
              getItemLayout={(_, index) => ({
                length: TOC_ITEM_HEIGHT,
                offset: TOC_ITEM_HEIGHT * index,
                index,
              })}
              initialScrollIndex={orderedChapters.length > 0 ? tocInitialIndex : undefined}
              initialNumToRender={20}
              maxToRenderPerBatch={30}
              windowSize={7}
              renderItem={({ item }) => {
                const active = item.chapterIndex === currentChapterIndex;
                return (
                  <Pressable
                    onPress={() => onSelectChapter(item.chapterIndex)}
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
                      {item.title}
                    </Text>
                    {active && (
                      <Text style={{ color: theme.accent, fontSize: 11, fontWeight: '600' }}>
                        当前
                      </Text>
                    )}
                  </Pressable>
                );
              }}
            />
          </View>
        )}

        {/* Expandable Panel: Style & Page Turn Mode (Novel vs Comic) */}
        {activePanel === 'style' && (
          <View style={[styles.panelBox, { borderBottomColor: theme.border, gap: 14 }]}>
            {isComicBook ? (
              <>
                {/* Screen Orientation: Portrait vs Landscape */}
                <View style={styles.controlRow}>
                  <Text style={[styles.controlLabel, { color: theme.subText }]}>屏幕方向</Text>
                  <View style={styles.pillRow}>
                    {(
                      [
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

                {/* Comic Reading Mode: Vertical Strip vs Horizontal Paging */}
                <View style={styles.controlRow}>
                  <Text style={[styles.controlLabel, { color: theme.subText }]}>阅读方式</Text>
                  <View style={styles.pillRow}>
                    {(
                      [
                        { id: 'vertical', label: '条漫竖滑' },
                        { id: 'horizontal', label: '横向翻页' },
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

                <Text style={{ color: theme.subText, fontSize: 11 }}>
                  支持双指捏合自由缩放（1x–3.8x）、双击快速放大 / 还原，放大后可自由拖动画面。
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
          </View>
        )}

        {/* Expandable Panel: Source Switcher */}
        {activePanel === 'source' && (
          <View style={[styles.panelBox, { borderBottomColor: theme.border }]}>
            <View style={styles.tocHeaderRow}>
              <Text style={[styles.panelTitle, { color: theme.subText, marginBottom: 0 }]}>
                一键换源 · {bookTitle}
              </Text>
              {searchingSources && <ActivityIndicator size="small" color={theme.accent} />}
            </View>
            {sourceCandidates.length === 0 ? (
              <Text style={{ color: theme.subText, fontSize: 12, paddingVertical: 14 }}>
                {searchingSources
                  ? '正在并发检索其他可用书源…'
                  : '未找到其他可用书源，可在「书源」页导入更多书源。'}
              </Text>
            ) : (
              <FlatList
                data={sourceCandidates}
                keyExtractor={(item, index) => `${item.sourceId}:${item.bookUrl}:${index}`}
                style={styles.sourceList}
                renderItem={({ item }) => {
                  const isCurrent = item.sourceId === sourceId;
                  const isSwitching = switchingSourceId === item.sourceId;
                  return (
                    <Pressable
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
                          {item.sourceName}
                        </Text>
                        <Text style={{ color: theme.subText, fontSize: 11, marginTop: 2 }} numberOfLines={1}>
                          {item.latestChapter || item.author}
                        </Text>
                      </View>
                      {isSwitching ? (
                        <ActivityIndicator size="small" color={theme.accent} />
                      ) : (
                        <Text style={{ color: theme.subText, fontSize: 11 }}>
                          {isCurrent ? '当前' : `${item.latencyMs}ms`}
                        </Text>
                      )}
                    </Pressable>
                  );
                }}
              />
            )}
          </View>
        )}

        {/* Expandable Panel: TTS */}
        {activePanel === 'tts' && (
          <View style={[styles.panelBox, { borderBottomColor: theme.border }]}>
            <View style={styles.controlRow}>
              <View style={{ flex: 1, marginRight: 10 }}>
                <Text style={{ color: theme.text, fontSize: 13, fontWeight: '600' }}>
                  系统离线听书（AVSpeech）
                </Text>
                <Text style={{ color: theme.subText, fontSize: 11, marginTop: 2 }}>
                  {ttsStatus === 'playing'
                    ? `正在朗读 · 第 ${currentPageIndex + 1} / ${Math.max(1, totalPages)} 页`
                    : ttsStatus === 'paused'
                      ? `已暂停 · 第 ${currentPageIndex + 1} / ${Math.max(1, totalPages)} 页`
                      : `从当前页（第 ${currentPageIndex + 1} / ${Math.max(1, totalPages)} 页）开始朗读`}
                </Text>
              </View>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <Pressable
                  onPress={onCycleTtsRate}
                  style={[styles.ttsRateBtn, { borderColor: theme.border }]}>
                  <Text style={{ color: theme.text, fontSize: 12, fontWeight: '600' }}>
                    {ttsRate.toFixed(1)}x
                  </Text>
                </Pressable>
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
          </View>
        )}

        {/* Chapter Progress Row */}
        <View style={styles.chapterRow}>
          <Pressable
            onPress={onPrevChapter}
            disabled={currentChapterIndex <= 0}
            style={{ opacity: currentChapterIndex <= 0 ? 0.35 : 1, paddingVertical: 4 }}>
            <Text style={{ color: theme.text, fontSize: 12, fontWeight: '500' }}>上一章</Text>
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
            onPress={onNextChapter}
            disabled={currentChapterIndex >= chapters.length - 1}
            style={{
              opacity: currentChapterIndex >= chapters.length - 1 ? 0.35 : 1,
              paddingVertical: 4,
            }}>
            <Text style={{ color: theme.text, fontSize: 12, fontWeight: '500' }}>下一章</Text>
          </Pressable>
        </View>

        {/* Action Toolbar */}
        <View style={styles.actionRow}>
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
                {ttsStatus === 'playing'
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
    </>
  );
}

const styles = StyleSheet.create({
  topBar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 30,
    paddingHorizontal: 14,
    paddingBottom: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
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
  sourceList: { maxHeight: 200 },
  sourceItem: {
    paddingVertical: 9,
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
  panelTitle: { fontSize: 12, fontWeight: '600', marginBottom: 8 },
  tocHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  tocSortBtn: { flexDirection: 'row', alignItems: 'center', gap: 3, paddingVertical: 2 },
  tocList: { height: 240 },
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
    gap: 12,
  },
  progressTrack: { flex: 1, height: 4, borderRadius: 2, overflow: 'hidden' },
  progressFill: { height: '100%', borderRadius: 2 },
  actionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    paddingTop: 6,
  },
  actionBtn: { alignItems: 'center', gap: 3, paddingHorizontal: 12, paddingVertical: 4 },
  actionLabel: { fontSize: 11, fontWeight: '500' },
});
