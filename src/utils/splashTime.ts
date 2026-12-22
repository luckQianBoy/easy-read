export type SplashDayPeriod = 'day' | 'night';

export const SPLASH_DAY_START_HOUR = 6;
export const SPLASH_NIGHT_START_HOUR = 19;

/**
 * Returns `'day'` between 06:00 and 18:59 local time, and `'night'` between 19:00 and 05:59.
 */
export function getSplashPeriod(date: Date = new Date()): SplashDayPeriod {
  const hour = date.getHours();
  return hour >= SPLASH_DAY_START_HOUR && hour < SPLASH_NIGHT_START_HOUR ? 'day' : 'night';
}
