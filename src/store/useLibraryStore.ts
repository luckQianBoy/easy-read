import { create } from 'zustand';

import {
  appendShelfBookChapters,
  applySubscriptionBookSourceDiff,
  batchDeleteBookSources,
  batchUpdateBookSourcesStatus,
  clearReadingHistory,
  deleteBook,
  deleteBookSource,
  deleteReplaceRule,
  deleteSourceSubscription,
  initDatabase,
  insertBookWithChapters,
  insertOnlineBookWithToc,
  listBooks,
  listBookSources,
  listReadingHistory,
  listReplaceRules,
  listSourceSubscriptions,
  recordBookOpened,
  removeHistoryEntry,
  setBookInShelf,
  switchBookSourceAndToc,
  toggleBookSourceEnabled,
  toggleReplaceRuleEnabled,
  updateBookProgress,
  updateBookSourceRawJson,
  upsertBookSourcesBatch,
  upsertReplaceRule,
  upsertSourceSubscription,
} from '@/db/database';
import { cancelBookCacheTask } from '@/engine/chapterCacheManager';
import { reconcileSubscriptionsWithSources } from '@/engine/sourceCleaner';
import { fetchBookInfoAndToc } from '@/engine/sourceRunner';
import {
  fetchSubscriptionUpdate,
  isSubscriptionDue,
} from '@/engine/sourceSubscription';
import { registerVeneraPersistCallback } from '@/engine/veneraRuntime';
import type {
  Book,
  BookSourceRecord,
  Chapter,
  ReplaceRule,
  SourceSubscription,
} from '@/types/models';

interface LibraryStore {
  ready: boolean;
  loading: boolean;
  books: Book[];
  history: Book[];
  sources: BookSourceRecord[];
  subscriptions: SourceSubscription[];
  syncingSubscriptionIds: string[];
  checkingShelfUpdates: boolean;
  rules: ReplaceRule[];
  bootstrap: () => Promise<void>;
  refresh: () => Promise<void>;
  refreshHistory: () => Promise<void>;
  markBookOpened: (bookId: string, preserveShelfPosition?: boolean) => Promise<void>;
  checkShelfUpdates: () => Promise<{ checkedCount: number; failedCount: number }>;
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
  saveProgress: (bookId: string, chapterIndex: number, pageIndex: number, preserveShelfPosition?: boolean) => Promise<void>;
  importBookSources: (sources: BookSourceRecord[]) => Promise<number>;
  toggleSource: (id: string) => Promise<void>;
  removeSource: (id: string) => Promise<void>;
  removeSourcesBatch: (ids: string[]) => Promise<void>;
  updateSourcesStatusBatch: (
    updates: { id: string; enabled: boolean; latencyMs?: number | null }[]
  ) => Promise<void>;
  updateSourceRawJson: (id: string, rawJson: string) => Promise<void>;
  consolidateBookSources: (
    toUpsert: BookSourceRecord[],
    toRemoveIds: string[]
  ) => Promise<void>;
  saveSubscription: (sub: SourceSubscription) => Promise<void>;
  removeSubscription: (id: string) => Promise<void>;
  syncSubscription: (
    id: string
  ) => Promise<{
    ok: boolean;
    count: number;
    skippedDuplicateCount: number;
    failedNames: string[];
    error?: string;
  }>;
  syncDueSubscriptions: (
    forceAll?: boolean
  ) => Promise<{ updatedCount: number; failedCount: number }>;
  toggleRule: (id: string) => Promise<void>;
  addRule: (rule: ReplaceRule) => Promise<void>;
  removeRule: (id: string) => Promise<void>;
}

