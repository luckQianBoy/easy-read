import { requireNativeView, requireOptionalNativeModule } from 'expo';
import type { ComponentType } from 'react';
import { Platform, type ViewProps } from 'react-native';

export interface EasyPageCurlViewProps extends ViewProps {
  pageKey: string;
  currentTitle: string;
  currentLines: string[];
  currentShowTitle: boolean;
  prevTitle: string;
  prevLines: string[];
  prevShowTitle: boolean;
  hasPrev: boolean;
  nextTitle: string;
  nextLines: string[];
  nextShowTitle: boolean;
  hasNext: boolean;
  backgroundColorHex: string;
  textColorHex: string;
  highlightColorHex?: string;
  highlightIsTitle?: boolean;
  highlightBlockIndex?: number;
  highlightStart?: number;
  highlightEnd?: number;
  fontSize: number;
  lineHeight: number;
  horizontalPadding: number;
  hudOpen: boolean;
  onTurnNext?: () => void;
  onTurnPrev?: () => void;
  onToggleHud?: () => void;
}

const nativeModule =
  Platform.OS === 'ios' ? requireOptionalNativeModule('EasyPageCurl') : null;

export const isNativePageCurlAvailable: boolean = nativeModule != null;

export const EasyPageCurlView: ComponentType<EasyPageCurlViewProps> | null =
  isNativePageCurlAvailable
    ? requireNativeView<EasyPageCurlViewProps>('EasyPageCurl', 'EasyPageCurlView')
    : null;
