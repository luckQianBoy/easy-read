import { create } from 'zustand';

import {
  batchDeleteBookSources,
  batchUpdateBookSourcesStatus,
  clearReadingHistory,
  deleteBook,
  deleteBookSource,
  initDatabase,
  insertBookWithChapters,
  insertOnlineBookWithToc,
  listBooks,
  listBookSources,
  listReadingHistory,
  listReplaceRules,
  recordBookOpened,
  removeHistoryEntry,
  setBookInShelf,
  switchBookSourceAndToc,
  toggleBookSourceEnabled,
  toggleReplaceRuleEnabled,
  updateBookProgress,
  upsertBookSourcesBatch,
  upsertReplaceRule,
} from '@/db/database';
import type { Book, BookSourceRecord, Chapter, ReplaceRule } from '@/types/models';

interface LibraryStore {
  ready: boolean;
  loading: boolean;
  books: Book[];
  history: Book[];
  sources: BookSourceRecord[];
  rules: ReplaceRule[];
  bootstrap: () => Promise<void>;
  refresh: () => Promise<void>;
  refreshHistory: () => Promise<void>;
  markBookOpened: (bookId: string) => Promise<void>;
  removeFromHistory: (bookId: string) => Promise<void>;
  clearHistory: () => Promise<void>;
  addLocalBook: (
    book: Book,
    chapters: { title: string; content: string }[]
  ) => Promise<void>;
  addOnlineBook: (
    book: Book,
    tocEntries: { title: string; url: string }[]
  ) => Promise<void>;
  prepareOnlinePreviewBook: (
    book: Book,
    tocEntries: { title: string; url: string }[]
  ) => Promise<void>;
  addBookToShelf: (bookId: string) => Promise<void>;
  switchBookSource: (
    bookId: string,
    params: {
      sourceId: string;
      sourceName: string;
      bookUrl: string;
      latestChapterTitle: string;
      tocEntries: { title: string; url: string }[];
      matchedChapterIndex: number;
    }
  ) => Promise<Chapter[]>;
  removeBook: (bookId: string) => Promise<void>;
  saveProgress: (bookId: string, chapterIndex: number, pageIndex: number) => Promise<void>;
  importBookSources: (sources: BookSourceRecord[]) => Promise<number>;
  toggleSource: (id: string) => Promise<void>;
  removeSource: (id: string) => Promise<void>;
  removeSourcesBatch: (ids: string[]) => Promise<void>;
  updateSourcesStatusBatch: (
    updates: { id: string; enabled: boolean; latencyMs?: number | null }[]
  ) => Promise<void>;
  toggleRule: (id: string) => Promise<void>;
  addRule: (rule: ReplaceRule) => Promise<void>;
}

