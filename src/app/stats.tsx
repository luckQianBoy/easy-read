import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useColorScheme,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { getReadingStatsSummary } from '@/db/database';
import {
  formatStudyDuration,
  formatStudyHoursCompact,
  pickDianaStudyQuote,
  type ReadingStatsSummary,
} from '@/utils/readingStats';

const DIANA_ICON = require('../../assets/images/icon.png');

export default function ReadingStatsScreen() {
  const isDark = useColorScheme() === 'dark';
  const [summary, setSummary] = useState<ReadingStatsSummary | null>(null);
  const [selectedDayIndex, setSelectedDayIndex] = useState(6);

  const loadStats = useCallback(async () => {
    const data = await getReadingStatsSummary(7);
    setSummary(data);
    setSelectedDayIndex(Math.max(0, data.days.length - 1));
  }, []);

  useFocusEffect(
    useCallback(() => {
      void loadStats();
    }, [loadStats])
  );

  const bg = isDark ? '#000000' : '#F5F5F7';
  const cardBg = isDark ? '#1C1C1E' : '#FFFFFF';
  const surfaceBg = isDark ? '#2C2C2E' : '#F2F2F7';
  const textColor = isDark ? '#FFFFFF' : '#1C1C1E';
  const subTextColor = isDark ? '#8E8E93' : '#6E6E73';
  const borderColor = isDark ? '#2C2C2E' : '#E5E5EA';

  const todayTotalSec = summary ? summary.todayReadSeconds + summary.todayTtsSeconds : 0;
  const weekTotalSec = summary ? summary.weekReadSeconds + summary.weekTtsSeconds : 0;
  const allTotalSec = summary ? summary.totalReadSeconds + summary.totalTtsSeconds : 0;
  const quote = summary ? pickDianaStudyQuote(todayTotalSec, summary.streakDays) : '';

  const maxDaySec = summary
    ? Math.max(
        60,
        ...summary.days.map((d) => d.readSeconds + d.ttsSeconds)
      )
    : 60;
  const selectedDay = summary?.days[selectedDayIndex] ?? summary?.days[summary.days.length - 1];

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: bg }]} edges={['top']}>
      {/* Top Navigation Bar */}
      <View style={styles.header}>
        <Pressable onPress={() => router.back()} style={styles.backBtn} hitSlop={8}>
          <Ionicons name="chevron-back" size={22} color="#007AFF" />
          <Text style={styles.backText}>返回</Text>
        </Pressable>
        <Text style={[styles.headerTitle, { color: textColor }]}>魔法研习记录</Text>
        <View style={styles.streakBadge}>
          <Text style={styles.streakText}>
            🔥 {summary ? `${summary.streakDays} 天` : '--'}
          </Text>
        </View>
      </View>

      {!summary ? (
        <View style={styles.loadingWrap}>
          <ActivityIndicator color="#007AFF" />
        </View>
      ) : (
        <ScrollView
          contentContainerStyle={styles.scrollContent}
          showsVerticalScrollIndicator={false}>
          {/* Diana Mascot Quote Card */}
          <View style={styles.dianaCard}>
            <Image source={DIANA_ICON} style={styles.dianaAvatar} contentFit="cover" />
            <View style={{ flex: 1 }}>
              <Text style={styles.dianaTitle}>戴安娜的研习评语</Text>
              <Text style={styles.dianaQuote}>{quote}</Text>
            </View>
          </View>

          {/* 3 KPI Summary Cards */}
          <View style={styles.kpiRow}>
            <View style={[styles.kpiCard, { backgroundColor: cardBg, borderColor }]}>
              <Text style={[styles.kpiLabel, { color: subTextColor }]}>今日看书</Text>
              <Text style={[styles.kpiValue, { color: '#007AFF' }]}>
                {formatStudyDuration(summary.todayReadSeconds)}
              </Text>
            </View>
            <View style={[styles.kpiCard, { backgroundColor: cardBg, borderColor }]}>
              <Text style={[styles.kpiLabel, { color: subTextColor }]}>今日听书</Text>
              <Text style={[styles.kpiValue, { color: '#7C3AED' }]}>
                {formatStudyDuration(summary.todayTtsSeconds)}
              </Text>
            </View>
            <View style={[styles.kpiCard, { backgroundColor: cardBg, borderColor }]}>
              <Text style={[styles.kpiLabel, { color: subTextColor }]}>本周累计</Text>
              <Text style={[styles.kpiValue, { color: textColor }]}>
                {formatStudyHoursCompact(weekTotalSec)}
              </Text>
            </View>
          </View>

          {/* 7-Day Stacked Bar Chart */}
          <View style={[styles.sectionCard, { backgroundColor: cardBg, borderColor }]}>
            <View style={styles.sectionHeader}>
              <Text style={[styles.sectionTitle, { color: textColor }]}>近 7 天研习分布</Text>
              <View style={styles.legendRow}>
                <View style={styles.legendItem}>
                  <View style={[styles.legendDot, { backgroundColor: '#007AFF' }]} />
                  <Text style={[styles.legendText, { color: subTextColor }]}>看书</Text>
                </View>
                <View style={styles.legendItem}>
                  <View style={[styles.legendDot, { backgroundColor: '#7C3AED' }]} />
                  <Text style={[styles.legendText, { color: subTextColor }]}>听书</Text>
                </View>
              </View>
            </View>

            <View style={styles.chartArea}>
              {summary.days.map((day, idx) => {
                const total = day.readSeconds + day.ttsSeconds;
                const active = idx === selectedDayIndex;
                const readH =
                  day.readSeconds > 0
                    ? Math.max(6, Math.round((day.readSeconds / maxDaySec) * 108))
                    : 0;
                const ttsH =
                  day.ttsSeconds > 0
                    ? Math.max(6, Math.round((day.ttsSeconds / maxDaySec) * 108))
                    : 0;
                return (
                  <Pressable
                    key={day.dateKey}
                    onPress={() => setSelectedDayIndex(idx)}
                    style={styles.barCol}>
                    <View style={styles.barSlot}>
                      {total === 0 ? (
                        <View
                          style={[
                            styles.emptyBar,
                            { backgroundColor: surfaceBg },
                          ]}
                        />
                      ) : (
                        <View
                          style={[
                            styles.barStack,
                            {
                              opacity: active ? 1 : 0.72,
                              transform: [{ scaleX: active ? 1.08 : 1 }],
                            },
                          ]}>
                          {ttsH > 0 && (
                            <View style={{ height: ttsH, backgroundColor: '#7C3AED' }} />
                          )}
                          {readH > 0 && (
                            <View style={{ height: readH, backgroundColor: '#007AFF' }} />
                          )}
                        </View>
                      )}
                    </View>
                    <Text
                      style={[
                        styles.barLabel,
                        {
                          color: active ? '#007AFF' : subTextColor,
                          fontWeight: active ? '700' : '500',
                        },
                      ]}>
                      {day.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            {selectedDay && (
              <View style={[styles.dayDetailRow, { backgroundColor: surfaceBg }]}>
                <Text style={[styles.dayDetailDate, { color: textColor }]}>
                  {selectedDay.label}（{selectedDay.dateKey.slice(5)}）
                </Text>
                <Text style={[styles.dayDetailMetrics, { color: subTextColor }]}>
                  看书{' '}
                  <Text style={{ color: '#007AFF', fontWeight: '700' }}>
                    {formatStudyDuration(selectedDay.readSeconds)}
                  </Text>
                  {'  ·  '}听书{' '}
                  <Text style={{ color: '#7C3AED', fontWeight: '700' }}>
                    {formatStudyDuration(selectedDay.ttsSeconds)}
                  </Text>
                </Text>
              </View>
            )}
          </View>

          {/* Top Books This Week */}
          <View style={[styles.sectionCard, { backgroundColor: cardBg, borderColor }]}>
            <View style={styles.sectionHeader}>
              <Text style={[styles.sectionTitle, { color: textColor }]}>本周最沉迷作品</Text>
              <Text style={{ fontSize: 11, color: subTextColor }}>
                累计总时长 {formatStudyHoursCompact(allTotalSec)}
              </Text>
            </View>

            {summary.topBooks.length === 0 ? (
              <Text style={[styles.emptyHint, { color: subTextColor }]}>
                本周还没有研习记录，打开任意小说或漫画读几页/听几分钟就会自动累计哦～
              </Text>
            ) : (
              <View style={{ gap: 10 }}>
                {summary.topBooks.map((item, idx) => (
                  <Pressable
                    key={item.bookId}
                    onPress={() =>
                      router.push({ pathname: '/reader/[id]', params: { id: item.bookId } })
                    }
                    style={[styles.rankRow, { backgroundColor: surfaceBg }]}>
                    <View
                      style={[
                        styles.rankBadge,
                        {
                          backgroundColor:
                            idx === 0
                              ? '#FF9500'
                              : idx === 1
                                ? '#007AFF'
                                : idx === 2
                                  ? '#7C3AED'
                                  : isDark
                                    ? '#3A3A3C'
                                    : '#D1D1D6',
                        },
                      ]}>
                      <Text style={styles.rankBadgeText}>{idx + 1}</Text>
                    </View>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text
                        style={[styles.rankTitle, { color: textColor }]}
                        numberOfLines={1}>
                        {item.bookTitle}
                      </Text>
                      <Text style={[styles.rankSub, { color: subTextColor }]}>
                        {item.bookType === 'comic' ? '漫画' : '小说'}
                        {item.readSeconds > 0
                          ? ` · 看书 ${formatStudyDuration(item.readSeconds)}`
                          : ''}
                        {item.ttsSeconds > 0
                          ? ` · 听书 ${formatStudyDuration(item.ttsSeconds)}`
                          : ''}
                      </Text>
                    </View>
                    <Text style={[styles.rankTotal, { color: textColor }]}>
                      {formatStudyDuration(item.totalSeconds)}
                    </Text>
                  </Pressable>
                ))}
              </View>
            )}
          </View>
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  backBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    minWidth: 68,
  },
  backText: {
    color: '#007AFF',
    fontSize: 15,
    fontWeight: '500',
  },
  headerTitle: {
    fontSize: 17,
    fontWeight: '700',
  },
  streakBadge: {
    minWidth: 68,
    alignItems: 'flex-end',
  },
  streakText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#D97706',
    backgroundColor: 'rgba(245, 158, 11, 0.16)',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 12,
    overflow: 'hidden',
  },
  loadingWrap: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scrollContent: {
    paddingHorizontal: 16,
    paddingBottom: 36,
    gap: 14,
  },
  dianaCard: {
    borderRadius: 20,
    padding: 15,
    backgroundColor: '#2B356C',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 13,
    shadowColor: '#1E2758',
    shadowOpacity: 0.2,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
    elevation: 4,
  },
  dianaAvatar: {
    width: 54,
    height: 54,
    borderRadius: 16,
    borderWidth: 1.5,
    borderColor: 'rgba(255,255,255,0.35)',
  },
  dianaTitle: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
  },
  dianaQuote: {
    color: 'rgba(255,255,255,0.88)',
    fontSize: 12,
    lineHeight: 18,
    marginTop: 4,
  },
  kpiRow: {
    flexDirection: 'row',
    gap: 10,
  },
  kpiCard: {
    flex: 1,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 12,
    gap: 4,
  },
  kpiLabel: {
    fontSize: 11,
    fontWeight: '500',
  },
  kpiValue: {
    fontSize: 16,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  sectionCard: {
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 14,
    gap: 12,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  sectionTitle: {
    fontSize: 14,
    fontWeight: '700',
  },
  legendRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  legendItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  legendDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  legendText: {
    fontSize: 11,
  },
  chartArea: {
    height: 140,
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    paddingTop: 8,
  },
  barCol: {
    flex: 1,
    alignItems: 'center',
    gap: 8,
  },
  barSlot: {
    height: 112,
    justifyContent: 'flex-end',
    alignItems: 'center',
  },
  emptyBar: {
    width: 22,
    height: 6,
    borderRadius: 3,
  },
  barStack: {
    width: 24,
    borderRadius: 7,
    overflow: 'hidden',
  },
  barLabel: {
    fontSize: 11,
  },
  dayDetailRow: {
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 9,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  dayDetailDate: {
    fontSize: 12,
    fontWeight: '600',
  },
  dayDetailMetrics: {
    fontSize: 12,
    fontVariant: ['tabular-nums'],
  },
  emptyHint: {
    fontSize: 12,
    lineHeight: 18,
    paddingVertical: 6,
  },
  rankRow: {
    borderRadius: 12,
    paddingHorizontal: 11,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  rankBadge: {
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rankBadgeText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '700',
  },
  rankTitle: {
    fontSize: 13,
    fontWeight: '600',
  },
  rankSub: {
    fontSize: 11,
    marginTop: 2,
  },
  rankTotal: {
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
});
