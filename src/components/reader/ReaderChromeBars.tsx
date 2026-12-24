import { useEffect, useState } from 'react';
import { AppState, StyleSheet, Text, View } from 'react-native';

import type { ReaderThemeConfig } from '@/constants/reader-themes';
import {
  formatChapterProgressFooter,
  formatReaderClock,
} from '@/utils/readerChrome';
import { type EasyBatteryInfo, getEasyBatteryInfo } from '../../../modules/easy-now-playing';

export interface ReaderTopChapterHeaderProps {
  chapterTitle: string;
  horizontalPadding: number;
  theme: ReaderThemeConfig;
}

export function ReaderTopChapterHeader({
  chapterTitle,
  horizontalPadding,
  theme,
}: ReaderTopChapterHeaderProps) {
  return (
    <View
      pointerEvents="none"
      style={[styles.topHeader, { paddingHorizontal: horizontalPadding }]}>
      <Text
        numberOfLines={1}
        ellipsizeMode="tail"
        style={[styles.topTitle, { color: theme.subText }]}>
        {chapterTitle}
      </Text>
    </View>
  );
}

export interface ReaderBottomStatusFooterProps {
  chapterIndex: number;
  totalChapters: number;
  pageIndex: number;
  totalPages: number;
  isScrollMode: boolean;
  horizontalPadding: number;
  theme: ReaderThemeConfig;
}

function MiniBatteryIcon({
  level,
  isCharging,
  color,
  fillColor,
}: {
  level: number;
  isCharging: boolean;
  color: string;
  fillColor: string;
}) {
  const clamped = Math.max(0, Math.min(1, level));
  const innerFillPct = Math.max(8, Math.round(clamped * 100));
  const barColor = clamped <= 0.2 && !isCharging ? '#FF453A' : fillColor;

  return (
    <View style={styles.batteryWrap}>
      <View style={[styles.batteryBody, { borderColor: color }]}>
        <View
          style={[
            styles.batteryFill,
            {
              width: `${innerFillPct}%`,
              backgroundColor: barColor,
            },
          ]}
        />
      </View>
      <View style={[styles.batteryCap, { backgroundColor: color }]} />
    </View>
  );
}

export function ReaderBottomStatusFooter({
  chapterIndex,
  totalChapters,
  pageIndex,
  totalPages,
  isScrollMode,
  horizontalPadding,
  theme,
}: ReaderBottomStatusFooterProps) {
  const [clockText, setClockText] = useState(() => formatReaderClock());
  const [battery, setBattery] = useState<EasyBatteryInfo | null>(() => getEasyBatteryInfo());

  useEffect(() => {
    let minuteTimer: ReturnType<typeof setInterval> | null = null;
    const refresh = () => {
      setClockText(formatReaderClock());
      setBattery(getEasyBatteryInfo());
    };
    refresh();

    // Align refresh tightly to the top of the next minute so time matches system clock exactly
    const now = new Date();
    const msToNextMinute = (60 - now.getSeconds()) * 1000 - now.getMilliseconds() + 60;
    const alignTimer = setTimeout(() => {
      refresh();
      minuteTimer = setInterval(refresh, 60_000);
    }, Math.max(100, msToNextMinute));

    const appSub = AppState.addEventListener('change', (state) => {
      if (state === 'active') refresh();
    });

    return () => {
      clearTimeout(alignTimer);
      if (minuteTimer) clearInterval(minuteTimer);
      appSub.remove();
    };
  }, []);

  const progressText = formatChapterProgressFooter(
    chapterIndex,
    totalChapters,
    isScrollMode ? 0 : pageIndex,
    isScrollMode ? 1 : totalPages
  );

  return (
    <View
      pointerEvents="none"
      style={[styles.bottomFooter, { paddingHorizontal: horizontalPadding }]}>
      <Text numberOfLines={1} style={[styles.footerText, { color: theme.subText }]}>
        {progressText}
      </Text>
      <View style={styles.footerRight}>
        <Text style={[styles.footerText, { color: theme.subText }]}>{clockText}</Text>
        {battery && (
          <MiniBatteryIcon
            level={battery.level}
            isCharging={battery.isCharging}
            color={theme.subText}
            fillColor={theme.subText}
          />
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  topHeader: {
    height: 24,
    justifyContent: 'center',
    marginBottom: 2,
  },
  topTitle: {
    fontSize: 12,
    fontWeight: '400',
    letterSpacing: 0.2,
    opacity: 0.72,
  },
  bottomFooter: {
    height: 24,
    marginTop: 2,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  footerText: {
    fontSize: 11.5,
    fontWeight: '400',
    fontVariant: ['tabular-nums'],
    opacity: 0.7,
  },
  footerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  batteryWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    opacity: 0.72,
  },
  batteryBody: {
    width: 20,
    height: 10,
    borderRadius: 2.5,
    borderWidth: 1,
    padding: 1.5,
    justifyContent: 'center',
  },
  batteryFill: {
    height: '100%',
    borderRadius: 1,
  },
  batteryCap: {
    width: 1.8,
    height: 4.5,
    borderTopRightRadius: 1,
    borderBottomRightRadius: 1,
    marginLeft: 1,
  },
});