export const useLibraryStore = create<LibraryStore>((set, get) => ({
  ready: false,
  loading: false,
  books: [],
  history: [],
  sources: [],
  rules: [],

  bootstrap: async () => {
    if (get().ready) return;
    set({ loading: true });
    await initDatabase();
    const [books, history, sources, rules] = await Promise.all([
      listBooks(),
      listReadingHistory(),
      listBookSources(),
      listReplaceRules(),
    ]);
    set({ books, history, sources, rules, ready: true, loading: false });
  },

  refresh: async () => {
    const [books, history, sources, rules] = await Promise.all([
      listBooks(),
      listReadingHistory(),
      listBookSources(),
      listReplaceRules(),
    ]);
    set({ books, history, sources, rules });
  },

  refreshHistory: async () => {
    const history = await listReadingHistory();
    set({ history });
  },

  markBookOpened: async (bookId) => {
    await recordBookOpened(bookId);
    const history = await listReadingHistory();
    set({ history });
  },

  removeFromHistory: async (bookId) => {
    await removeHistoryEntry(bookId);
    const history = await listReadingHistory();
    set({ history });
  },

  clearHistory: async () => {
    await clearReadingHistory();
    set({ history: [] });
  },

  addLocalBook: async (book, chapters) => {
    await insertBookWithChapters(book, chapters);
    const books = await listBooks();
    set({ books });
  },

  addOnlineBook: async (book, tocEntries) => {
    await insertOnlineBookWithToc({ ...book, inShelf: true }, tocEntries);
    const books = await listBooks();
    set({ books });
  },

  prepareOnlinePreviewBook: async (book, tocEntries) => {
    const alreadyInShelf = get().books.some((b) => b.id === book.id && b.inShelf);
    await insertOnlineBookWithToc({ ...book, inShelf: alreadyInShelf }, tocEntries);
    if (alreadyInShelf) {
      const books = await listBooks();
      set({ books });
    }
  },

  addBookToShelf: async (bookId) => {
    await setBookInShelf(bookId, true);
    const [books, history] = await Promise.all([listBooks(), listReadingHistory()]);
    set({ books, history });
  },

  switchBookSource: async (bookId, params) => {
    const newChapters = await switchBookSourceAndToc(bookId, params);
    const [books, history] = await Promise.all([listBooks(), listReadingHistory()]);
    set({ books, history });
    return newChapters;
  },

  removeBook: async (bookId) => {
    await deleteBook(bookId);
    set((s) => ({
      books: s.books.filter((b) => b.id !== bookId),
      history: s.history.filter((b) => b.id !== bookId),
    }));
  },

  saveProgress: async (bookId, chapterIndex, pageIndex) => {
    await updateBookProgress(bookId, chapterIndex, pageIndex);
    const now = Date.now();
    set((s) => ({
      books: s.books
        .map((b) =>
          b.id === bookId
            ? {
                ...b,
                currentChapterIndex: chapterIndex,
                currentPageIndex: pageIndex,
                unreadCount: 0,
                lastReadAt: now,
                lastOpenedAt: now,
              }
            : b
        )
        .sort((a, b) => b.lastReadAt - a.lastReadAt),
      history: s.history
        .map((b) =>
          b.id === bookId
            ? {
                ...b,
                currentChapterIndex: chapterIndex,
                currentPageIndex: pageIndex,
                unreadCount: 0,
                lastReadAt: now,
                lastOpenedAt: now,
              }
            : b
        )
        .sort((a, b) => (b.lastOpenedAt ?? 0) - (a.lastOpenedAt ?? 0)),
    }));
  },

  importBookSources: async (incoming) => {
    await upsertBookSourcesBatch(incoming);
    const sources = await listBookSources();
    set({ sources });
    return incoming.length;
  },

  toggleSource: async (id) => {
    const target = get().sources.find((s) => s.id === id);
    if (!target) return;
    const next = !target.enabled;
    await toggleBookSourceEnabled(id, next);
    set((s) => ({
      sources: s.sources.map((item) => (item.id === id ? { ...item, enabled: next } : item)),
    }));
  },

  removeSource: async (id) => {
    await deleteBookSource(id);
    set((s) => ({ sources: s.sources.filter((item) => item.id !== id) }));
  },

  removeSourcesBatch: async (ids) => {
    if (ids.length === 0) return;
    await batchDeleteBookSources(ids);
    const idSet = new Set(ids);
    set((s) => ({ sources: s.sources.filter((item) => !idSet.has(item.id)) }));
  },

  updateSourcesStatusBatch: async (updates) => {
    if (updates.length === 0) return;
    await batchUpdateBookSourcesStatus(updates);
    const map = new Map(updates.map((u) => [u.id, u]));
    set((s) => ({
      sources: s.sources.map((item) => {
        const u = map.get(item.id);
        if (!u) return item;
        return {
          ...item,
          enabled: u.enabled,
          latencyMs: u.latencyMs !== undefined ? u.latencyMs : item.latencyMs,
        };
      }),
    }));
  },

  toggleRule: async (id) => {
    const target = get().rules.find((r) => r.id === id);
    if (!target) return;
    const next = !target.enabled;
    await toggleReplaceRuleEnabled(id, next);
    set((s) => ({
      rules: s.rules.map((item) => (item.id === id ? { ...item, enabled: next } : item)),
    }));
  },

  addRule: async (rule) => {
    await upsertReplaceRule(rule);
    const rules = await listReplaceRules();
    set({ rules });
  },
}));
