import { create } from 'zustand';

import {
  DEFAULT_READER_SETTINGS,
  loadReaderSettings,
  saveReaderSettings,
} from '@/db/database';
import { clampSleepTimerMinutes } from '@/utils/sleepTimer';
import type {
  ComicOrientation,
  ComicReadMode,
  PageTurnMode,
  ReaderFontId,
  ReaderSettings,
  ReaderThemeId,
  ShelfLayout,
  TtsEngineId,
} from '@/types/models';

interface ReaderStore extends ReaderSettings {
  hydrated: boolean;
  hydrate: () => Promise<void>;
  setTheme: (theme: ReaderThemeId) => void;
  setFontSize: (fontSize: number) => void;
  setLineHeight: (lineHeight: number) => void;
  setPageTurnMode: (mode: PageTurnMode) => void;
  setComicOrientation: (orientation: ComicOrientation) => void;
  setComicReadMode: (mode: ComicReadMode) => void;
  setComicWebtoonWidthPct: (pct: number) => void;
  setComicWebtoonGap: (gap: boolean) => void;
  setComicCoverStandalone: (standalone: boolean) => void;
  setShelfLayout: (layout: ShelfLayout) => void;
  setHideShelfCovers: (hide: boolean) => void;
  setTtsRate: (rate: number) => void;
  setTtsEngine: (engine: TtsEngineId) => void;
  setTtsSystemVoice: (voiceId: string) => void;
  setEdgeVoice: (voiceId: string) => void;
  setAzureConfig: (patch: {
    azureSpeechKey?: string;
    azureSpeechRegion?: string;
    azureVoice?: string;
    azureStyle?: string;
  }) => void;
  setTtsSleepFinishSentence: (enabled: boolean) => void;
  setTtsSleepCustomMinutes: (minutes: number) => void;
  setReaderBrightness: (brightness: number) => void;
  setReaderBrightnessFollowSystem: (follow: boolean) => void;
  setReaderFont: (font: ReaderFontId) => void;
  setVolumeKeyPageTurn: (enabled: boolean) => void;
}

function extractSettings(state: ReaderStore): ReaderSettings {
  return {
    theme: state.theme,
    fontSize: state.fontSize,
    lineHeight: state.lineHeight,
    horizontalPadding: state.horizontalPadding,
    pageTurnMode: state.pageTurnMode,
    comicOrientation: state.comicOrientation,
    comicReadMode: state.comicReadMode,
    comicWebtoonWidthPct: state.comicWebtoonWidthPct,
    comicWebtoonGap: state.comicWebtoonGap,
    comicCoverStandalone: state.comicCoverStandalone,
    shelfLayout: state.shelfLayout,
    hideShelfCovers: state.hideShelfCovers,
    ttsRate: state.ttsRate,
    ttsEngine: state.ttsEngine,
    ttsSystemVoice: state.ttsSystemVoice,
    edgeVoice: state.edgeVoice,
    azureSpeechKey: state.azureSpeechKey,
    azureSpeechRegion: state.azureSpeechRegion,
    azureVoice: state.azureVoice,
    azureStyle: state.azureStyle,
    ttsSleepFinishSentence: state.ttsSleepFinishSentence,
    ttsSleepCustomMinutes: state.ttsSleepCustomMinutes,
    readerBrightness: state.readerBrightness,
    readerBrightnessFollowSystem: state.readerBrightnessFollowSystem,
    readerFont: state.readerFont,
    volumeKeyPageTurn: state.volumeKeyPageTurn,
  };
}

