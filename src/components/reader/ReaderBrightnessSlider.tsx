import { Ionicons } from '@expo/vector-icons';
import { useRef, useState } from 'react';
import {
  type GestureResponderEvent,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import type { ReaderThemeConfig } from '@/constants/reader-themes';

const THUMB_SIZE = 18;
const MIN_BRIGHTNESS = 0.15;
const MAX_BRIGHTNESS = 1.0;

export interface ReaderBrightnessSliderProps {
  brightness: number;
  followSystem: boolean;
  theme: ReaderThemeConfig;
  onChangeBrightness: (nextBrightness: number) => void;
  onToggleFollowSystem: (follow: boolean) => void;
}

export function ReaderBrightnessSlider({
  brightness,
  followSystem,
  theme,
  onChangeBrightness,
  onToggleFollowSystem,
}: ReaderBrightnessSliderProps) {
  const [trackWidth, setTrackWidth] = useState(0);
  const [dragValue, setDragValue] = useState<number | null>(null);
  const latestRef = useRef(brightness);

  const clamped = Math.max(MIN_BRIGHTNESS, Math.min(MAX_BRIGHTNESS, brightness));
  const display = dragValue ?? clamped;
  const ratio = (display - MIN_BRIGHTNESS) / (MAX_BRIGHTNESS - MIN_BRIGHTNESS);
  const thumbLeft = trackWidth > 0 ? Math.max(0, Math.min(trackWidth, ratio * trackWidth)) : 0;

  const xToBrightness = (x: number): number => {
    if (trackWidth <= 0) return clamped;
    const cx = Math.max(0, Math.min(trackWidth, x));
    const raw = MIN_BRIGHTNESS + (cx / trackWidth) * (MAX_BRIGHTNESS - MIN_BRIGHTNESS);
    return Math.max(MIN_BRIGHTNESS, Math.min(MAX_BRIGHTNESS, Number(raw.toFixed(2))));
  };

  const handleGrant = (e: GestureResponderEvent) => {
    const next = xToBrightness(e.nativeEvent.locationX);
    latestRef.current = next;
    setDragValue(next);
    onChangeBrightness(next);
  };

  const handleMove = (e: GestureResponderEvent) => {
    const next = xToBrightness(e.nativeEvent.locationX);
    if (Math.abs(next - latestRef.current) >= 0.02) {
      latestRef.current = next;
      setDragValue(next);
      onChangeBrightness(next);
    }
  };

  const handleRelease = () => {
    setDragValue(null);
  };

  const surfaceBg = theme.isDark ? 'rgba(255,255,255,0.05)' : theme.background;
  const pct = Math.round(display * 100);

  return (
    <View style={[styles.card, { backgroundColor: surfaceBg, borderColor: theme.border }]}>
      <View style={styles.headerRow}>
        <Text style={[styles.label, { color: theme.subText }]}>
          屏幕亮度 · {followSystem ? '跟随系统' : `${pct}%`}
        </Text>
        <Pressable
          onPress={() => onToggleFollowSystem(!followSystem)}
          hitSlop={6}
          style={[
            styles.followBtn,
            {
              borderColor: followSystem ? theme.accent : theme.border,
              backgroundColor: followSystem ? theme.accent : 'transparent',
            },
          ]}>
          <Text
            style={{
              fontSize: 11,
              fontWeight: '600',
              color: followSystem ? '#FFFFFF' : theme.subText,
            }}>
            {followSystem ? '✓ 跟随系统' : '跟随系统'}
          </Text>
        </Pressable>
      </View>

      <View style={styles.sliderRow}>
        <Ionicons name="sunny-outline" size={14} color={theme.subText} />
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
                  backgroundColor: followSystem ? theme.subText : theme.accent,
                  width: `${Math.round(ratio * 1000) / 10}%`,
                  opacity: followSystem ? 0.45 : 1,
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
                  borderColor: followSystem ? theme.subText : theme.accent,
                },
              ]}
            />
          )}
        </View>
        <Ionicons name="sunny" size={17} color={theme.text} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 4,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  label: {
    fontSize: 12,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
  followBtn: {
    height: 22,
    paddingHorizontal: 9,
    borderRadius: 11,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sliderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  trackHitArea: {
    flex: 1,
    height: 32,
    justifyContent: 'center',
  },
  trackBg: {
    height: 4,
    borderRadius: 2,
    overflow: 'hidden',
  },
  trackFill: {
    height: '100%',
    borderRadius: 2,
  },
  thumb: {
    position: 'absolute',
    width: THUMB_SIZE,
    height: THUMB_SIZE,
    borderRadius: THUMB_SIZE / 2,
    backgroundColor: '#FFFFFF',
    borderWidth: 2,
    shadowColor: '#000',
    shadowOpacity: 0.18,
    shadowRadius: 3,
    shadowOffset: { width: 0, height: 1 },
    elevation: 2,
  },
});
