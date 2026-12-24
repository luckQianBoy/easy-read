export interface DailyStudyPoint {
  dateKey: string;
  label: string;
  readSeconds: number;
  ttsSeconds: number;
}

export interface BookStudyRankItem {
  bookId: string;
  bookTitle: string;
  bookType: 'novel' | 'comic' | 'audio';
  totalSeconds: number;
  readSeconds: number;
  ttsSeconds: number;
}

export interface ReadingStatsSummary {
  todayDateKey: string;
  todayReadSeconds: number;
  todayTtsSeconds: number;
  weekReadSeconds: number;
  weekTtsSeconds: number;
  totalReadSeconds: number;
  totalTtsSeconds: number;
  streakDays: number;
  days: DailyStudyPoint[];
  topBooks: BookStudyRankItem[];
}

export function toLocalDateKey(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function shiftDateKey(dateKey: string, deltaDays: number): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1, (d || 1) + deltaDays);
  return toLocalDateKey(dt);
}

const WEEKDAY_LABELS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

export function formatDayShortLabel(dateKey: string, todayKey: string): string {
  if (dateKey === todayKey) return '今日';
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1, d || 1);
  return WEEKDAY_LABELS[dt.getDay()] ?? `${m}/${d}`;
}

/**
 * Counts consecutive active reading/listening days ending at today (or yesterday if
 * the user hasn't opened a book yet today so their streak isn't prematurely zeroed).
 */
export function computeStreakDays(activeDateKeys: Iterable<string>, todayKey: string): number {
  const set = new Set<string>();
  for (const key of activeDateKeys) {
    if (key) set.add(key);
  }
  if (set.size === 0) return 0;

  let cursor = set.has(todayKey) ? todayKey : shiftDateKey(todayKey, -1);
  if (!set.has(cursor)) return 0;

  let streak = 0;
  while (set.has(cursor)) {
    streak += 1;
    cursor = shiftDateKey(cursor, -1);
  }
  return streak;
}

export function buildLastNDaysChart(
  dailyTotals: Map<string, { readSeconds: number; ttsSeconds: number }>,
  todayKey: string,
  days = 7
): DailyStudyPoint[] {
  const safeDays = Math.max(1, days);
  const out: DailyStudyPoint[] = [];
  for (let offset = -(safeDays - 1); offset <= 0; offset++) {
    const key = shiftDateKey(todayKey, offset);
    const hit = dailyTotals.get(key);
    out.push({
      dateKey: key,
      label: formatDayShortLabel(key, todayKey),
      readSeconds: hit?.readSeconds ?? 0,
      ttsSeconds: hit?.ttsSeconds ?? 0,
    });
  }
  return out;
}

export function formatStudyDuration(seconds: number): string {
  const safeSec = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safeSec / 60);
  if (mins <= 0) {
    return safeSec > 0 ? '< 1 分' : '0 分';
  }
  if (mins < 60) {
    return `${mins} 分`;
  }
  const h = Math.floor(mins / 60);
  const remM = mins % 60;
  return remM > 0 ? `${h} 小时 ${remM} 分` : `${h} 小时`;
}

export function formatStudyHoursCompact(seconds: number): string {
  const mins = Math.max(0, Math.floor(seconds / 60));
  if (mins < 60) return `${mins} 分`;
  return `${(mins / 60).toFixed(1)} 时`;
}

export function pickDianaStudyQuote(todayTotalSeconds: number, streakDays: number): string {
  const mins = Math.floor(Math.max(0, todayTotalSeconds) / 60);
  if (mins === 0) {
    return streakDays > 0
      ? `已经连续研习 ${streakDays} 天了呢，今天也翻开几页魔导书保持节奏吧 ✨`
      : '新的一天开始了，翻开一本心仪的小说或漫画，相信的心就是你的魔法 ✨';
  }
  if (mins < 20) {
    return `今天已静心研习 ${mins} 分钟，积微成著，每一页都在点亮新的魔法。`;
  }
  if (mins < 60) {
    return `今天已累计研习 ${mins} 分钟，专注度很出色，记得适时眺望远方放松眼睛哦。`;
  }
  const h = Math.floor(mins / 60);
  const remM = mins % 60;
  const span = remM > 0 ? `${h} 小时 ${remM} 分钟` : `${h} 小时`;
  return `今天已经研习了 ${span}${streakDays >= 3 ? `（连续 ${streakDays} 天打卡）` : ''}，真是闪耀的专注力！相信的心就是你的魔法 ✨`;
}
