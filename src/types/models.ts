export type BookType = 'novel' | 'comic' | 'audio';
export type BookOrigin = 'local' | 'online';
export type PageTurnMode = 'curl' | 'cover' | 'slide' | 'scroll' | 'none';
export type ComicOrientation = 'portrait' | 'landscape';
export type ComicReadMode = 'vertical' | 'horizontal';
export type ReaderThemeId = 'light' | 'sepia' | 'green' | 'dark';
export type ShelfLayout = 'grid' | 'list';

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
  shelfLayout: ShelfLayout;
  ttsRate: number;
}