export const useLibraryStore = create<LibraryStore>((set, get) => ({
  ready: false,
  loading: false,
  books: [],
  history: [],
  sources: [],
  subscriptions: [],
  syncingSubscriptionIds: [],
  checkingShelfUpdates: false,
  rules: [],

  bootstrap: async () => {
    if (get().ready) return;
    set({ loading: true });
    await initDatabase();
    registerVeneraPersistCallback((sourceId, rawJson) => {
      void get().updateSourceRawJson(sourceId, rawJson);
    });
    const [books, history, sources, loadedSubscriptions, rules] = await Promise.all([
      listBooks(),
      listReadingHistory(),
      listBookSources(),
      listSourceSubscriptions(),
      listReplaceRules(),
    ]);
    // Clean up any previously orphaned subscriptions whose source groups were already deleted
    const bootPlan = reconcileSubscriptionsWithSources(sources, loadedSubscriptions);
    if (bootPlan.toDeleteIds.length > 0 || bootPlan.toUpdate.length > 0) {
      await Promise.all([
        ...bootPlan.toDeleteIds.map((subId) => deleteSourceSubscription(subId)),
        ...bootPlan.toUpdate.map((sub) => upsertSourceSubscription(sub)),
      ]);
    }
    const subscriptions = bootPlan.keptSubscriptions;
    set({ books, history, sources, subscriptions, rules, ready: true, loading: false });
    // Silently refresh any overdue auto-update subscriptions in the background
    if (subscriptions.some((sub) => isSubscriptionDue(sub))) {
      void get().syncDueSubscriptions(false);
    }
  },

  refresh: async () => {
    const [books, history, sources, subscriptions, rules] = await Promise.all([
      listBooks(),
      listReadingHistory(),
      listBookSources(),
      listSourceSubscriptions(),
      listReplaceRules(),
    ]);
    set({ books, history, sources, subscriptions, rules });
  },

  refreshHistory: async () => {
    const history = await listReadingHistory();
    set({ history });
  },

  markBookOpened: async (bookId, preserveShelfPosition) => {
    await recordBookOpened(bookId, preserveShelfPosition);
    const history = await listReadingHistory();
    set({ history });
  },

  checkShelfUpdates: async () => {
    if (get().checkingShelfUpdates) return { checkedCount: 0, failedCount: 0 };
    const { books, sources } = get();
    const enabledSources = new Map(sources.filter((source) => source.enabled).map((source) => [source.id, source]));
    const targets = books.flatMap((book) => {
      const source = book.sourceId ? enabledSources.get(book.sourceId) : undefined;
      return book.origin === 'online' && book.bookUrl && source
        ? [{ book, source, bookUrl: book.bookUrl }]
        : [];
    });
    set({ checkingShelfUpdates: true });
    let failedCount = 0;
    try {
      const batchSize = 3;
      for (let start = 0; start < targets.length; start += batchSize) {
        const results = await Promise.allSettled(targets.slice(start, start + batchSize).map(
          async ({ book, source, bookUrl }) => ({ book, toc: await fetchBookInfoAndToc(source, bookUrl) })
        ));
        for (const result of results) {
          if (result.status === 'rejected') {
            failedCount++;
            continue;
          }
          const { book, toc } = result.value;
          try {
            const updated = await appendShelfBookChapters(book, toc.chapters);
            if (updated) {
              const updateBook = (item: Book) => item.id === book.id && item.sourceId === book.sourceId && item.bookUrl === book.bookUrl
                ? {
                    ...item,
                    totalChapters: updated.totalChapters,
                    latestChapterTitle: updated.latestChapterTitle,
                    unreadChapterIndexes: updated.unreadChapterIndexes,
                    unreadCount: updated.unreadCount,
                  }
                : item;
              set((state) => ({ books: state.books.map(updateBook), history: state.history.map(updateBook) }));
            }
          } catch {
            failedCount++;
          }
        }
      }
      return { checkedCount: targets.length, failedCount };
    } finally {
      set({ checkingShelfUpdates: false });
    }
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
    cancelBookCacheTask(bookId);
    const newChapters = await switchBookSourceAndToc(bookId, params);
    const [books, history] = await Promise.all([listBooks(), listReadingHistory()]);
    set({ books, history });
    return newChapters;
  },

  removeBook: async (bookId) => {
    cancelBookCacheTask(bookId);
    await deleteBook(bookId);
    set((s) => ({
      books: s.books.filter((b) => b.id !== bookId),
      history: s.history.filter((b) => b.id !== bookId),
    }));
  },

  saveProgress: async (bookId, chapterIndex, pageIndex, preserveShelfPosition) => {
    const updated = await updateBookProgress(bookId, chapterIndex, pageIndex, preserveShelfPosition);
    if (!updated) return;
    const updateBook = (book: Book) => book.id === bookId
      ? {
          ...book,
          currentChapterIndex: updated.currentChapterIndex,
          currentPageIndex: updated.currentPageIndex,
          unreadChapterIndexes: updated.unreadChapterIndexes,
          unreadCount: updated.unreadCount,
          lastReadAt: updated.lastReadAt,
          lastOpenedAt: updated.lastOpenedAt,
        }
      : book;
    set((state) => {
      const books = state.books.map(updateBook);
      if (!preserveShelfPosition) books.sort((a, b) => b.lastReadAt - a.lastReadAt);
      const history = state.history.map(updateBook).sort((a, b) => (b.lastOpenedAt ?? 0) - (a.lastOpenedAt ?? 0));
      return { books, history };
    });
  },

  importBookSources: async (incoming) => {
    await upsertBookSourcesBatch(incoming);
    const [sources, loadedSubscriptions] = await Promise.all([
      listBookSources(),
      listSourceSubscriptions(),
    ]);
    const plan = reconcileSubscriptionsWithSources(sources, loadedSubscriptions);
    if (plan.toDeleteIds.length > 0 || plan.toUpdate.length > 0) {
      await Promise.all([
        ...plan.toDeleteIds.map((subId) => deleteSourceSubscription(subId)),
        ...plan.toUpdate.map((sub) => upsertSourceSubscription(sub)),
      ]);
    }
    set({ sources, subscriptions: plan.keptSubscriptions });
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
    const prevSources = get().sources;
    const removed = prevSources.find((item) => item.id === id);
    await deleteBookSource(id);
    const nextSources = prevSources.filter((item) => item.id !== id);
    const affectedGroups = removed
      ? new Set([removed.groupName?.trim() || '默认分组'])
      : undefined;
    const plan = reconcileSubscriptionsWithSources(nextSources, get().subscriptions, affectedGroups);
    if (plan.toDeleteIds.length > 0 || plan.toUpdate.length > 0) {
      await Promise.all([
        ...plan.toDeleteIds.map((subId) => deleteSourceSubscription(subId)),
        ...plan.toUpdate.map((sub) => upsertSourceSubscription(sub)),
      ]);
    }
    set({ sources: nextSources, subscriptions: plan.keptSubscriptions });
  },

  removeSourcesBatch: async (ids) => {
    if (ids.length === 0) return;
    const prevSources = get().sources;
    const idSet = new Set(ids);
    const affectedGroups = new Set<string>();
    for (const item of prevSources) {
      if (idSet.has(item.id)) {
        affectedGroups.add(item.groupName?.trim() || '默认分组');
      }
    }
    await batchDeleteBookSources(ids);
    const nextSources = prevSources.filter((item) => !idSet.has(item.id));
    const plan = reconcileSubscriptionsWithSources(nextSources, get().subscriptions, affectedGroups);
    if (plan.toDeleteIds.length > 0 || plan.toUpdate.length > 0) {
      await Promise.all([
        ...plan.toDeleteIds.map((subId) => deleteSourceSubscription(subId)),
        ...plan.toUpdate.map((sub) => upsertSourceSubscription(sub)),
      ]);
    }
    set({ sources: nextSources, subscriptions: plan.keptSubscriptions });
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

  updateSourceRawJson: async (id, rawJson) => {
    const existing = get().sources.find((item) => item.id === id);
    if (existing && existing.rawJson === rawJson) return;
    await updateBookSourceRawJson(id, rawJson);
    const now = Date.now();
    set((s) => ({
      sources: s.sources.map((item) =>
        item.id === id ? { ...item, rawJson, updatedAt: now } : item
      ),
    }));
  },

  consolidateBookSources: async (toUpsert, toRemoveIds) => {
    const prevGroups = new Set(
      get().sources.map((item) => item.groupName?.trim() || '默认分组')
    );
    await applySubscriptionBookSourceDiff(toUpsert, toRemoveIds);
    const sources = await listBookSources();
    const plan = reconcileSubscriptionsWithSources(sources, get().subscriptions, prevGroups);
    if (plan.toDeleteIds.length > 0 || plan.toUpdate.length > 0) {
      await Promise.all([
        ...plan.toDeleteIds.map((subId) => deleteSourceSubscription(subId)),
        ...plan.toUpdate.map((sub) => upsertSourceSubscription(sub)),
      ]);
    }
    set({ sources, subscriptions: plan.keptSubscriptions });
  },

  saveSubscription: async (sub) => {
    await upsertSourceSubscription(sub);
    const subscriptions = await listSourceSubscriptions();
    set({ subscriptions });
  },

  removeSubscription: async (id) => {
    await deleteSourceSubscription(id);
    set((s) => ({
      subscriptions: s.subscriptions.filter((item) => item.id !== id),
    }));
  },

  syncSubscription: async (id) => {
    const target = get().subscriptions.find((s) => s.id === id);
    if (!target) {
      return {
        ok: false,
        count: 0,
        skippedDuplicateCount: 0,
        failedNames: [],
        error: '订阅不存在',
      };
    }
    if (get().syncingSubscriptionIds.includes(id)) {
      return {
        ok: false,
        count: 0,
        skippedDuplicateCount: 0,
        failedNames: [],
        error: '正在同步中',
      };
    }

    set((s) => ({
      syncingSubscriptionIds: [...s.syncingSubscriptionIds, id],
    }));

    try {
      const result = await fetchSubscriptionUpdate(target, get().sources, () => get().sources);
      await applySubscriptionBookSourceDiff(result.toUpsert, result.toRemoveIds);
      const updatedSub: SourceSubscription = {
        ...target,
        // Persist upgraded full-sync selection for legacy built-in Venera presets
        selectedKeys:
          (target.id === 'sub_builtin_venera_cn' && target.selectedKeys.length === 8) ||
          (target.id === 'sub_builtin_venera_official' && target.selectedKeys.length === 6)
            ? []
            : target.selectedKeys,
        lastSyncedAt: Date.now(),
        lastSourceCount: result.syncedCount,
        lastError:
          result.failedNames.length > 0
            ? `部分失败（${result.failedNames.slice(0, 3).join('、')}）`
            : null,
      };
      await upsertSourceSubscription(updatedSub);
      const [sources, loadedSubscriptions] = await Promise.all([
        listBookSources(),
        listSourceSubscriptions(),
      ]);
      // Reconcile every subscription's real local group count & auto-clean any group completely absorbed by another feed
      const plan = reconcileSubscriptionsWithSources(sources, loadedSubscriptions);
      if (plan.toDeleteIds.length > 0 || plan.toUpdate.length > 0) {
        await Promise.all([
          ...plan.toDeleteIds.map((subId) => deleteSourceSubscription(subId)),
          ...plan.toUpdate.map((sub) => upsertSourceSubscription(sub)),
        ]);
      }
      const subscriptions = plan.keptSubscriptions;
      const realGroupCount = sources.filter(
        (s) => (s.groupName?.trim() || '默认分组') === (target.groupName?.trim() || '默认分组')
      ).length;
      set({ sources, subscriptions });
      return {
        ok: true,
        count: realGroupCount || result.syncedCount,
        skippedDuplicateCount: result.skippedDuplicateCount,
        failedNames: result.failedNames,
      };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : '订阅更新失败';
      const failedSub: SourceSubscription = {
        ...target,
        lastError: errMsg,
      };
      await upsertSourceSubscription(failedSub);
      const subscriptions = await listSourceSubscriptions();
      set({ subscriptions });
      return {
        ok: false,
        count: 0,
        skippedDuplicateCount: 0,
        failedNames: [],
        error: errMsg,
      };
    } finally {
      set((s) => ({
        syncingSubscriptionIds: s.syncingSubscriptionIds.filter((sid) => sid !== id),
      }));
    }
  },

  syncDueSubscriptions: async (forceAll = false) => {
    const targets = get().subscriptions.filter((sub) =>
      forceAll ? sub.enabled : isSubscriptionDue(sub)
    );
    if (targets.length === 0) {
      return { updatedCount: 0, failedCount: 0 };
    }
    // Always sync CN-direct Venera ahead of Official Venera so official repo skips overlapping CN-direct sources cleanly
    const deferredOfficial = targets.filter((sub) => sub.id === 'sub_builtin_venera_official');
    const primaryTargets = targets.filter((sub) => sub.id !== 'sub_builtin_venera_official');

    let updatedCount = 0;
    let failedCount = 0;

    const runBatch = async (batch: SourceSubscription[]) => {
      if (batch.length === 0) return;
      let cursor = 0;
      const worker = async () => {
        while (cursor < batch.length) {
          const sub = batch[cursor++];
          const res = await get().syncSubscription(sub.id);
          if (res.ok) updatedCount += 1;
          else failedCount += 1;
        }
      };
      const workers = Array.from({ length: Math.min(2, batch.length) }, () => worker());
      await Promise.all(workers);
    };

    await runBatch(primaryTargets);
    await runBatch(deferredOfficial);
    return { updatedCount, failedCount };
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

  removeRule: async (id) => {
    await deleteReplaceRule(id);
    set((s) => ({
      rules: s.rules.filter((item) => item.id !== id),
    }));
  },
}));
