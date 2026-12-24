import type { ReaderFontId } from '@/types/models';

export interface ReaderFontOption {
  id: ReaderFontId;
  label: string;
  iosFontFamily?: string;
  androidFontFamily?: string;
  webFontFamily?: string;
}

export const READER_FONT_OPTIONS: ReaderFontOption[] = [
  {
    id: 'system',
    label: '系统默认',
    iosFontFamily: undefined,
    androidFontFamily: undefined,
    webFontFamily: undefined,
  },
  {
    id: 'serif',
    label: '雅致宋体',
    iosFontFamily: 'Songti SC',
    androidFontFamily: 'serif',
    webFontFamily: '"Songti SC", "STSong", Georgia, serif',
  },
  {
    id: 'kai',
    label: '温润楷体',
    iosFontFamily: 'Kaiti SC',
    androidFontFamily: 'serif',
    webFontFamily: '"Kaiti SC", "STKaiti", Georgia, serif',
  },
  {
    id: 'round',
    label: '圆润黑体',
    iosFontFamily: 'Hiragino Maru Gothic ProN',
    androidFontFamily: 'sans-serif',
    webFontFamily: '"Hiragino Maru Gothic ProN", "Yuanti SC", sans-serif',
  },
];

export function resolveReaderFontFamily(
  fontId: ReaderFontId,
  platformOS: string
): string | undefined {
  const opt = READER_FONT_OPTIONS.find((item) => item.id === fontId);
  if (!opt || opt.id === 'system') return undefined;
  if (platformOS === 'ios') return opt.iosFontFamily;
  if (platformOS === 'android') return opt.androidFontFamily;
  return opt.webFontFamily;
}
