import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';

export interface EasyNowPlayingPayload {
  title: string;
  artist: string;
  albumTitle: string;
  artworkUrl?: string;
  durationSeconds: number;
  elapsedSeconds: number;
  isPlaying: boolean;
  hasPrevious: boolean;
  hasNext: boolean;
}

export type EasyRemoteCommandEvent =
  | { type: 'play' }
  | { type: 'pause' }
  | { type: 'togglePlayPause' }
  | { type: 'nextTrack' }
  | { type: 'previousTrack' }
  | { type: 'seek'; positionSeconds: number }
  | { type: 'interruptionBegan' }
  | { type: 'interruptionEnded'; shouldResume: boolean }
  | { type: 'mediaServicesReset' }
  | { type: 'volumeUp' }
  | { type: 'volumeDown' };

export interface EasyBatteryInfo {
  level: number; // 0.0..1.0, or negative when unavailable (e.g. Simulator)
  isCharging: boolean;
}

interface NativeEasyNowPlayingModule {
  updateNowPlaying(payload: EasyNowPlayingPayload): void;
  setKeepAlive(active: boolean): void;
  clearNowPlaying(): void;
  getBatteryInfo?: () => EasyBatteryInfo;
  supportsViewControllerStatusBar?: () => boolean;
  setVolumeKeyTurnEnabled?: (enabled: boolean) => void;
  addListener(
    eventName: 'onRemoteCommand',
    listener: (event: EasyRemoteCommandEvent) => void
  ): { remove: () => void };
}

const nativeModule: NativeEasyNowPlayingModule | null =
  Platform.OS === 'ios'
    ? requireOptionalNativeModule<NativeEasyNowPlayingModule>('EasyNowPlaying')
    : null;

export const isEasyNowPlayingAvailable: boolean = nativeModule != null;

export const isViewControllerStatusBarSupported: boolean = (() => {
  if (Platform.OS !== 'ios') return true;
  try {
    return Boolean(nativeModule?.supportsViewControllerStatusBar?.());
  } catch {
    return false;
  }
})();

export function updateEasyNowPlaying(payload: EasyNowPlayingPayload): void {
  nativeModule?.updateNowPlaying(payload);
}

export function setEasyNowPlayingKeepAlive(active: boolean): void {
  nativeModule?.setKeepAlive(active);
}

export function setEasyVolumeKeyTurnEnabled(enabled: boolean): void {
  nativeModule?.setVolumeKeyTurnEnabled?.(enabled);
}

export function clearEasyNowPlaying(): void {
  nativeModule?.clearNowPlaying();
}

export function getEasyBatteryInfo(): EasyBatteryInfo | null {
  try {
    const info = nativeModule?.getBatteryInfo?.();
    if (!info || typeof info.level !== 'number' || !Number.isFinite(info.level) || info.level < 0) {
      return null;
    }
    return {
      level: Math.max(0, Math.min(1, info.level)),
      isCharging: Boolean(info.isCharging),
    };
  } catch {
    return null;
  }
}

export function addEasyNowPlayingListener(
  listener: (event: EasyRemoteCommandEvent) => void
): { remove: () => void } {
  if (!nativeModule) {
    return { remove: () => undefined };
  }
  return nativeModule.addListener('onRemoteCommand', listener);
}