export const useReaderStore = create<ReaderStore>((set, get) => ({
  ...DEFAULT_READER_SETTINGS,
  hydrated: false,

  hydrate: async () => {
    const saved = await loadReaderSettings();
    set({ ...saved, hydrated: true });
  },

  setTheme: (theme) => {
    set({ theme });
    void saveReaderSettings(extractSettings(get()));
  },

  setFontSize: (fontSize) => {
    const clamped = Math.min(26, Math.max(13, Math.round(fontSize)));
    set({ fontSize: clamped });
    void saveReaderSettings(extractSettings(get()));
  },

  setLineHeight: (lineHeight) => {
    const clamped = Math.min(2.4, Math.max(1.3, Number(lineHeight.toFixed(2))));
    set({ lineHeight: clamped });
    void saveReaderSettings(extractSettings(get()));
  },

  setPageTurnMode: (pageTurnMode) => {
    set({ pageTurnMode });
    void saveReaderSettings(extractSettings(get()));
  },

  setComicOrientation: (comicOrientation) => {
    set({ comicOrientation });
    void saveReaderSettings(extractSettings(get()));
  },

  setComicReadMode: (comicReadMode) => {
    set({ comicReadMode });
    void saveReaderSettings(extractSettings(get()));
  },

  setComicWebtoonWidthPct: (pct) => {
    const normalized = pct <= 0 ? 0 : Math.min(100, Math.max(55, Math.round(pct)));
    set({ comicWebtoonWidthPct: normalized });
    void saveReaderSettings(extractSettings(get()));
  },

  setComicWebtoonGap: (comicWebtoonGap) => {
    set({ comicWebtoonGap });
    void saveReaderSettings(extractSettings(get()));
  },

  setComicCoverStandalone: (comicCoverStandalone) => {
    set({ comicCoverStandalone });
    void saveReaderSettings(extractSettings(get()));
  },

  setShelfLayout: (shelfLayout) => {
    set({ shelfLayout });
    void saveReaderSettings(extractSettings(get()));
  },

  setHideShelfCovers: (hideShelfCovers) => {
    set({ hideShelfCovers });
    void saveReaderSettings(extractSettings(get()));
  },

  setTtsRate: (ttsRate) => {
    const clamped = Math.min(2.5, Math.max(0.6, Number((Math.round(ttsRate / 0.05) * 0.05).toFixed(2))));
    set({ ttsRate: clamped });
    void saveReaderSettings(extractSettings(get()));
  },

  setTtsEngine: (ttsEngine) => {
    set({ ttsEngine });
    void saveReaderSettings(extractSettings(get()));
  },

  setTtsSystemVoice: (ttsSystemVoice) => {
    set({ ttsSystemVoice });
    void saveReaderSettings(extractSettings(get()));
  },

  setEdgeVoice: (edgeVoice) => {
    set({ edgeVoice });
    void saveReaderSettings(extractSettings(get()));
  },

  setAzureConfig: (patch) => {
    set((prev) => ({
      azureSpeechKey:
        patch.azureSpeechKey !== undefined ? patch.azureSpeechKey.trim() : prev.azureSpeechKey,
      azureSpeechRegion:
        patch.azureSpeechRegion !== undefined
          ? patch.azureSpeechRegion.trim().toLowerCase()
          : prev.azureSpeechRegion,
      azureVoice: patch.azureVoice !== undefined ? patch.azureVoice : prev.azureVoice,
      azureStyle: patch.azureStyle !== undefined ? patch.azureStyle : prev.azureStyle,
    }));
    void saveReaderSettings(extractSettings(get()));
  },

  setTtsSleepFinishSentence: (ttsSleepFinishSentence) => {
    set({ ttsSleepFinishSentence });
    void saveReaderSettings(extractSettings(get()));
  },

  setTtsSleepCustomMinutes: (minutes) => {
    const clamped = clampSleepTimerMinutes(minutes);
    set({ ttsSleepCustomMinutes: clamped });
    void saveReaderSettings(extractSettings(get()));
  },

  setReaderBrightness: (brightness) => {
    const clamped = Math.max(0.15, Math.min(1, Number(brightness.toFixed(2))));
    set({ readerBrightness: clamped, readerBrightnessFollowSystem: false });
    void saveReaderSettings(extractSettings(get()));
  },

  setReaderBrightnessFollowSystem: (readerBrightnessFollowSystem) => {
    set({ readerBrightnessFollowSystem });
    void saveReaderSettings(extractSettings(get()));
  },

  setReaderFont: (readerFont) => {
    set({ readerFont });
    void saveReaderSettings(extractSettings(get()));
  },

  setVolumeKeyPageTurn: (volumeKeyPageTurn) => {
    set({ volumeKeyPageTurn });
    void saveReaderSettings(extractSettings(get()));
  },
}));
