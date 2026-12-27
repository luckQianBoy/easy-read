import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { useRef, useState } from 'react';
import {
  type GestureResponderEvent,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';

import type { ReaderThemeConfig } from '@/constants/reader-themes';
import {
  clampSleepTimerMinutes,
  formatSleepTimerDuration,
  getSleepTimerRemainingMs,
  SLEEP_TIMER_CHAPTER_PRESETS,
  SLEEP_TIMER_CUSTOM_MAX,
  SLEEP_TIMER_CUSTOM_MIN,
  SLEEP_TIMER_TIME_PRESETS,
  type SleepTimerChapterPresetId,
  type SleepTimerState,
  type SleepTimerTimePresetId,
} from '@/utils/sleepTimer';

const THUMB_SIZE = 22;

export interface TtsSleepTimerSheetProps {
  visible: boolean;
  bottomInset: number;
  theme: ReaderThemeConfig;
  sleepTimer: SleepTimerState;
  nowMs: number;
  customMinutes: number;
  finishSentence: boolean;
  onClose: () => void;
  onSelectTimePreset: (minutes: number, presetId: 'off' | SleepTimerTimePresetId) => void;
  onSelectChapterPreset: (chapters: number, presetId: SleepTimerChapterPresetId) => void;
  onCommitCustomMinutes: (minutes: number) => void;
  onExtend10Minutes: () => void;
  onClearTimer: () => void;
  onToggleFinishSentence: (enabled: boolean) => void;
}

export function TtsSleepTimerSheet({
  visible,
  bottomInset,
  theme,
  sleepTimer,
  nowMs,
  customMinutes,
  finishSentence,
  onClose,
  onSelectTimePreset,
  onSelectChapterPreset,
  onCommitCustomMinutes,
  onExtend10Minutes,
  onClearTimer,
  onToggleFinishSentence,
}: TtsSleepTimerSheetProps) {
  const [trackWidth, setTrackWidth] = useState(0);
  const [dragMinutes, setDragMinutes] = useState<number | null>(null);
  const latestDragRef = useRef(clampSleepTimerMinutes(customMinutes));
  const lastHapticRef = useRef(-1);

  const safeCustom = clampSleepTimerMinutes(customMinutes);
  const isDragging = dragMinutes !== null;
  const displayCustom = dragMinutes ?? safeCustom;
  const ratio = Math.max(
    0,
    Math.min(
      1,
      (displayCustom - SLEEP_TIMER_CUSTOM_MIN) /
        (SLEEP_TIMER_CUSTOM_MAX - SLEEP_TIMER_CUSTOM_MIN)
    )
  );
  const thumbLeft = trackWidth > 0 ? Math.max(0, Math.min(trackWidth, ratio * trackWidth)) : 0;

  const xToMinutes = (x: number): number => {
    if (trackWidth <= 0) return safeCustom;
    const clampedX = Math.max(0, Math.min(trackWidth, x));
    const raw =
      SLEEP_TIMER_CUSTOM_MIN +
      (clampedX / trackWidth) * (SLEEP_TIMER_CUSTOM_MAX - SLEEP_TIMER_CUSTOM_MIN);
    return clampSleepTimerMinutes(raw);
  };

  const triggerHaptic = (mins: number) => {
    if (Platform.OS === 'web') return;
    if (mins !== lastHapticRef.current) {
      lastHapticRef.current = mins;
      void Haptics.selectionAsync().catch(() => undefined);
    }
  };

  const handleGrant = (e: GestureResponderEvent) => {
    const next = xToMinutes(e.nativeEvent.locationX);
    latestDragRef.current = next;
    lastHapticRef.current = next;
    setDragMinutes(next);
  };

  const handleMove = (e: GestureResponderEvent) => {
    const next = xToMinutes(e.nativeEvent.locationX);
    latestDragRef.current = next;
    setDragMinutes(next);
    triggerHaptic(next);
  };

  const handleRelease = () => {
    const finalMinutes = latestDragRef.current;
    setDragMinutes(null);
    if (Platform.OS !== 'web') {
      void Haptics.selectionAsync().catch(() => undefined);
    }
    onCommitCustomMinutes(finalMinutes);
  };

  const surfaceBg = theme.isDark ? 'rgba(255,255,255,0.06)' : theme.background;
  const isActive = sleepTimer.mode !== 'off';
  const activePresetId = sleepTimer.mode === 'off' ? 'off' : sleepTimer.presetId;

  const activeHeadline =
    sleepTimer.mode === 'time'
      ? sleepTimer.waitingSentenceEnd
        ? '播完当前句后停止'
        : formatSleepTimerDuration(getSleepTimerRemainingMs(sleepTimer, nowMs))
      : sleepTimer.mode === 'chapters'
        ? sleepTimer.remainingChapters === 1
          ? '播完本章后停止'
          : `播完剩余 ${sleepTimer.remainingChapters} 章`
        : '';

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      statusBarTranslucent
      onRequestClose={onClose}>
      <View style={styles.overlay}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
        <View
          style={[
            styles.sheet,
            {
              backgroundColor: theme.hudBackground,
              borderTopColor: theme.border,
              paddingBottom: Math.max(20, bottomInset + 12),
            },
          ]}>
          {/* Handle */}
          <View style={[styles.handle, { backgroundColor: theme.border }]} />

          {/* Header */}
          <View style={styles.headerRow}>
            <View style={{ flex: 1, marginRight: 12 }}>
              <View style={styles.titleRow}>
                <Ionicons name="moon-outline" size={16} color={theme.accent} />
                <Text style={[styles.title, { color: theme.text }]}>定时关闭</Text>
              </View>
              <Text style={[styles.subtitle, { color: theme.subText }]}>
                选择后自动倒计时，到点优雅暂停并释放后台音频
              </Text>
            </View>
            <Pressable
              onPress={onClose}
              hitSlop={8}
              style={[styles.doneBtn, { backgroundColor: surfaceBg, borderColor: theme.border }]}>
              <Text style={[styles.doneBtnText, { color: theme.text }]}>完成</Text>
            </Pressable>
          </View>

          <ScrollView
            showsVerticalScrollIndicator={false}
            bounces={false}
            contentContainerStyle={styles.scrollBody}>
            {/* Active Countdown Banner */}
            {isActive && (
              <View
                style={[
                  styles.activeBanner,
                  { backgroundColor: surfaceBg, borderColor: theme.border },
                ]}>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.bannerCaption, { color: theme.subText }]}>
                    {sleepTimer.mode === 'time' && sleepTimer.pausedRemainingMs !== null
                      ? '定时已暂停（继续听书后自动恢复倒计时）'
                      : '将在以下时间自动停止'}
                  </Text>
                  <Text style={[styles.bannerCountdown, { color: theme.accent }]}>
                    {activeHeadline}
                  </Text>
                </View>
                <View style={styles.bannerActions}>
                  {sleepTimer.mode === 'time' && (
                    <Pressable
                      onPress={() => {
                        if (Platform.OS !== 'web') {
                          void Haptics.selectionAsync().catch(() => undefined);
                        }
                        onExtend10Minutes();
                      }}
                      style={[
                        styles.bannerBtn,
                        { backgroundColor: 'rgba(0,122,255,0.14)' },
                      ]}>
                      <Text style={[styles.bannerBtnText, { color: theme.accent }]}>+10 分钟</Text>
                    </Pressable>
                  )}
                  <Pressable
                    onPress={() => {
                      if (Platform.OS !== 'web') {
                        void Haptics.selectionAsync().catch(() => undefined);
                      }
                      onClearTimer();
                    }}
                    style={[
                      styles.bannerBtn,
                      { backgroundColor: 'rgba(255,59,48,0.12)' },
                    ]}>
                    <Text style={[styles.bannerBtnText, { color: '#FF3B30' }]}>取消定时</Text>
                  </Pressable>
                </View>
              </View>
            )}

            {/* Section 1: By Time */}
            <View style={styles.section}>
              <Text style={[styles.sectionLabel, { color: theme.subText }]}>按时长关闭</Text>
              <View style={styles.grid3}>
                {SLEEP_TIMER_TIME_PRESETS.map((preset) => {
                  const active = activePresetId === preset.id;
                  return (
                    <Pressable
                      key={preset.id}
                      onPress={() => {
                        if (Platform.OS !== 'web') {
                          void Haptics.selectionAsync().catch(() => undefined);
                        }
                        onSelectTimePreset(preset.minutes, preset.id);
                      }}
                      style={[
                        styles.gridBtn,
                        {
                          borderColor: active ? theme.accent : theme.border,
                          backgroundColor: active ? theme.accent : surfaceBg,
                        },
                      ]}>
                      <Text
                        style={[
                          styles.gridBtnText,
                          { color: active ? '#FFFFFF' : theme.text },
                        ]}>
                        {preset.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            {/* Section 2: By Chapters */}
            <View style={styles.section}>
              <Text style={[styles.sectionLabel, { color: theme.subText }]}>
                按章节关闭（不截断剧情）
              </Text>
              <View style={styles.grid3}>
                {SLEEP_TIMER_CHAPTER_PRESETS.map((preset) => {
                  const active = activePresetId === preset.id;
                  return (
                    <Pressable
                      key={preset.id}
                      onPress={() => {
                        if (Platform.OS !== 'web') {
                          void Haptics.selectionAsync().catch(() => undefined);
                        }
                        onSelectChapterPreset(preset.chapters, preset.id);
                      }}
                      style={[
                        styles.gridBtn,
                        {
                          borderColor: active ? theme.accent : theme.border,
                          backgroundColor: active ? theme.accent : surfaceBg,
                        },
                      ]}>
                      <Text
                        style={[
                          styles.gridBtnText,
                          { color: active ? '#FFFFFF' : theme.text },
                        ]}>
                        {preset.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            {/* Section 3: Custom Duration Slider */}
            <View
              style={[
                styles.customCard,
                { backgroundColor: surfaceBg, borderColor: theme.border },
              ]}>
              <View style={styles.customHeader}>
                <Text style={[styles.customTitle, { color: theme.text }]}>自定义时长</Text>
                <Text style={[styles.customValue, { color: theme.accent }]}>
                  {displayCustom} 分钟{isDragging ? ' · 松手生效' : ''}
                </Text>
              </View>
              <View style={styles.sliderRow}>
                <Text style={[styles.sliderBound, { color: theme.subText }]}>
                  {SLEEP_TIMER_CUSTOM_MIN}分
                </Text>
                <View
                  style={styles.trackHitArea}
                  onLayout={(e) => {
                    const w = e.nativeEvent.layout.width;
                    if (w > 0 && Math.abs(w - trackWidth) >= 1) {
                      setTrackWidth(w);
                    }
                  }}
                  onStartShouldSetResponder={() => true}
                  onMoveShouldSetResponder={() => true}
                  onResponderTerminationRequest={() => false}
                  onResponderGrant={handleGrant}
                  onResponderMove={handleMove}
                  onResponderRelease={handleRelease}
                  onResponderTerminate={handleRelease}>
                  <View
                    pointerEvents="none"
                    style={[styles.trackBg, { backgroundColor: theme.border }]}>
                    <View
                      style={[
                        styles.trackFill,
                        {
                          backgroundColor: theme.accent,
                          width: `${Math.round(ratio * 1000) / 10}%`,
                        },
                      ]}
                    />
                  </View>
                  {trackWidth > 0 && (
                    <View
                      pointerEvents="none"
                      style={[
                        styles.thumb,
                        {
                          left: thumbLeft - THUMB_SIZE / 2,
                          borderColor: theme.accent,
                          transform: [{ scale: isDragging ? 1.16 : 1 }],
                        },
                      ]}
                    />
                  )}
                </View>
                <Text style={[styles.sliderBound, { color: theme.subText }]}>
                  {SLEEP_TIMER_CUSTOM_MAX}分
                </Text>
              </View>
            </View>

            {/* Section 4: Finish Current Sentence Switch */}
            <View
              style={[
                styles.toggleRow,
                { backgroundColor: surfaceBg, borderColor: theme.border },
              ]}>
              <View style={{ flex: 1, marginRight: 12 }}>
                <Text style={[styles.toggleTitle, { color: theme.text }]}>播完当前句再停止</Text>
                <Text style={[styles.toggleDesc, { color: theme.subText }]}>
                  倒计时归零后把正在朗读的一句话说完，避免生硬截断
                </Text>
              </View>
              <Switch
                value={finishSentence}
                onValueChange={onToggleFinishSentence}
                trackColor={{ false: theme.border, true: '#34C759' }}
              />
            </View>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: 'rgba(0, 0, 0, 0.42)',
  },
  sheet: {
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 16,
    paddingTop: 10,
    maxHeight: '82%',
    width: '100%',
    maxWidth: 560,
    alignSelf: 'center',
  },
  handle: {
    width: 38,
    height: 4,
    borderRadius: 2,
    alignSelf: 'center',
    marginBottom: 12,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 14,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  title: {
    fontSize: 16,
    fontWeight: '700',
  },
  subtitle: {
    fontSize: 11,
    marginTop: 3,
  },
  doneBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
  },
  doneBtnText: {
    fontSize: 12,
    fontWeight: '600',
  },
  scrollBody: {
    gap: 14,
    paddingBottom: 4,
  },
  activeBanner: {
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 13,
    paddingVertical: 11,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  bannerCaption: {
    fontSize: 11,
  },
  bannerCountdown: {
    fontSize: 19,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    marginTop: 2,
  },
  bannerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  bannerBtn: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 10,
  },
  bannerBtnText: {
    fontSize: 12,
    fontWeight: '600',
  },
  section: {
    gap: 8,
  },
  sectionLabel: {
    fontSize: 12,
    fontWeight: '600',
  },
  grid3: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  gridBtn: {
    width: '31.3%',
    height: 38,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  gridBtnText: {
    fontSize: 12,
    fontWeight: '600',
  },
  customCard: {
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 13,
    paddingVertical: 11,
    gap: 6,
  },
  customHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  customTitle: {
    fontSize: 12,
    fontWeight: '600',
  },
  customValue: {
    fontSize: 13,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  sliderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  sliderBound: {
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
  trackHitArea: {
    flex: 1,
    height: 36,
    justifyContent: 'center',
  },
  trackBg: {
    height: 5,
    borderRadius: 3,
    overflow: 'hidden',
  },
  trackFill: {
    height: '100%',
    borderRadius: 3,
  },
  thumb: {
    position: 'absolute',
    width: THUMB_SIZE,
    height: THUMB_SIZE,
    borderRadius: THUMB_SIZE / 2,
    backgroundColor: '#FFFFFF',
    borderWidth: 2.5,
    shadowColor: '#000',
    shadowOpacity: 0.2,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 2 },
    elevation: 3,
  },
  toggleRow: {
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 13,
    paddingVertical: 11,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  toggleTitle: {
    fontSize: 13,
    fontWeight: '600',
  },
  toggleDesc: {
    fontSize: 11,
    marginTop: 2,
    lineHeight: 15,
  },
});
