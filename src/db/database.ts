import * as SQLite from 'expo-sqlite';
import { Platform } from 'react-native';

import { SEED_BOOKS, SEED_REPLACE_RULES, SEED_SOURCES, WELCOME_GUIDE } from '@/db/seedData';
import {
  deleteBookChapterFiles,
  getBooksChapterCacheSizeBytes,
  readChapterContent,
  saveChapterContent,
} from '@/db/storage';
import { mergeOnlineTocWithExistingCache } from '@/engine/chapterCachePlanner';
import { remapReadingPosition } from '@/engine/chapterMatcher';
import type { TocEntry } from '@/engine/legadoTypes';
import { findAppendedChapters, remapUnreadChapters } from '@/engine/shelfUpdates';
import {
  buildLastNDaysChart,
  computeStreakDays,
  type BookStudyRankItem,
  type ReadingStatsSummary,
  shiftDateKey,
  toLocalDateKey,
} from '@/utils/readingStats';
import { getDesktopApi } from '@/utils/desktopBridge';
import type {
  Book,
  BookOrigin,
  BookSourceRecord,
  BookType,
  Chapter,
  ReaderSettings,
  ReplaceRule,
  SourceSubscription,
  SourceSubscriptionKind,
} from '@/types/models';

const DB_NAME = 'easyread.db';

export const DEFAULT_READER_SETTINGS: ReaderSettings = {
  theme: 'sepia',
  fontSize: 18,
  lineHeight: 1.8,
  horizontalPadding: 20,
  pageTurnMode: 'cover',
  comicOrientation: 'auto',
  comicReadMode: 'vertical',
  comicWebtoonWidthPct: 0,
  comicWebtoonGap: false,
  comicCoverStandalone: true,
  shelfLayout: 'grid',
  hideShelfCovers: false,
  ttsRate: 1.0,
  ttsEngine: 'edge',
  ttsSystemVoice: '',
  edgeVoice: 'zh-CN-XiaoxiaoNeural',
  azureSpeechKey: '',
  azureSpeechRegion: 'eastasia',
  azureVoice: 'zh-CN-XiaoxiaoNeural',
  azureStyle: 'narration-relaxed',
  ttsSleepFinishSentence: true,
  ttsSleepCustomMinutes: 25,
  readerBrightness: 1.0,
  readerBrightnessFollowSystem: true,
  readerFont: 'system',
  volumeKeyPageTurn: false,
};

let dbPromise: Promise<SQLite.SQLiteDatabase> | null = null;
let initialization: Promise<void> | null = null;

interface WebReadingStatEntry {
  dateKey: string;
  bookId: string;
  bookTitle: string;
  bookType: BookType;
  readSeconds: number;
  ttsSeconds: number;
}

// --- Web / Electron Desktop store (persists to EasyRead-Data/library.json in portable .exe) ---
let desktopDbHydrating = false;
let desktopPersistTimer: ReturnType<typeof setTimeout> | null = null;

function serializeDesktopDb(): string {
  return JSON.stringify({
    version: 1,
    books: Array.from(webState.books.entries()),
    chapters: Array.from(webState.chapters.entries()),
    sources: Array.from(webState.sources.entries()),
    subscriptions: Array.from(webState.subscriptions.entries()),
    rules: Array.from(webState.rules.entries()),
    readingStats: Array.from(webState.readingStats.entries()),
    settings: webState.settings,
    discoverPrefs: webDiscoverPrefs,
    discoverHealth: webDiscoverHealth,
  });
}

function flushDesktopDbNow(): void {
  if (Platform.OS !== 'web' || desktopDbHydrating) return;
  const desktop = getDesktopApi();
  if (!desktop) return;
  if (desktopPersistTimer) {
    clearTimeout(desktopPersistTimer);
    desktopPersistTimer = null;
  }
  void desktop.dbSave(serializeDesktopDb()).catch(() => undefined);
}

function schedulePersistDesktopDb(): void {
  if (Platform.OS !== 'web' || desktopDbHydrating) return;
  if (!getDesktopApi()) return;
  if (desktopPersistTimer) clearTimeout(desktopPersistTimer);
  desktopPersistTimer = setTimeout(() => {
    desktopPersistTimer = null;
    flushDesktopDbNow();
  }, 220);
}

function createPersistingMap<K, V>(): Map<K, V> {
  const map = new Map<K, V>();
  const origSet = map.set.bind(map);
  const origDelete = map.delete.bind(map);
  const origClear = map.clear.bind(map);
  map.set = (key: K, value: V) => {
    const res = origSet(key, value);
    schedulePersistDesktopDb();
    return res;
  };
  map.delete = (key: K) => {
    const res = origDelete(key);
    if (res) schedulePersistDesktopDb();
    return res;
  };
  map.clear = () => {
    origClear();
    schedulePersistDesktopDb();
  };
  return map;
}

const webState = {
  books: createPersistingMap<string, Book>(),
  chapters: createPersistingMap<string, Chapter[]>(),
  sources: createPersistingMap<string, BookSourceRecord>(),
  subscriptions: createPersistingMap<string, SourceSubscription>(),
  rules: createPersistingMap<string, ReplaceRule>(),
  readingStats: createPersistingMap<string, WebReadingStatEntry>(),
  settings: { ...DEFAULT_READER_SETTINGS },
};

async function getDb(): Promise<SQLite.SQLiteDatabase> {
  if (!dbPromise) {
    dbPromise = SQLite.openDatabaseAsync(DB_NAME);
  }
  return dbPromise;
}

interface BookRow {
  id: string;
  title: string;
  author: string;
  book_type: string;
  origin: string;
  in_shelf?: number;
  source_id: string | null;
  source_name: string;
  book_url: string | null;
  cover_url: string | null;
  cover_color: string;
  intro: string;
  total_chapters: number;
  current_chapter_index: number;
  current_page_index: number;
  latest_chapter_title: string;
  unread_chapter_indexes: string;
  last_read_at: number;
  last_opened_at?: number;
  created_at: number;
}

interface ChapterRow {
  id: string;
  book_id: string;
  chapter_index: number;
  title: string;
  url: string | null;
  local_path: string | null;
  word_count: number;
  is_cached: number;
}

interface SourceRow {
  id: string;
  name: string;
  url: string;
  group_name: string;
  book_type: string;
  enabled: number;
  latency_ms: number | null;
  rule_summary: string;
  raw_json: string;
  updated_at: number;
}

interface RuleRow {
  id: string;
  name: string;
  pattern: string;
  replacement: string;
  is_regex: number;
  enabled: number;
  scope: string;
}

interface SubscriptionRow {
  id: string;
  name: string;
  url: string;
  kind: string;
  book_type: string;
  group_name: string;
  selected_keys: string;
  interval_hours: number;
  auto_update: number;
  enabled: number;
  last_synced_at: number;
  last_source_count: number;
  last_error: string | null;
  created_at: number;
}

function mapBook(row: BookRow): Book {
  const unreadChapterIndexes: number[] = JSON.parse(row.unread_chapter_indexes);
  return {
    id: row.id,
    title: row.title,
    author: row.author,
    bookType: row.book_type as BookType,
    origin: row.origin as BookOrigin,
    inShelf: row.in_shelf !== 0,
    sourceId: row.source_id,
    sourceName: row.source_name,
    bookUrl: row.book_url,
    coverUrl: row.cover_url,
    coverColor: row.cover_color,
    intro: row.intro,
    totalChapters: row.total_chapters,
    currentChapterIndex: row.current_chapter_index,
    currentPageIndex: row.current_page_index,
    latestChapterTitle: row.latest_chapter_title,
    unreadCount: unreadChapterIndexes.length,
    unreadChapterIndexes,
    lastReadAt: row.last_read_at,
    lastOpenedAt: row.last_opened_at ?? 0,
    createdAt: row.created_at,
  };
}

