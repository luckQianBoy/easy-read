import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';

import type { ComicOrientation } from '@/types/models';

export async function applyScreenOrientation(orientation: ComicOrientation): Promise<void> {
  if (Platform.OS === 'web') return;
  if (!requireOptionalNativeModule('ExpoScreenOrientation')) return;
  try {
    const ScreenOrientation = await import('expo-screen-orientation');
    const lock =
      orientation === 'landscape'
        ? ScreenOrientation.OrientationLock.LANDSCAPE
        : ScreenOrientation.OrientationLock.PORTRAIT_UP;
    await ScreenOrientation.lockAsync(lock);
  } catch {
    // Ignore on unsupported devices or Expo Go hosts that restrict orientation locking
  }
}
