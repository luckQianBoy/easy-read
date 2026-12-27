export type BookType = 'novel' | 'comic' | 'audio';
export type BookOrigin = 'local' | 'online';
export type PageTurnMode = 'curl' | 'cover' | 'slide' | 'scroll' | 'none';
export type ComicOrientation = 'auto' | 'portrait' | 'landscape';
export type ComicReadMode = 'vertical' | 'horizontal' | 'rtl' | 'double_rtl';
export type ReaderThemeId = 'light' | 'sepia' | 'green' | 'dark';
export type ShelfLayout = 'grid' | 'list';
export type TtsEngineId = 'system' | 'edge' | 'azure';
export type ReaderFontId = 'system' | 'serif' | 'kai' | 'round';

export interface Book {
  id: string;
  title: string;
  author: string;
  bookType: BookType;
  origin: BookOrigin;
  inShelf: boolean;
  sourceId: string | null;
  sourceName: string;
  bookUrl: string | null;
  coverUrl: string | null;
  coverColor: string;
  intro: string;
  totalChapters: number;
  currentChapterIndex: number;
  currentPageIndex: number;
  latestChapterTitle: string;
  unreadCount: number;
  unreadChapterIndexes?: number[];
  lastReadAt: number;
  lastOpenedAt?: number;
  createdAt: number;
}

export interface Chapter {
  id: string;
  bookId: string;
  chapterIndex: number;
  title: string;
  url: string | null;
  localPath: string | null;
  wordCount: number;
  isCached: boolean;
}

/**
 * Legado 3.0 compatible book source record stored in SQLite.
 * Full raw JSON is preserved in `rawJson` for Phase 2 engine execution.
 */
export interface BookSourceRecord {
  id: string;
  name: string;
  url: string;
  groupName: string;
  bookType: BookType;
  enabled: boolean;
  latencyMs: number | null;
  ruleSummary: string;
  rawJson: string;
  updatedAt: number;
}

export type SourceSubscriptionKind = 'legado' | 'venera_index' | 'venera_single';

export interface SourceSubscription {
  id: string;
  name: string;
  url: string;
  kind: SourceSubscriptionKind;
  bookType: 'novel' | 'comic';
  groupName: string;
  selectedKeys: string[];
  intervalHours: number; // 0 = manual only, 24 = daily, 72 = 3 days, 168 = weekly
  autoUpdate: boolean;
  enabled: boolean;
  lastSyncedAt: number;
  lastSourceCount: number;
  lastError: string | null;
  createdAt: number;
}

export interface ReplaceRule {
  id: string;
  name: string;
  pattern: string;
  replacement: string;
  isRegex: boolean;
  enabled: boolean;
  scope: string; // 'global' or bookId
}

export interface ReaderSettings {
  theme: ReaderThemeId;
  fontSize: number;
  lineHeight: number;
  horizontalPadding: number;
  pageTurnMode: PageTurnMode;
  comicOrientation: ComicOrientation;
  comicReadMode: ComicReadMode;
  comicWebtoonWidthPct: number; // 0 = auto (phone 100%, tablet 760dp), 55..100 = explicit %
  comicWebtoonGap: boolean;
  comicCoverStandalone: boolean;
  shelfLayout: ShelfLayout;
  hideShelfCovers: boolean;
  ttsRate: number;
  ttsEngine: TtsEngineId;
  ttsSystemVoice: string;
  edgeVoice: string;
  azureSpeechKey: string;
  azureSpeechRegion: string;
  azureVoice: string;
  azureStyle: string;
  ttsSleepFinishSentence: boolean;
  ttsSleepCustomMinutes: number;
  readerBrightness: number;
  readerBrightnessFollowSystem: boolean;
  readerFont: ReaderFontId;
  volumeKeyPageTurn: boolean;
}