function mapChapter(row: ChapterRow): Chapter {
  return {
    id: row.id,
    bookId: row.book_id,
    chapterIndex: row.chapter_index,
    title: row.title,
    url: row.url,
    localPath: row.local_path,
    wordCount: row.word_count,
    isCached: row.is_cached === 1,
  };
}

function mapSource(row: SourceRow): BookSourceRecord {
  return {
    id: row.id,
    name: row.name,
    url: row.url,
    groupName: row.group_name,
    bookType: row.book_type as BookType,
    enabled: row.enabled === 1,
    latencyMs: row.latency_ms,
    ruleSummary: row.rule_summary,
    rawJson: row.raw_json,
    updatedAt: row.updated_at,
  };
}

function mapRule(row: RuleRow): ReplaceRule {
  return {
    id: row.id,
    name: row.name,
    pattern: row.pattern,
    replacement: row.replacement,
    isRegex: row.is_regex === 1,
    enabled: row.enabled === 1,
    scope: row.scope,
  };
}

function mapSubscription(row: SubscriptionRow): SourceSubscription {
  let selectedKeys: string[] = [];
  try {
    const parsed = JSON.parse(row.selected_keys || '[]') as unknown;
    if (Array.isArray(parsed)) selectedKeys = parsed.map(String);
  } catch {
    selectedKeys = [];
  }
  return {
    id: row.id,
    name: row.name,
    url: row.url,
    kind: (row.kind as SourceSubscriptionKind) || 'legado',
    bookType: row.book_type === 'comic' ? 'comic' : 'novel',
    groupName: row.group_name,
    selectedKeys,
    intervalHours: row.interval_hours,
    autoUpdate: row.auto_update === 1,
    enabled: row.enabled === 1,
    lastSyncedAt: row.last_synced_at,
    lastSourceCount: row.last_source_count,
    lastError: row.last_error ?? null,
    createdAt: row.created_at,
  };
}

export function initDatabase(): Promise<void> {
  initialization ??= initializeDatabase().catch((error) => {
    initialization = null;
    throw error;
  });
  return initialization;
}

