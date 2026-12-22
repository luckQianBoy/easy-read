import * as Haptics from 'expo-haptics';
import { useRef, useState } from 'react';
import {
  type GestureResponderEvent,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import type { ReaderThemeConfig } from '@/constants/reader-themes';

export const TTS_RATE_MIN = 0.6;
export const TTS_RATE_MAX = 2.5;
export const TTS_RATE_STEP = 0.05;
export const TTS_RATE_PRESETS = [0.8, 1.0, 1.2, 1.5, 2.0] as const;

const THUMB_SIZE = 22;

export function snapTtsRate(value: number): number {
  const clamped = Math.max(TTS_RATE_MIN, Math.min(TTS_RATE_MAX, value));
  const snapped = Math.round(clamped / TTS_RATE_STEP) * TTS_RATE_STEP;
  return Math.max(TTS_RATE_MIN, Math.min(TTS_RATE_MAX, Number(snapped.toFixed(2))));
}

export function describeTtsRate(rate: number): string {
  if (rate <= 0.75) return '舒缓慢速';
  if (rate < 0.95) return '略慢从容';
  if (rate <= 1.05) return '标准原速';
  if (rate <= 1.3) return '舒适稍快';
  if (rate <= 1.65) return '高效追更';
  if (rate <= 2.05) return '倍速速听';
  return '极速扫章';
}

export interface TtsSpeedSliderProps {
  rate: number;
  theme: ReaderThemeConfig;
  onCommitRate: (nextRate: number) => void;
}

export function TtsSpeedSlider({ rate, theme, onCommitRate }: TtsSpeedSliderProps) {
  const [trackWidth, setTrackWidth] = useState(0);
  const [dragRate, setDragRate] = useState<number | null>(null);
  const latestDragRateRef = useRef(snapTtsRate(rate));
  const lastHapticNotchRef = useRef(-1);

  const safeRate = snapTtsRate(rate);
  const isDragging = dragRate !== null;
  const displayRate = dragRate ?? safeRate;
  const ratio = Math.max(
    0,
    Math.min(1, (displayRate - TTS_RATE_MIN) / (TTS_RATE_MAX - TTS_RATE_MIN))
  );

  const xToRate = (x: number): number => {
    if (trackWidth <= 0) return safeRate;
    const clampedX = Math.max(0, Math.min(trackWidth, x));
    const raw = TTS_RATE_MIN + (clampedX / trackWidth) * (TTS_RATE_MAX - TTS_RATE_MIN);
    return snapTtsRate(raw);
  };

  const triggerNotchHaptic = (nextRate: number) => {
    if (Platform.OS === 'web') return;
    const notch = Math.round(nextRate * 10);
    if (notch !== lastHapticNotchRef.current) {
      lastHapticNotchRef.current = notch;
      void Haptics.selectionAsync().catch(() => undefined);
    }
  };

  const commitImmediate = (nextRate: number) => {
    const snapped = snapTtsRate(nextRate);
    if (Platform.OS !== 'web') {
      void Haptics.selectionAsync().catch(() => undefined);
    }
    if (Math.abs(snapped - safeRate) >= 0.001) {
      onCommitRate(snapped);
    }
  };

  const handleGrant = (e: GestureResponderEvent) => {
    const next = xToRate(e.nativeEvent.locationX);
    latestDragRateRef.current = next;
    lastHapticNotchRef.current = Math.round(next * 10);
    setDragRate(next);
  };

  const handleMove = (e: GestureResponderEvent) => {
    const next = xToRate(e.nativeEvent.locationX);
    latestDragRateRef.current = next;
    setDragRate(next);
    triggerNotchHaptic(next);
  };

  const handleRelease = () => {
    const finalRate = latestDragRateRef.current;
    setDragRate(null);
    if (Math.abs(finalRate - safeRate) >= 0.001) {
      onCommitRate(finalRate);
    }
  };

  const cardBg = theme.isDark ? 'rgba(255,255,255,0.05)' : theme.background;
  const thumbLeft = trackWidth > 0 ? Math.max(0, Math.min(trackWidth, ratio * trackWidth)) : 0;

  return (
    <View
      style={[
        styles.card,
        {
          backgroundColor: cardBg,
          borderColor: theme.border,
        },
      ]}>
      {/* Header: Speed readout + rhythm tag + reset button */}
      <View style={styles.headerRow}>
        <View style={styles.readoutGroup}>
          <Text style={[styles.label, { color: theme.subText }]}>朗读语速</Text>
          <Text style={[styles.rateValue, { color: theme.accent }]}>
            {displayRate.toFixed(2)}x
          </Text>
          <Text style={[styles.rateTag, { color: isDragging ? theme.accent : theme.subText }]}>
            {isDragging ? '松手生效…' : describeTtsRate(displayRate)}
          </Text>
        </View>
        {Math.abs(displayRate - 1.0) >= 0.01 && (
          <Pressable
            onPress={() => commitImmediate(1.0)}
            hitSlop={8}
            style={styles.resetBtn}>
            <Text style={[styles.resetText, { color: theme.accent }]}>恢复 1.0x</Text>
          </Pressable>
        )}
      </View>

      {/* Slider Row: [-] [====O----] [+] */}
      <View style={styles.sliderRow}>
        <Pressable
          onPress={() => commitImmediate(safeRate - 0.1)}
          disabled={safeRate <= TTS_RATE_MIN}
          hitSlop={6}
          accessibilityLabel="减慢语速"
          style={[
            styles.stepBtn,
            {
              borderColor: theme.border,
              opacity: safeRate <= TTS_RATE_MIN ? 0.35 : 1,
            },
          ]}>
          <Text style={[styles.stepBtnText, { color: theme.text }]}>−</Text>
        </Pressable>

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
          <View pointerEvents="none" style={[styles.trackBg, { backgroundColor: theme.border }]}>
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

        <Pressable
          onPress={() => commitImmediate(safeRate + 0.1)}
          disabled={safeRate >= TTS_RATE_MAX}
          hitSlop={6}
          accessibilityLabel="加快语速"
          style={[
            styles.stepBtn,
            {
              borderColor: theme.border,
              opacity: safeRate >= TTS_RATE_MAX ? 0.35 : 1,
            },
          ]}>
          <Text style={[styles.stepBtnText, { color: theme.text }]}>+</Text>
        </Pressable>
      </View>

      {/* 5 Quick Preset Pills */}
      <View style={styles.presetRow}>
        {TTS_RATE_PRESETS.map((preset) => {
          const active = Math.abs(displayRate - preset) < 0.01;
          return (
            <Pressable
              key={preset}
              onPress={() => commitImmediate(preset)}
              style={[
                styles.presetPill,
                {
                  borderColor: active ? theme.accent : theme.border,
                  backgroundColor: active ? theme.accent : 'transparent',
                },
              ]}>
              <Text
                style={[
                  styles.presetText,
                  { color: active ? '#FFFFFF' : theme.text },
                ]}>
                {preset.toFixed(1)}x
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 9,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  readoutGroup: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 7,
  },
  label: {
    fontSize: 12,
    fontWeight: '500',
  },
  rateValue: {
    fontSize: 16,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  rateTag: {
    fontSize: 11,
    fontWeight: '500',
  },
  resetBtn: {
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  resetText: {
    fontSize: 11,
    fontWeight: '600',
  },
  sliderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  stepBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepBtnText: {
    fontSize: 16,
    fontWeight: '600',
    lineHeight: 18,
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
  presetRow: {
    flexDirection: 'row',
    gap: 6,
  },
  presetPill: {
    flex: 1,
    height: 26,
    borderRadius: 8,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  presetText: {
    fontSize: 11,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
});
