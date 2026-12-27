import { requireOptionalNativeModule } from 'expo';
import * as ScreenOrientation from 'expo-screen-orientation';
import { Dimensions, Platform } from 'react-native';

import type { ComicOrientation } from '@/types/models';
import { isTabletViewport } from '@/utils/tabletLayout';

export function isTabletDevice(): boolean {
  const screen = Dimensions.get('screen');
  return isTabletViewport(screen.width, screen.height);
}

export async function applyScreenOrientation(
  orientation: ComicOrientation | 'auto',
  options?: { snapPortraitBeforeUnlock?: boolean }
): Promise<void> {
  if (Platform.OS === 'web') return;
  if (!requireOptionalNativeModule('ExpoScreenOrientation')) return;
  try {
    if (orientation === 'auto') {
      if (options?.snapPortraitBeforeUnlock) {
        await ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP);
      }
      await ScreenOrientation.unlockAsync();
      return;
    }
    const lock =
      orientation === 'landscape'
        ? ScreenOrientation.OrientationLock.LANDSCAPE
        : ScreenOrientation.OrientationLock.PORTRAIT_UP;
    await ScreenOrientation.lockAsync(lock);
  } catch {
    // Ignore on unsupported devices or Expo Go hosts that restrict orientation locking
  }
}

/**
 * Applies the default app orientation: tablets rotate freely between portrait & landscape,
 * while phones remain comfortably locked to portrait.
 */
export async function applyDefaultAppOrientation(): Promise<void> {
  await applyScreenOrientation(isTabletDevice() ? 'auto' : 'portrait');
}