async function initializeDatabase(): Promise<void> {
  if (Platform.OS === 'web') {
    const desktop = getDesktopApi();
    if (desktop && webState.books.size === 0) {
      try {
        const raw = await desktop.dbLoad();
        if (raw) {
          const parsed = JSON.parse(raw) as {
            books?: [string, Book][];
            chapters?: [string, Chapter[]][];
            sources?: [string, BookSourceRecord][];
            subscriptions?: [string, SourceSubscription][];
            rules?: [string, ReplaceRule][];
            readingStats?: [string, WebReadingStatEntry][];
            settings?: Partial<ReaderSettings>;
            discoverPrefs?: Partial<DiscoverPreferences>;
            discoverHealth?: Record<string, PersistedDiscoverHealthEntry>;
          };
          desktopDbHydrating = true;
          try {
            for (const [k, v] of parsed.books ?? []) webState.books.set(k, v);
            for (const [k, v] of parsed.chapters ?? []) webState.chapters.set(k, v);
            for (const [k, v] of parsed.sources ?? []) webState.sources.set(k, v);
            for (const [k, v] of parsed.subscriptions ?? []) webState.subscriptions.set(k, v);
            for (const [k, v] of parsed.rules ?? []) webState.rules.set(k, v);
            for (const [k, v] of parsed.readingStats ?? []) webState.readingStats.set(k, v);
            if (parsed.settings) {
              webState.settings = { ...DEFAULT_READER_SETTINGS, ...parsed.settings };
            }
            if (parsed.discoverPrefs) {
              webDiscoverPrefs = { ...DEFAULT_DISCOVER_PREFS, ...parsed.discoverPrefs };
            }
            if (parsed.discoverHealth && typeof parsed.discoverHealth === 'object') {
              webDiscoverHealth = { ...parsed.discoverHealth };
            }
          } finally {
            desktopDbHydrating = false;
          }
        }
      } catch {
        desktopDbHydrating = false;
      }
      if (typeof window !== 'undefined') {
        window.addEventListener('beforeunload', flushDesktopDbNow);
      }
    }

    if (webState.books.size === 0) {
      for (const bundle of SEED_BOOKS) {
        await insertBookWithChapters(bundle.book, bundle.chapters);
      }
      for (const rule of SEED_REPLACE_RULES) {
        webState.rules.set(rule.id, { ...rule });
      }
      for (const src of SEED_SOURCES) {
        webState.sources.set(src.id, { ...src });
      }
      flushDesktopDbNow();
    }
    return;
  }

  const db = await getDb();
  await db.execAsync(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS books (
      id TEXT PRIMARY KEY NOT NULL,
      title TEXT NOT NULL,
      author TEXT NOT NULL DEFAULT '',
      book_type TEXT NOT NULL DEFAULT 'novel',
      origin TEXT NOT NULL DEFAULT 'local',
      in_shelf INTEGER NOT NULL DEFAULT 1,
      source_id TEXT,
      source_name TEXT NOT NULL DEFAULT '',
      book_url TEXT,
      cover_url TEXT,
      cover_color TEXT NOT NULL DEFAULT '#1E293B',
      intro TEXT NOT NULL DEFAULT '',
      total_chapters INTEGER NOT NULL DEFAULT 0,
      current_chapter_index INTEGER NOT NULL DEFAULT 0,
      current_page_index INTEGER NOT NULL DEFAULT 0,
      latest_chapter_title TEXT NOT NULL DEFAULT '',
      unread_count INTEGER NOT NULL DEFAULT 0,
      unread_chapter_indexes TEXT NOT NULL DEFAULT '[]',
      last_read_at INTEGER NOT NULL DEFAULT 0,
      last_opened_at INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS chapters (
      id TEXT PRIMARY KEY NOT NULL,
      book_id TEXT NOT NULL,
      chapter_index INTEGER NOT NULL,
      title TEXT NOT NULL,
      url TEXT,
      local_path TEXT,
      word_count INTEGER NOT NULL DEFAULT 0,
      is_cached INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_chapters_book_order ON chapters(book_id, chapter_index);

    CREATE TABLE IF NOT EXISTS book_sources (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL,
      url TEXT NOT NULL,
      group_name TEXT NOT NULL DEFAULT '默认分组',
      book_type TEXT NOT NULL DEFAULT 'novel',
      enabled INTEGER NOT NULL DEFAULT 1,
      latency_ms INTEGER,
      rule_summary TEXT NOT NULL DEFAULT 'CSS',
      raw_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS replace_rules (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL,
      pattern TEXT NOT NULL,
      replacement TEXT NOT NULL DEFAULT '',
      is_regex INTEGER NOT NULL DEFAULT 1,
      enabled INTEGER NOT NULL DEFAULT 1,
      scope TEXT NOT NULL DEFAULT 'global'
    );

    CREATE TABLE IF NOT EXISTS kv_settings (
      key TEXT PRIMARY KEY NOT NULL,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS reading_stats (
      date_key TEXT NOT NULL,
      book_id TEXT NOT NULL,
      book_title TEXT NOT NULL DEFAULT '',
      book_type TEXT NOT NULL DEFAULT 'novel',
      read_seconds INTEGER NOT NULL DEFAULT 0,
      tts_seconds INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (date_key, book_id)
    );
    CREATE INDEX IF NOT EXISTS idx_reading_stats_date ON reading_stats(date_key);

    CREATE TABLE IF NOT EXISTS source_subscriptions (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL,
      url TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'legado',
      book_type TEXT NOT NULL DEFAULT 'novel',
      group_name TEXT NOT NULL DEFAULT '默认分组',
      selected_keys TEXT NOT NULL DEFAULT '[]',
      interval_hours INTEGER NOT NULL DEFAULT 24,
      auto_update INTEGER NOT NULL DEFAULT 1,
      enabled INTEGER NOT NULL DEFAULT 1,
      last_synced_at INTEGER NOT NULL DEFAULT 0,
      last_source_count INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      created_at INTEGER NOT NULL DEFAULT 0
    );
  `);

  // Idempotent migrations for existing installs without `in_shelf` / `last_opened_at`
  try {
    await db.execAsync('ALTER TABLE books ADD COLUMN in_shelf INTEGER NOT NULL DEFAULT 1;');
  } catch {
    // Column already exists
  }
  try {
    await db.execAsync('ALTER TABLE books ADD COLUMN last_opened_at INTEGER NOT NULL DEFAULT 0;');
  } catch {
    // Column already exists
  }

  const bookColumns = await db.getAllAsync<{ name: string }>('PRAGMA table_info(books);');
  if (!bookColumns.some(({ name }) => name === 'unread_chapter_indexes')) {
    await db.execAsync("ALTER TABLE books ADD COLUMN unread_chapter_indexes TEXT NOT NULL DEFAULT '[]';");
  }

  // Keep temporary (non-shelf) preview books bounded to latest 50 history items
  try {
    const staleTempRows = await db.getAllAsync<{ id: string }>(
      `SELECT id FROM books WHERE in_shelf = 0 ORDER BY last_opened_at DESC, last_read_at DESC LIMIT -1 OFFSET 50;`
    );
    for (const row of staleTempRows) {
      await deleteBookChapterFiles(row.id);
      await db.runAsync('DELETE FROM books WHERE id = ?;', [row.id]);
    }
  } catch {
    // Ignore cleanup errors on startup
  }

  // Seed starter data once on fresh install
  const seededRow = await db.getFirstAsync<{ value: string }>(
    'SELECT value FROM kv_settings WHERE key = ?;',
    ['seeded_v1']
  );

  if (!seededRow) {
    for (const bundle of SEED_BOOKS) {
      await insertBookWithChapters(bundle.book, bundle.chapters);
    }
    for (const rule of SEED_REPLACE_RULES) {
      await upsertReplaceRule(rule);
    }
    await db.runAsync(
      'INSERT OR REPLACE INTO kv_settings (key, value) VALUES (?, ?);',
      ['seeded_v1', '1']
    );
  } else {
    try {
      await updateExistingWelcomeGuide(db);
      await repairMissingSeedBookFiles(db);
    } catch (error) {
      console.warn('Unable to update the built-in guide', error);
    }
  }
}

type LocalChapterInput = { title: string; content: string; url?: string | null };

async function prepareLocalChapters(
  bookId: string,
  chapters: LocalChapterInput[],
  revision?: string
): Promise<Chapter[]> {
  const preparedChapters: Chapter[] = [];
  for (let i = 0; i < chapters.length; i++) {
    const ch = chapters[i];
    const localPath = await saveChapterContent(bookId, i, ch.content, revision);
    preparedChapters.push({
      id: `${bookId}_ch_${i}`,
      bookId,
      chapterIndex: i,
      title: ch.title,
      url: ch.url ?? null,
      localPath,
      wordCount: ch.content.length,
      isCached: true,
    });
  }
  return preparedChapters;
}

async function replaceLocalChapterRows(
  db: SQLite.SQLiteDatabase,
  bookId: string,
  chapters: Chapter[]
): Promise<void> {
  await db.runAsync('DELETE FROM chapters WHERE book_id = ?;', [bookId]);
  for (const ch of chapters) {
    await db.runAsync(
      `INSERT INTO chapters (
        id, book_id, chapter_index, title, url, local_path, word_count, is_cached
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?);`,
      [
        ch.id,
        ch.bookId,
        ch.chapterIndex,
        ch.title,
        ch.url,
        ch.localPath,
        ch.wordCount,
        ch.isCached ? 1 : 0,
      ]
    );
  }
}

async function updateExistingWelcomeGuide(db: SQLite.SQLiteDatabase): Promise<void> {
  const { book, chapters } = WELCOME_GUIDE;
  const legacyGuideParams = [book.id, 'EasyRead 使用指南与排版试读', 'EasyRead 使用指南'];
  const legacyGuide = await db.getFirstAsync<{ id: string }>(
    "SELECT id FROM books WHERE id = ? AND origin = 'local' AND title IN (?, ?);",
    legacyGuideParams
  );
  if (!legacyGuide) return;

  // Keep the old chapter files readable until the new paths are committed.
  const preparedChapters = await prepareLocalChapters(book.id, chapters, 'v3');
  await db.withTransactionAsync(async () => {
    const update = await db.runAsync(
      `UPDATE books SET title = ?, author = ?, source_name = ?, intro = ?, total_chapters = ?, latest_chapter_title = ?
       WHERE id = ? AND origin = 'local' AND title IN (?, ?);`,
      [
        book.title,
        book.author,
        book.sourceName,
        book.intro,
        preparedChapters.length,
        book.latestChapterTitle,
        ...legacyGuideParams,
      ]
    );
    if (update.changes > 0) await replaceLocalChapterRows(db, book.id, preparedChapters);
  });
}

async function repairMissingSeedBookFiles(db: SQLite.SQLiteDatabase): Promise<void> {
  for (const bundle of SEED_BOOKS) {
    const existingBook = await db.getFirstAsync<{ id: string }>(
      "SELECT id FROM books WHERE id = ? AND origin = 'local';",
      [bundle.book.id]
    );
    if (!existingBook) continue;

    const firstChap = await db.getFirstAsync<{ local_path: string | null }>(
      'SELECT local_path FROM chapters WHERE book_id = ? AND chapter_index = 0;',
      [bundle.book.id]
    );
    const sampleContent = await readChapterContent(bundle.book.id, 0, firstChap?.local_path);
    if (sampleContent.trim().length > 0) continue;

    const preparedChapters = await prepareLocalChapters(bundle.book.id, bundle.chapters);
    await db.withTransactionAsync(async () => {
      await replaceLocalChapterRows(db, bundle.book.id, preparedChapters);
    });
  }
}

export async function insertBookWithChapters(
  book: Book,
  chapters: LocalChapterInput[]
): Promise<void> {
  const preparedChapters = await prepareLocalChapters(book.id, chapters);
  if (Platform.OS === 'web') {
    webState.books.set(book.id, { ...book, totalChapters: preparedChapters.length });
    webState.chapters.set(book.id, preparedChapters);
    return;
  }

  const db = await getDb();
  await db.withTransactionAsync(async () => {
    await db.runAsync(
      `INSERT OR REPLACE INTO books (
        id, title, author, book_type, origin, in_shelf, source_id, source_name,
        book_url, cover_url, cover_color, intro, total_chapters,
        current_chapter_index, current_page_index, latest_chapter_title,
        unread_count, last_read_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
      [
        book.id,
        book.title,
        book.author,
        book.bookType,
        book.origin,
        book.inShelf ? 1 : 0,
        book.sourceId,
        book.sourceName,
        book.bookUrl,
        book.coverUrl,
        book.coverColor,
        book.intro,
        preparedChapters.length,
        book.currentChapterIndex,
        book.currentPageIndex,
        book.latestChapterTitle,
        book.unreadCount,
        book.lastReadAt,
        book.createdAt,
      ]
    );

    await replaceLocalChapterRows(db, book.id, preparedChapters);
  });
}

export async function listBooks(): Promise<Book[]> {
  if (Platform.OS === 'web') {
    return Array.from(webState.books.values())
      .filter((b) => b.inShelf)
      .sort((a, b) => b.lastReadAt - a.lastReadAt);
  }
  const db = await getDb();
  const rows = await db.getAllAsync<BookRow>(
    'SELECT * FROM books WHERE in_shelf = 1 ORDER BY last_read_at DESC, created_at DESC;'
  );
  return rows.map(mapBook);
}

export async function setBookInShelf(bookId: string, inShelf: boolean): Promise<void> {
  const now = Date.now();
  if (Platform.OS === 'web') {
    const existing = webState.books.get(bookId);
    if (existing) {
      webState.books.set(bookId, { ...existing, inShelf, lastReadAt: now });
    }
    return;
  }
  const db = await getDb();
  await db.runAsync('UPDATE books SET in_shelf = ?, last_read_at = ? WHERE id = ?;', [
    inShelf ? 1 : 0,
    now,
    bookId,
  ]);
}

export async function recordBookOpened(bookId: string, preserveShelfPosition = false): Promise<void> {
  const now = Date.now();
  if (Platform.OS === 'web') {
    const existing = webState.books.get(bookId);
    if (existing) {
      webState.books.set(bookId, {
        ...existing,
        lastOpenedAt: now,
        lastReadAt: preserveShelfPosition ? existing.lastReadAt : now,
      });
    }
    return;
  }
  const db = await getDb();
  await db.runAsync(
    'UPDATE books SET last_opened_at = ?, last_read_at = CASE WHEN ? THEN last_read_at ELSE ? END WHERE id = ?;',
    [now, preserveShelfPosition ? 1 : 0, now, bookId]
  );
}

export async function listReadingHistory(limit = 60): Promise<Book[]> {
  if (Platform.OS === 'web') {
    return Array.from(webState.books.values())
      .filter((b) => (b.lastOpenedAt ?? 0) > 0)
      .sort((a, b) => (b.lastOpenedAt ?? 0) - (a.lastOpenedAt ?? 0))
      .slice(0, limit);
  }
  const db = await getDb();
  const rows = await db.getAllAsync<BookRow>(
    'SELECT * FROM books WHERE last_opened_at > 0 ORDER BY last_opened_at DESC LIMIT ?;',
    [limit]
  );
  return rows.map(mapBook);
}

export async function removeHistoryEntry(bookId: string): Promise<void> {
  if (Platform.OS === 'web') {
    const existing = webState.books.get(bookId);
    if (!existing) return;
    if (existing.inShelf) {
      webState.books.set(bookId, { ...existing, lastOpenedAt: 0 });
    } else {
      webState.books.delete(bookId);
      webState.chapters.delete(bookId);
      await deleteBookChapterFiles(bookId);
    }
    return;
  }
  const db = await getDb();
  const row = await db.getFirstAsync<{ in_shelf: number }>(
    'SELECT in_shelf FROM books WHERE id = ?;',
    [bookId]
  );
  if (!row) return;
  if (row.in_shelf !== 0) {
    await db.runAsync('UPDATE books SET last_opened_at = 0 WHERE id = ?;', [bookId]);
  } else {
    await deleteBookChapterFiles(bookId);
    await db.runAsync('DELETE FROM books WHERE id = ?;', [bookId]);
  }
}

export async function clearReadingHistory(): Promise<void> {
  if (Platform.OS === 'web') {
    for (const [id, book] of Array.from(webState.books.entries())) {
      if (book.inShelf) {
        webState.books.set(id, { ...book, lastOpenedAt: 0 });
      } else {
        webState.books.delete(id);
        webState.chapters.delete(id);
        await deleteBookChapterFiles(id);
      }
    }
    return;
  }
  const db = await getDb();
  const tempRows = await db.getAllAsync<{ id: string }>(
    'SELECT id FROM books WHERE in_shelf = 0;'
  );
  for (const r of tempRows) {
    await deleteBookChapterFiles(r.id);
  }
  await db.withTransactionAsync(async () => {
    await db.runAsync('DELETE FROM books WHERE in_shelf = 0;');
    await db.runAsync('UPDATE books SET last_opened_at = 0 WHERE in_shelf = 1;');
  });
}

export async function getBookById(bookId: string): Promise<Book | null> {
  if (Platform.OS === 'web') {
    return webState.books.get(bookId) ?? null;
  }
  const db = await getDb();
  const row = await db.getFirstAsync<BookRow>('SELECT * FROM books WHERE id = ?;', [bookId]);
  return row ? mapBook(row) : null;
}

export async function getChaptersByBookId(bookId: string): Promise<Chapter[]> {
  if (Platform.OS === 'web') {
    return webState.chapters.get(bookId) ?? [];
  }
  const db = await getDb();
  const rows = await db.getAllAsync<ChapterRow>(
    'SELECT * FROM chapters WHERE book_id = ? ORDER BY chapter_index ASC;',
    [bookId]
  );
  return rows.map(mapChapter);
}

export async function updateBookProgress(
  bookId: string,
  chapterIndex: number,
  pageIndex: number,
  preserveShelfPosition = false
): Promise<Book | null> {
  const now = Date.now();
  if (Platform.OS === 'web') {
    const existing = webState.books.get(bookId);
    if (!existing) return null;
    const unreadChapterIndexes = (existing.unreadChapterIndexes ?? []).filter((index) => index !== chapterIndex);
    const updated = {
      ...existing,
      currentChapterIndex: chapterIndex,
      currentPageIndex: pageIndex,
      unreadChapterIndexes,
      unreadCount: unreadChapterIndexes.length,
      lastReadAt: preserveShelfPosition ? existing.lastReadAt : now,
      lastOpenedAt: now,
    };
    webState.books.set(bookId, updated);
    return updated;
  }
  const db = await getDb();
  const row = await db.getFirstAsync<BookRow>(
    `UPDATE books
     SET current_chapter_index = ?, current_page_index = ?,
         unread_count = (SELECT count(*) FROM json_each(unread_chapter_indexes) WHERE value <> ?),
         unread_chapter_indexes = (
           SELECT json_group_array(value) FROM json_each(unread_chapter_indexes) WHERE value <> ?
         ),
         last_read_at = CASE WHEN ? THEN last_read_at ELSE ? END, last_opened_at = ?
     WHERE id = ? RETURNING *;`,
    [chapterIndex, pageIndex, chapterIndex, chapterIndex, preserveShelfPosition ? 1 : 0, now, now, bookId]
  );
  return row ? mapBook(row) : null;
}

export async function appendShelfBookChapters(
  expectedBook: Pick<Book, 'id' | 'sourceId' | 'bookUrl'>,
  fetchedChapters: TocEntry[]
): Promise<Book | null> {
  const { id, sourceId, bookUrl } = expectedBook;
  const matches = (book: Book | null): book is Book =>
    Boolean(book?.inShelf && book.origin === 'online' && book.sourceId === sourceId && book.bookUrl === bookUrl);
  const prepare = (book: Book, saved: Pick<Chapter, 'title' | 'url'>[]) => {
    const appended = findAppendedChapters(saved, fetchedChapters);
    if (!appended) throw new Error('书源返回的目录与已保存目录不匹配');
    const chapters = appended.map<Chapter>((entry, offset) => {
      const chapterIndex = saved.length + offset;
      return {
        ...entry,
        id: `${id}_ch_${chapterIndex}`,
        bookId: id,
        chapterIndex,
        localPath: null,
        wordCount: 0,
        isCached: false,
      };
    });
    const unreadChapterIndexes = [
      ...(book.unreadChapterIndexes ?? []),
      ...chapters.map(({ chapterIndex }) => chapterIndex),
    ];
    return {
      chapters,
      book: {
        ...book,
        totalChapters: saved.length + chapters.length,
        latestChapterTitle: chapters.at(-1)?.title ?? book.latestChapterTitle,
        unreadChapterIndexes,
        unreadCount: unreadChapterIndexes.length,
      },
    };
  };

  if (Platform.OS === 'web') {
    const book = webState.books.get(id) ?? null;
    if (!matches(book)) return null;
    const saved = webState.chapters.get(id) ?? [];
    const updated = prepare(book, saved);
    if (updated.chapters.length === 0) return null;
    webState.chapters.set(id, [...saved, ...updated.chapters]);
    webState.books.set(id, updated.book);
    return updated.book;
  }

  const db = await getDb();
  let updatedBook: Book | null = null;
  await db.withExclusiveTransactionAsync(async (txn) => {
    const row = await txn.getFirstAsync<BookRow>('SELECT * FROM books WHERE id = ?;', [id]);
    const book = row ? mapBook(row) : null;
    if (!matches(book)) return;
    const saved = await txn.getAllAsync<Pick<ChapterRow, 'title' | 'url' | 'chapter_index'>>(
      'SELECT title, url, chapter_index FROM chapters WHERE book_id = ? ORDER BY chapter_index;', [id]
    );
    if (saved.length !== book.totalChapters || saved.at(-1)?.chapter_index !== saved.length - 1) {
      throw new Error('本地目录不完整');
    }
    const updated = prepare(book, saved);
    if (updated.chapters.length === 0) return;
    for (const { id: chapterId, chapterIndex, title, url } of updated.chapters) {
      await txn.runAsync(
        'INSERT INTO chapters (id, book_id, chapter_index, title, url) VALUES (?, ?, ?, ?, ?);',
        [chapterId, id, chapterIndex, title, url]
      );
    }
    await txn.runAsync(
      `UPDATE books SET total_chapters = ?, latest_chapter_title = ?, unread_count = ?, unread_chapter_indexes = ? WHERE id = ?;`,
      [updated.book.totalChapters, updated.book.latestChapterTitle, updated.book.unreadCount,
        JSON.stringify(updated.book.unreadChapterIndexes), id]
    );
    updatedBook = updated.book;
  });
  return updatedBook;
}

export async function insertOnlineBookWithToc(
  book: Book,
  tocEntries: { title: string; url: string }[]
): Promise<void> {
  if (Platform.OS === 'web') {
    const existingBook = webState.books.get(book.id);
    const existingChapters = webState.chapters.get(book.id) ?? [];
    const preparedChapters = mergeOnlineTocWithExistingCache(book.id, tocEntries, existingChapters);
    const unreadChapterIndexes = existingBook && existingBook.sourceId === book.sourceId
      ? remapUnreadChapters(existingBook.unreadChapterIndexes ?? [], existingChapters, preparedChapters)
      : [];
    const position = existingBook
      ? remapReadingPosition(existingBook, existingChapters, preparedChapters, book.latestChapterTitle)
      : { chapterIndex: book.currentChapterIndex, pageIndex: book.currentPageIndex };
    webState.books.set(book.id, {
      ...book,
      inShelf: Boolean(existingBook?.inShelf || book.inShelf),
      totalChapters: preparedChapters.length,
      currentChapterIndex: position.chapterIndex,
      currentPageIndex: position.pageIndex,
      unreadChapterIndexes,
      unreadCount: unreadChapterIndexes.length,
      lastOpenedAt: existingBook?.lastOpenedAt ?? book.lastOpenedAt,
      createdAt: existingBook?.createdAt ?? book.createdAt,
    });
    webState.chapters.set(book.id, preparedChapters);
    return;
  }

  const db = await getDb();
  await db.withTransactionAsync(async () => {
    const existingBookRow = await db.getFirstAsync<BookRow>(
      'SELECT * FROM books WHERE id = ?;',
      [book.id]
    );
    const existingChapterRows = await db.getAllAsync<ChapterRow>(
      'SELECT * FROM chapters WHERE book_id = ? ORDER BY chapter_index;',
      [book.id]
    );
    const existingChapters = existingChapterRows.map(mapChapter);
    const preparedChapters = mergeOnlineTocWithExistingCache(book.id, tocEntries, existingChapters);
    const unreadChapterIndexes = existingBookRow && existingBookRow.source_id === book.sourceId
      ? remapUnreadChapters(JSON.parse(existingBookRow.unread_chapter_indexes), existingChapters, preparedChapters)
      : [];

    const preservedInShelf = existingBookRow ? existingBookRow.in_shelf !== 0 || book.inShelf : book.inShelf;
    const position = existingBookRow
      ? remapReadingPosition(mapBook(existingBookRow), existingChapters, preparedChapters, book.latestChapterTitle)
      : { chapterIndex: book.currentChapterIndex, pageIndex: book.currentPageIndex };
    const preservedLastOpenedAt = existingBookRow?.last_opened_at ?? book.lastOpenedAt ?? 0;
    const preservedCreatedAt = existingBookRow?.created_at ?? book.createdAt;

    await db.runAsync(
      `INSERT OR REPLACE INTO books (
        id, title, author, book_type, origin, in_shelf, source_id, source_name,
        book_url, cover_url, cover_color, intro, total_chapters,
        current_chapter_index, current_page_index, latest_chapter_title,
        unread_count, unread_chapter_indexes, last_read_at, last_opened_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
      [
        book.id,
        book.title,
        book.author,
        book.bookType,
        book.origin,
        preservedInShelf ? 1 : 0,
        book.sourceId,
        book.sourceName,
        book.bookUrl,
        book.coverUrl,
        book.coverColor,
        book.intro,
        preparedChapters.length,
        position.chapterIndex,
        position.pageIndex,
        book.latestChapterTitle,
        unreadChapterIndexes.length,
        JSON.stringify(unreadChapterIndexes),
        book.lastReadAt,
        preservedLastOpenedAt,
        preservedCreatedAt,
      ]
    );

    await db.runAsync('DELETE FROM chapters WHERE book_id = ?;', [book.id]);
    for (const ch of preparedChapters) {
      await db.runAsync(
        `INSERT INTO chapters (
          id, book_id, chapter_index, title, url, local_path, word_count, is_cached
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?);`,
        [
          ch.id,
          ch.bookId,
          ch.chapterIndex,
          ch.title,
          ch.url,
          ch.localPath,
          ch.wordCount,
          ch.isCached ? 1 : 0,
        ]
      );
    }
  });
}

export async function clearOnlineBookCache(bookId: string): Promise<void> {
  await deleteBookChapterFiles(bookId);
  if (Platform.OS === 'web') {
    const list = webState.chapters.get(bookId);
    if (list) {
      webState.chapters.set(
        bookId,
        list.map((c) => ({ ...c, localPath: null, wordCount: 0, isCached: false }))
      );
    }
    return;
  }
  const db = await getDb();
  await db.runAsync(
    `UPDATE chapters SET local_path = NULL, word_count = 0, is_cached = 0 WHERE book_id = ?;`,
    [bookId]
  );
}

export async function getOnlineCacheStats(): Promise<{
  bytes: number;
  cachedChapters: number;
  onlineBooks: number;
}> {
  if (Platform.OS === 'web') {
    const onlineIds: string[] = [];
    let cachedChapters = 0;
    for (const b of webState.books.values()) {
      if (b.origin !== 'online') continue;
      onlineIds.push(b.id);
      const chs = webState.chapters.get(b.id) ?? [];
      cachedChapters += chs.filter((c) => c.isCached).length;
    }
    const bytes = await getBooksChapterCacheSizeBytes(onlineIds);
    return { bytes, cachedChapters, onlineBooks: onlineIds.length };
  }

  const db = await getDb();
  const onlineRows = await db.getAllAsync<{ id: string }>(
    `SELECT id FROM books WHERE origin = 'online';`
  );
  const countRow = await db.getFirstAsync<{ cnt: number }>(
    `SELECT COUNT(*) AS cnt FROM chapters
     WHERE is_cached = 1 AND book_id IN (SELECT id FROM books WHERE origin = 'online');`
  );
  const bytes = await getBooksChapterCacheSizeBytes(onlineRows.map((r) => r.id));
  return {
    bytes,
    cachedChapters: countRow?.cnt ?? 0,
    onlineBooks: onlineRows.length,
  };
}

export async function clearAllOnlineBooksCache(): Promise<number> {
  if (Platform.OS === 'web') {
    let clearedBooks = 0;
    for (const b of webState.books.values()) {
      if (b.origin !== 'online') continue;
      await clearOnlineBookCache(b.id);
      clearedBooks++;
    }
    return clearedBooks;
  }

  const db = await getDb();
  const onlineRows = await db.getAllAsync<{ id: string }>(
    `SELECT id FROM books WHERE origin = 'online';`
  );
  for (const row of onlineRows) {
    await deleteBookChapterFiles(row.id);
  }
  await db.runAsync(
    `UPDATE chapters
     SET local_path = NULL, word_count = 0, is_cached = 0
     WHERE book_id IN (SELECT id FROM books WHERE origin = 'online');`
  );
  return onlineRows.length;
}

export async function markChapterCached(
  chapter: Chapter,
  sourceId: string,
  localPath: string,
  wordCount: number
): Promise<boolean> {
  const { bookId, chapterIndex, title, url } = chapter;
  if (Platform.OS === 'web') {
    const list = webState.chapters.get(bookId);
    const current = list?.[chapterIndex];
    if (!list || !current || current.url !== url || current.title !== title ||
      webState.books.get(bookId)?.sourceId !== sourceId) return false;
    list[chapterIndex] = { ...current, localPath, wordCount, isCached: true };
    return true;
  }

  const db = await getDb();
  const result = await db.runAsync(
    `UPDATE chapters
     SET local_path = ?, word_count = ?, is_cached = 1
     WHERE book_id = ? AND chapter_index = ? AND url IS ? AND title = ?
       AND EXISTS (SELECT 1 FROM books WHERE id = ? AND source_id = ?);`,
    [localPath, wordCount, bookId, chapterIndex, url, title, bookId, sourceId]
  );
  return result.changes > 0;
}

export async function switchBookSourceAndToc(
  bookId: string,
  params: {
    sourceId: string;
    sourceName: string;
    bookUrl: string;
    latestChapterTitle: string;
    tocEntries: { title: string; url: string }[];
    matchedChapterIndex: number;
  }
): Promise<Chapter[]> {
  await deleteBookChapterFiles(bookId);

  const preparedChapters: Chapter[] = params.tocEntries.map((entry, i) => ({
    id: `${bookId}_ch_${i}`,
    bookId,
    chapterIndex: i,
    title: entry.title,
    url: entry.url,
    localPath: null,
    wordCount: 0,
    isCached: false,
  }));

  const safeIdx = Math.max(
    0,
    Math.min(params.matchedChapterIndex, Math.max(0, preparedChapters.length - 1))
  );

  if (Platform.OS === 'web') {
    const existing = webState.books.get(bookId);
    if (existing) {
      webState.books.set(bookId, {
        ...existing,
        origin: 'online',
        sourceId: params.sourceId,
        sourceName: params.sourceName,
        bookUrl: params.bookUrl,
        totalChapters: preparedChapters.length,
        currentChapterIndex: safeIdx,
        currentPageIndex: 0,
        latestChapterTitle: params.latestChapterTitle,
        unreadCount: 0,
        unreadChapterIndexes: [],
        lastReadAt: Date.now(),
      });
    }
    webState.chapters.set(bookId, preparedChapters);
    return preparedChapters;
  }

  const db = await getDb();
  await db.withTransactionAsync(async () => {
    await db.runAsync(
      `UPDATE books
       SET origin = 'online',
           source_id = ?,
           source_name = ?,
           book_url = ?,
           total_chapters = ?,
           current_chapter_index = ?,
           current_page_index = 0,
           unread_count = 0,
           unread_chapter_indexes = '[]',
           latest_chapter_title = ?,
           last_read_at = ?
       WHERE id = ?;`,
      [
        params.sourceId,
        params.sourceName,
        params.bookUrl,
        preparedChapters.length,
        safeIdx,
        params.latestChapterTitle,
        Date.now(),
        bookId,
      ]
    );
    await db.runAsync('DELETE FROM chapters WHERE book_id = ?;', [bookId]);
    for (const ch of preparedChapters) {
      await db.runAsync(
        `INSERT OR REPLACE INTO chapters (
          id, book_id, chapter_index, title, url, local_path, word_count, is_cached
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?);`,
        [ch.id, ch.bookId, ch.chapterIndex, ch.title, ch.url, null, 0, 0]
      );
    }
  });

  return preparedChapters;
}

export async function deleteBook(bookId: string): Promise<void> {
  await deleteBookChapterFiles(bookId);
  if (Platform.OS === 'web') {
    webState.books.delete(bookId);
    webState.chapters.delete(bookId);
    return;
  }
  const db = await getDb();
  await db.runAsync('DELETE FROM books WHERE id = ?;', [bookId]);
}

// --- Book Sources (Legado 3.0 compatible records) ---
export async function listBookSources(): Promise<BookSourceRecord[]> {
  if (Platform.OS === 'web') {
    return Array.from(webState.sources.values()).sort((a, b) => b.updatedAt - a.updatedAt);
  }
  const db = await getDb();
  const rows = await db.getAllAsync<SourceRow>(
    'SELECT * FROM book_sources ORDER BY updated_at DESC;'
  );
  return rows.map(mapSource);
}

export async function upsertBookSource(source: BookSourceRecord): Promise<void> {
  if (Platform.OS === 'web') {
    webState.sources.set(source.id, { ...source });
    return;
  }
  const db = await getDb();
  await db.runAsync(
    `INSERT OR REPLACE INTO book_sources (
      id, name, url, group_name, book_type, enabled, latency_ms, rule_summary, raw_json, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
    [
      source.id,
      source.name,
      source.url,
      source.groupName,
      source.bookType,
      source.enabled ? 1 : 0,
      source.latencyMs,
      source.ruleSummary,
      source.rawJson,
      source.updatedAt,
    ]
  );
}

export async function toggleBookSourceEnabled(id: string, enabled: boolean): Promise<void> {
  if (Platform.OS === 'web') {
    const src = webState.sources.get(id);
    if (src) webState.sources.set(id, { ...src, enabled });
    return;
  }
  const db = await getDb();
  await db.runAsync('UPDATE book_sources SET enabled = ? WHERE id = ?;', [enabled ? 1 : 0, id]);
}

export async function updateBookSourceRawJson(id: string, rawJson: string): Promise<void> {
  const now = Date.now();
  if (Platform.OS === 'web') {
    const src = webState.sources.get(id);
    if (src) webState.sources.set(id, { ...src, rawJson, updatedAt: now });
    return;
  }
  const db = await getDb();
  await db.runAsync('UPDATE book_sources SET raw_json = ?, updated_at = ? WHERE id = ?;', [
    rawJson,
    now,
    id,
  ]);
}

export async function upsertBookSourcesBatch(sources: BookSourceRecord[]): Promise<void> {
  if (sources.length === 0) return;
  if (Platform.OS === 'web') {
    for (const source of sources) {
      webState.sources.set(source.id, { ...source });
    }
    return;
  }
  const db = await getDb();
  await db.withTransactionAsync(async () => {
    for (const source of sources) {
      await db.runAsync(
        `INSERT OR REPLACE INTO book_sources (
          id, name, url, group_name, book_type, enabled, latency_ms, rule_summary, raw_json, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
        [
          source.id,
          source.name,
          source.url,
          source.groupName,
          source.bookType,
          source.enabled ? 1 : 0,
          source.latencyMs,
          source.ruleSummary,
          source.rawJson,
          source.updatedAt,
        ]
      );
    }
  });
}

export async function batchDeleteBookSources(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  if (Platform.OS === 'web') {
    for (const id of ids) webState.sources.delete(id);
    return;
  }
  const db = await getDb();
  await db.withTransactionAsync(async () => {
    for (const id of ids) {
      await db.runAsync('DELETE FROM book_sources WHERE id = ?;', [id]);
    }
  });
}

export async function batchUpdateBookSourcesStatus(
  updates: { id: string; enabled: boolean; latencyMs?: number | null }[]
): Promise<void> {
  if (updates.length === 0) return;
  if (Platform.OS === 'web') {
    for (const u of updates) {
      const existing = webState.sources.get(u.id);
      if (existing) {
        webState.sources.set(u.id, {
          ...existing,
          enabled: u.enabled,
          latencyMs: u.latencyMs !== undefined ? u.latencyMs : existing.latencyMs,
        });
      }
    }
    return;
  }
  const db = await getDb();
  await db.withTransactionAsync(async () => {
    for (const u of updates) {
      if (u.latencyMs !== undefined) {
        await db.runAsync(
          'UPDATE book_sources SET enabled = ?, latency_ms = ? WHERE id = ?;',
          [u.enabled ? 1 : 0, u.latencyMs, u.id]
        );
      } else {
        await db.runAsync('UPDATE book_sources SET enabled = ? WHERE id = ?;', [
          u.enabled ? 1 : 0,
          u.id,
        ]);
      }
    }
  });
}

export async function deleteBookSource(id: string): Promise<void> {
  if (Platform.OS === 'web') {
    webState.sources.delete(id);
    return;
  }
  const db = await getDb();
  await db.runAsync('DELETE FROM book_sources WHERE id = ?;', [id]);
}

export async function applySubscriptionBookSourceDiff(
  toUpsert: BookSourceRecord[],
  toRemoveIds: string[]
): Promise<void> {
  if (toUpsert.length === 0 && toRemoveIds.length === 0) return;
  if (Platform.OS === 'web') {
    for (const id of toRemoveIds) webState.sources.delete(id);
    for (const source of toUpsert) webState.sources.set(source.id, { ...source });
    return;
  }
  const db = await getDb();
  await db.withTransactionAsync(async () => {
    for (const id of toRemoveIds) {
      await db.runAsync('DELETE FROM book_sources WHERE id = ?;', [id]);
    }
    for (const source of toUpsert) {
      await db.runAsync(
        `INSERT OR REPLACE INTO book_sources (
          id, name, url, group_name, book_type, enabled, latency_ms, rule_summary, raw_json, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
        [
          source.id,
          source.name,
          source.url,
          source.groupName,
          source.bookType,
          source.enabled ? 1 : 0,
          source.latencyMs,
          source.ruleSummary,
          source.rawJson,
          source.updatedAt,
        ]
      );
    }
  });
}

// --- Source Subscriptions (Periodic Auto-Update) ---
export async function listSourceSubscriptions(): Promise<SourceSubscription[]> {
  if (Platform.OS === 'web') {
    return Array.from(webState.subscriptions.values()).sort((a, b) => b.createdAt - a.createdAt);
  }
  const db = await getDb();
  const rows = await db.getAllAsync<SubscriptionRow>(
    'SELECT * FROM source_subscriptions ORDER BY created_at DESC;'
  );
  return rows.map(mapSubscription);
}

export async function upsertSourceSubscription(sub: SourceSubscription): Promise<void> {
  if (Platform.OS === 'web') {
    webState.subscriptions.set(sub.id, { ...sub, selectedKeys: [...sub.selectedKeys] });
    return;
  }
  const db = await getDb();
  await db.runAsync(
    `INSERT OR REPLACE INTO source_subscriptions (
      id, name, url, kind, book_type, group_name, selected_keys,
      interval_hours, auto_update, enabled, last_synced_at,
      last_source_count, last_error, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
    [
      sub.id,
      sub.name,
      sub.url,
      sub.kind,
      sub.bookType,
      sub.groupName,
      JSON.stringify(sub.selectedKeys ?? []),
      sub.intervalHours,
      sub.autoUpdate ? 1 : 0,
      sub.enabled ? 1 : 0,
      sub.lastSyncedAt,
      sub.lastSourceCount,
      sub.lastError,
      sub.createdAt,
    ]
  );
}

export async function deleteSourceSubscription(id: string): Promise<void> {
  if (Platform.OS === 'web') {
    webState.subscriptions.delete(id);
    return;
  }
  const db = await getDb();
  await db.runAsync('DELETE FROM source_subscriptions WHERE id = ?;', [id]);
}

// --- Replace / Purification Rules ---
export async function listReplaceRules(): Promise<ReplaceRule[]> {
  if (Platform.OS === 'web') {
    return Array.from(webState.rules.values());
  }
  const db = await getDb();
  const rows = await db.getAllAsync<RuleRow>('SELECT * FROM replace_rules;');
  return rows.map(mapRule);
}

export async function upsertReplaceRule(rule: ReplaceRule): Promise<void> {
  if (Platform.OS === 'web') {
    webState.rules.set(rule.id, { ...rule });
    return;
  }
  const db = await getDb();
  await db.runAsync(
    `INSERT OR REPLACE INTO replace_rules (id, name, pattern, replacement, is_regex, enabled, scope)
     VALUES (?, ?, ?, ?, ?, ?, ?);`,
    [
      rule.id,
      rule.name,
      rule.pattern,
      rule.replacement,
      rule.isRegex ? 1 : 0,
      rule.enabled ? 1 : 0,
      rule.scope,
    ]
  );
}

export async function toggleReplaceRuleEnabled(id: string, enabled: boolean): Promise<void> {
  if (Platform.OS === 'web') {
    const r = webState.rules.get(id);
    if (r) webState.rules.set(id, { ...r, enabled });
    return;
  }
  const db = await getDb();
  await db.runAsync('UPDATE replace_rules SET enabled = ? WHERE id = ?;', [enabled ? 1 : 0, id]);
}

export async function deleteReplaceRule(id: string): Promise<void> {
  if (Platform.OS === 'web') {
    webState.rules.delete(id);
    return;
  }
  const db = await getDb();
  await db.runAsync('DELETE FROM replace_rules WHERE id = ?;', [id]);
}

// --- Persisted Reader Settings ---
export async function loadReaderSettings(): Promise<ReaderSettings> {
  if (Platform.OS === 'web') {
    return { ...webState.settings };
  }
  const db = await getDb();
  const row = await db.getFirstAsync<{ value: string }>(
    'SELECT value FROM kv_settings WHERE key = ?;',
    ['reader_settings']
  );
  if (!row) return { ...DEFAULT_READER_SETTINGS };
  try {
    return { ...DEFAULT_READER_SETTINGS, ...JSON.parse(row.value) };
  } catch {
    return { ...DEFAULT_READER_SETTINGS };
  }
}

export async function saveReaderSettings(settings: ReaderSettings): Promise<void> {
  if (Platform.OS === 'web') {
    webState.settings = { ...settings };
    schedulePersistDesktopDb();
    return;
  }
  const db = await getDb();
  await db.runAsync(
    'INSERT OR REPLACE INTO kv_settings (key, value) VALUES (?, ?);',
    ['reader_settings', JSON.stringify(settings)]
  );
}

// --- Persisted Discover Preferences (last selected novel/comic discover source) ---
export interface DiscoverPreferences {
  bookType?: 'novel' | 'comic';
  novelSourceId: string | null;
  comicSourceId: string | null;
}

const DEFAULT_DISCOVER_PREFS: DiscoverPreferences = {
  novelSourceId: null,
  comicSourceId: null,
};

let webDiscoverPrefs: DiscoverPreferences = { ...DEFAULT_DISCOVER_PREFS };

export async function loadDiscoverPreferences(): Promise<DiscoverPreferences> {
  if (Platform.OS === 'web') {
    return { ...webDiscoverPrefs };
  }
  const db = await getDb();
  const row = await db.getFirstAsync<{ value: string }>(
    'SELECT value FROM kv_settings WHERE key = ?;',
    ['discover_prefs']
  );
  if (!row) return { ...DEFAULT_DISCOVER_PREFS };
  try {
    const parsed = JSON.parse(row.value) as Partial<DiscoverPreferences>;
    return {
      bookType: parsed.bookType === 'comic' || parsed.bookType === 'novel' ? parsed.bookType : undefined,
      novelSourceId: typeof parsed.novelSourceId === 'string' ? parsed.novelSourceId : null,
      comicSourceId: typeof parsed.comicSourceId === 'string' ? parsed.comicSourceId : null,
    };
  } catch {
    return { ...DEFAULT_DISCOVER_PREFS };
  }
}

export async function saveDiscoverPreferences(prefs: DiscoverPreferences): Promise<void> {
  if (Platform.OS === 'web') {
    webDiscoverPrefs = { ...prefs };
    schedulePersistDesktopDb();
    return;
  }
  const db = await getDb();
  await db.runAsync(
    'INSERT OR REPLACE INTO kv_settings (key, value) VALUES (?, ?);',
    ['discover_prefs', JSON.stringify(prefs)]
  );
}

export interface PersistedDiscoverHealthEntry {
  status: 'ok' | 'fail';
  itemCount: number;
  latencyMs: number;
  checkedAt: number;
}

let webDiscoverHealth: Record<string, PersistedDiscoverHealthEntry> = {};

export async function loadDiscoverSourceHealthMap(): Promise<
  Record<string, PersistedDiscoverHealthEntry>
> {
  if (Platform.OS === 'web') {
    return { ...webDiscoverHealth };
  }
  const db = await getDb();
  const row = await db.getFirstAsync<{ value: string }>(
    'SELECT value FROM kv_settings WHERE key = ?;',
    ['discover_source_health']
  );
  if (!row) return {};
  try {
    const parsed = JSON.parse(row.value) as Record<string, PersistedDiscoverHealthEntry>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export async function saveDiscoverSourceHealthMap(
  map: Record<string, PersistedDiscoverHealthEntry>
): Promise<void> {
  if (Platform.OS === 'web') {
    webDiscoverHealth = { ...map };
    schedulePersistDesktopDb();
    return;
  }
  const db = await getDb();
  await db.runAsync(
    'INSERT OR REPLACE INTO kv_settings (key, value) VALUES (?, ?);',
    ['discover_source_health', JSON.stringify(map)]
  );
}

// --- Reading & TTS Duration Statistics ---
interface ReadingStatRow {
  date_key: string;
  book_id: string;
  book_title: string;
  book_type: string;
  read_seconds: number;
  tts_seconds: number;
}

export async function recordReadingStatsDelta(params: {
  dateKey?: string;
  bookId: string;
  bookTitle: string;
  bookType: BookType;
  readSeconds?: number;
  ttsSeconds?: number;
}): Promise<void> {
  const readDelta = Math.max(0, Math.round(params.readSeconds ?? 0));
  const ttsDelta = Math.max(0, Math.round(params.ttsSeconds ?? 0));
  if (readDelta === 0 && ttsDelta === 0) return;

  const dateKey = params.dateKey || toLocalDateKey();
  if (Platform.OS === 'web') {
    const key = `${dateKey}::${params.bookId}`;
    const prev = webState.readingStats.get(key);
    webState.readingStats.set(key, {
      dateKey,
      bookId: params.bookId,
      bookTitle: params.bookTitle,
      bookType: params.bookType,
      readSeconds: (prev?.readSeconds ?? 0) + readDelta,
      ttsSeconds: (prev?.ttsSeconds ?? 0) + ttsDelta,
    });
    return;
  }

  const db = await getDb();
  await db.runAsync(
    `INSERT INTO reading_stats (date_key, book_id, book_title, book_type, read_seconds, tts_seconds)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(date_key, book_id) DO UPDATE SET
       book_title = excluded.book_title,
       book_type = excluded.book_type,
       read_seconds = reading_stats.read_seconds + excluded.read_seconds,
       tts_seconds = reading_stats.tts_seconds + excluded.tts_seconds;`,
    [dateKey, params.bookId, params.bookTitle, params.bookType, readDelta, ttsDelta]
  );
}

export async function getReadingStatsSummary(days = 7): Promise<ReadingStatsSummary> {
  const todayKey = toLocalDateKey();
  const windowStartKey = shiftDateKey(todayKey, -(Math.max(1, days) - 1));

  let rows: ReadingStatRow[];
  if (Platform.OS === 'web') {
    rows = Array.from(webState.readingStats.values()).map((entry) => ({
      date_key: entry.dateKey,
      book_id: entry.bookId,
      book_title: entry.bookTitle,
      book_type: entry.bookType,
      read_seconds: entry.readSeconds,
      tts_seconds: entry.ttsSeconds,
    }));
  } else {
    const db = await getDb();
    rows = await db.getAllAsync<ReadingStatRow>('SELECT * FROM reading_stats;');
  }

  const dailyTotals = new Map<string, { readSeconds: number; ttsSeconds: number }>();
  const activeDates = new Set<string>();
  const weekBookMap = new Map<string, BookStudyRankItem>();

  let todayReadSeconds = 0;
  let todayTtsSeconds = 0;
  let weekReadSeconds = 0;
  let weekTtsSeconds = 0;
  let totalReadSeconds = 0;
  let totalTtsSeconds = 0;

  for (const row of rows) {
    const rSec = Math.max(0, Number(row.read_seconds) || 0);
    const tSec = Math.max(0, Number(row.tts_seconds) || 0);
    if (rSec + tSec <= 0) continue;

    totalReadSeconds += rSec;
    totalTtsSeconds += tSec;
    activeDates.add(row.date_key);

    const prevDay = dailyTotals.get(row.date_key) ?? { readSeconds: 0, ttsSeconds: 0 };
    dailyTotals.set(row.date_key, {
      readSeconds: prevDay.readSeconds + rSec,
      ttsSeconds: prevDay.ttsSeconds + tSec,
    });

    if (row.date_key === todayKey) {
      todayReadSeconds += rSec;
      todayTtsSeconds += tSec;
    }
    if (row.date_key >= windowStartKey && row.date_key <= todayKey) {
      weekReadSeconds += rSec;
      weekTtsSeconds += tSec;
      const existing = weekBookMap.get(row.book_id);
      const bookType: BookType =
        row.book_type === 'comic' || row.book_type === 'audio' ? row.book_type : 'novel';
      if (!existing) {
        weekBookMap.set(row.book_id, {
          bookId: row.book_id,
          bookTitle: row.book_title || '未命名书籍',
          bookType,
          totalSeconds: rSec + tSec,
          readSeconds: rSec,
          ttsSeconds: tSec,
        });
      } else {
        existing.readSeconds += rSec;
        existing.ttsSeconds += tSec;
        existing.totalSeconds += rSec + tSec;
        if (row.book_title) existing.bookTitle = row.book_title;
      }
    }
  }

  const topBooks = Array.from(weekBookMap.values())
    .sort((a, b) => b.totalSeconds - a.totalSeconds)
    .slice(0, 5);

  return {
    todayDateKey: todayKey,
    todayReadSeconds,
    todayTtsSeconds,
    weekReadSeconds,
    weekTtsSeconds,
    totalReadSeconds,
    totalTtsSeconds,
    streakDays: computeStreakDays(activeDates, todayKey),
    days: buildLastNDaysChart(dailyTotals, todayKey, days),
    topBooks,
  };
}
