export type SleepTimerTimePresetId = '15m' | '30m' | '45m' | '60m' | '90m' | 'custom';
export type SleepTimerChapterPresetId = 'ch1' | 'ch2' | 'ch3';
export type SleepTimerPresetId = 'off' | SleepTimerTimePresetId | SleepTimerChapterPresetId;

export type SleepTimerState =
  | {
      mode: 'off';
    }
  | {
      mode: 'time';
      presetId: SleepTimerTimePresetId;
      endAtMs: number;
      pausedRemainingMs: number | null;
      waitingSentenceEnd: boolean;
    }
  | {
      mode: 'chapters';
      presetId: SleepTimerChapterPresetId;
      remainingChapters: number;
    };

export const SLEEP_TIMER_OFF: SleepTimerState = { mode: 'off' };

export const SLEEP_TIMER_CUSTOM_MIN = 5;
export const SLEEP_TIMER_CUSTOM_MAX = 120;
export const SLEEP_TIMER_CUSTOM_STEP = 5;

export const SLEEP_TIMER_TIME_PRESETS: {
  id: 'off' | Exclude<SleepTimerTimePresetId, 'custom'>;
  label: string;
  minutes: number;
}[] = [
  { id: 'off', label: '不开启', minutes: 0 },
  { id: '15m', label: '15 分钟', minutes: 15 },
  { id: '30m', label: '30 分钟', minutes: 30 },
  { id: '45m', label: '45 分钟', minutes: 45 },
  { id: '60m', label: '60 分钟', minutes: 60 },
  { id: '90m', label: '90 分钟', minutes: 90 },
];

export const SLEEP_TIMER_CHAPTER_PRESETS: {
  id: SleepTimerChapterPresetId;
  label: string;
  chapters: number;
}[] = [
  { id: 'ch1', label: '播完本章', chapters: 1 },
  { id: 'ch2', label: '播完 2 章', chapters: 2 },
  { id: 'ch3', label: '播完 3 章', chapters: 3 },
];

export function clampSleepTimerMinutes(minutes: number): number {
  const safe = Number.isFinite(minutes) ? minutes : 25;
  const clamped = Math.max(SLEEP_TIMER_CUSTOM_MIN, Math.min(SLEEP_TIMER_CUSTOM_MAX, safe));
  const snapped = Math.round(clamped / SLEEP_TIMER_CUSTOM_STEP) * SLEEP_TIMER_CUSTOM_STEP;
  return Math.max(SLEEP_TIMER_CUSTOM_MIN, Math.min(SLEEP_TIMER_CUSTOM_MAX, snapped));
}

export function createTimeSleepTimer(
  minutes: number,
  presetId: SleepTimerTimePresetId,
  nowMs = Date.now(),
  isPlaying = true
): SleepTimerState {
  const safeMinutes = Math.max(1, Math.round(minutes));
  const durationMs = safeMinutes * 60_000;
  return {
    mode: 'time',
    presetId,
    endAtMs: nowMs + durationMs,
    pausedRemainingMs: isPlaying ? null : durationMs,
    waitingSentenceEnd: false,
  };
}

export function createChapterSleepTimer(
  chapters: number,
  presetId: SleepTimerChapterPresetId
): SleepTimerState {
  return {
    mode: 'chapters',
    presetId,
    remainingChapters: Math.max(1, Math.round(chapters)),
  };
}

export function getSleepTimerRemainingMs(state: SleepTimerState, nowMs = Date.now()): number {
  if (state.mode !== 'time') return 0;
  if (state.waitingSentenceEnd) return 0;
  if (state.pausedRemainingMs !== null) {
    return Math.max(0, state.pausedRemainingMs);
  }
  return Math.max(0, state.endAtMs - nowMs);
}

export function pauseSleepTimer(state: SleepTimerState, nowMs = Date.now()): SleepTimerState {
  if (state.mode !== 'time') return state;
  if (state.pausedRemainingMs !== null) return state;
  const remaining = Math.max(0, state.endAtMs - nowMs);
  return {
    ...state,
    pausedRemainingMs: remaining,
    waitingSentenceEnd: false,
  };
}

export function resumeSleepTimer(state: SleepTimerState, nowMs = Date.now()): SleepTimerState {
  if (state.mode !== 'time') return state;
  if (state.pausedRemainingMs === null) return state;
  return {
    ...state,
    endAtMs: nowMs + state.pausedRemainingMs,
    pausedRemainingMs: null,
    waitingSentenceEnd: false,
  };
}

export function extendTimeSleepTimer(
  state: SleepTimerState,
  addMinutes = 10,
  nowMs = Date.now()
): SleepTimerState {
  if (state.mode !== 'time') return state;
  const deltaMs = Math.max(1, Math.round(addMinutes)) * 60_000;
  if (state.pausedRemainingMs !== null) {
    return {
      ...state,
      presetId: 'custom',
      pausedRemainingMs: state.pausedRemainingMs + deltaMs,
      waitingSentenceEnd: false,
    };
  }
  const baseMs = Math.max(nowMs, state.endAtMs);
  return {
    ...state,
    presetId: 'custom',
    endAtMs: baseMs + deltaMs,
    waitingSentenceEnd: false,
  };
}

export function markSleepTimerWaitingSentenceEnd(state: SleepTimerState): SleepTimerState {
  if (state.mode !== 'time' || state.waitingSentenceEnd) return state;
  return {
    ...state,
    waitingSentenceEnd: true,
  };
}

export function consumeChapterForSleepTimer(state: SleepTimerState): {
  nextState: SleepTimerState;
  shouldStopNow: boolean;
} {
  if (state.mode !== 'chapters') {
    return { nextState: state, shouldStopNow: false };
  }
  const nextRemaining = state.remainingChapters - 1;
  if (nextRemaining <= 0) {
    return { nextState: SLEEP_TIMER_OFF, shouldStopNow: true };
  }
  return {
    nextState: {
      ...state,
      remainingChapters: nextRemaining,
    },
    shouldStopNow: false,
  };
}

export function formatSleepTimerDuration(remainingMs: number): string {
  const totalSec = Math.max(0, Math.ceil(remainingMs / 1000));
  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`;
}

export function formatSleepTimerShortLabel(state: SleepTimerState, nowMs = Date.now()): string {
  if (state.mode === 'off') return '';
  if (state.mode === 'chapters') {
    return state.remainingChapters === 1 ? '播完本章' : `剩 ${state.remainingChapters} 章`;
  }
  if (state.waitingSentenceEnd) return '本句完停';
  return formatSleepTimerDuration(getSleepTimerRemainingMs(state, nowMs));
}
