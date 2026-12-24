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
  setShelfLayout: (layout: ShelfLayout) => void;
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
    shelfLayout: state.shelfLayout,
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

  setShelfLayout: (shelfLayout) => {
    set({ shelfLayout });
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
}));
