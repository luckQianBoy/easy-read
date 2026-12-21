import type { PageTurnMode, ReaderThemeId } from '@/types/models';

export interface ReaderThemeConfig {
  id: ReaderThemeId;
  label: string;
  background: string;
  text: string;
  subText: string;
  hudBackground: string;
  border: string;
  accent: string;
  ttsHighlight: string;
  isDark: boolean;
}

export const READER_THEMES: Record<ReaderThemeId, ReaderThemeConfig> = {
  light: {
    id: 'light',
    label: '纯白',
    background: '#FFFFFF',
    text: '#1C1C1E',
    subText: '#6E6E73',
    hudBackground: 'rgba(255, 255, 255, 0.95)',
    border: '#E5E5EA',
    accent: '#007AFF',
    ttsHighlight: '#D9EBFF',
    isDark: false,
  },
  sepia: {
    id: 'sepia',
    label: '羊皮纸',
    background: '#F4ECD8',
    text: '#3B2F23',
    subText: '#7A6855',
    hudBackground: 'rgba(244, 236, 216, 0.96)',
    border: '#DFD2B8',
    accent: '#9A6324',
    ttsHighlight: '#E7D4AC',
    isDark: false,
  },
  green: {
    id: 'green',
    label: '护眼绿',
    background: '#DCEBD8',
    text: '#243824',
    subText: '#526B52',
    hudBackground: 'rgba(220, 235, 216, 0.96)',
    border: '#C0D6BA',
    accent: '#2E7D32',
    ttsHighlight: '#BDDDC0',
    isDark: false,
  },
  dark: {
    id: 'dark',
    label: '纯黑',
    background: '#121214',
    text: '#C8C8CE',
    subText: '#7A7A85',
    hudBackground: 'rgba(24, 24, 27, 0.96)',
    border: '#2C2C2E',
    accent: '#0A84FF',
    ttsHighlight: '#24354D',
    isDark: true,
  },
};

export const READER_THEME_LIST: ReaderThemeConfig[] = [
  READER_THEMES.light,
  READER_THEMES.sepia,
  READER_THEMES.green,
  READER_THEMES.dark,
];

export interface PageTurnModeInfo {
  id: PageTurnMode;
  label: string;
  description: string;
}

export const PAGE_TURN_MODES: PageTurnModeInfo[] = [
  { id: 'curl', label: '仿真', description: '折痕光影与卷页动效' },
  { id: 'cover', label: '覆盖', description: '当前页带阴影抽离，经典省电' },
  { id: 'slide', label: '平移', description: '两页同步左右平推' },
  { id: 'scroll', label: '上下', description: '单手连续竖向滚屏阅读' },
  { id: 'none', label: '无动画', description: '零延迟瞬切，类墨水屏体验' },
];

export const COVER_PALETTE = [
  '#1E293B',
  '#1D4ED8',
  '#5C3D2E',
  '#0F766E',
  '#7F1D1D',
  '#312E81',
  '#3F6212',
  '#4C1D95',
];

export function pickCoverColor(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return COVER_PALETTE[hash % COVER_PALETTE.length];
}
