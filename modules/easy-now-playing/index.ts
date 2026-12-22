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
  | { type: 'seek'; positionSeconds: number };

interface NativeEasyNowPlayingModule {
  updateNowPlaying(payload: EasyNowPlayingPayload): void;
  clearNowPlaying(): void;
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

export function updateEasyNowPlaying(payload: EasyNowPlayingPayload): void {
  nativeModule?.updateNowPlaying(payload);
}

export function clearEasyNowPlaying(): void {
  nativeModule?.clearNowPlaying();
}

export function addEasyNowPlayingListener(
  listener: (event: EasyRemoteCommandEvent) => void
): { remove: () => void } {
  if (!nativeModule) {
    return { remove: () => undefined };
  }
  return nativeModule.addListener('onRemoteCommand', listener);
}
