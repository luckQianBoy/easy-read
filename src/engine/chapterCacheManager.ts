import { markChapterCached } from '@/db/database';
import { readChapterContent, saveChapterContent } from '@/db/storage';
import {
  type BookCacheMode,
  buildCacheOrder,
  PREFETCH_AHEAD_CHAPTERS,
} from '@/engine/chapterCachePlanner';
import { fetchChapterContent } from '@/engine/sourceRunner';
import type { BookSourceRecord, Chapter } from '@/types/models';

export { type BookCacheMode, buildCacheOrder, PREFETCH_AHEAD_CHAPTERS };

export interface BookCacheProgress {
  bookId: string;
  mode: BookCacheMode;
  status: 'running' | 'done' | 'cancelled';
  total: number;
  completed: number;
  succeeded: number;
  failed: number;
}

export interface ChapterCachedEvent {
  bookId: string;
  chapterIndex: number;
  localPath: string;
  wordCount: number;
}

type ProgressListener = (progress: BookCacheProgress) => void;
type ChapterCachedListener = (event: ChapterCachedEvent) => void;

interface ActiveTaskState {
  id: number;
  cancelled: boolean;
  progress: BookCacheProgress;
}

const inFlightFetches = new Map<string, Promise<{ content: string; localPath: string }>>();
const activeTasks = new Map<string, ActiveTaskState>();
const progressListeners = new Map<string, Set<ProgressListener>>();
const chapterCachedListeners = new Map<string, Set<ChapterCachedListener>>();
let nextTaskId = 1;

function emitProgress(progress: BookCacheProgress) {
  const listeners = progressListeners.get(progress.bookId);
  if (!listeners) return;
  const snapshot = { ...progress };
  for (const fn of listeners) {
    fn(snapshot);
  }
}

function emitChapterCached(event: ChapterCachedEvent) {
  const listeners = chapterCachedListeners.get(event.bookId);
  if (!listeners) return;
  for (const fn of listeners) {
    fn(event);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Loads a chapter from local disk cache if present, or fetches it from the online
 * source with per-chapter in-flight request deduplication (so prefetch, active reading,
 * and full-book caching never issue duplicate network requests for the same chapter).
 */
export async function ensureChapterCached(
  bookId: string,
  chapter: Chapter,
  sourceRecord: BookSourceRecord | null,
  options: { retryOnce?: boolean } = {}
): Promise<string> {
  const existing = await readChapterContent(bookId, chapter.chapterIndex, chapter.localPath);
  if (existing) {
    if (!chapter.isCached) {
      const fallbackPath = chapter.localPath ?? '';
      await markChapterCached(bookId, chapter.chapterIndex, fallbackPath, existing.length);
      emitChapterCached({
        bookId,
        chapterIndex: chapter.chapterIndex,
        localPath: fallbackPath,
        wordCount: existing.length,
      });
    }
    return existing;
  }

  if (!chapter.url || !sourceRecord) {
    return '';
  }

  const flightKey = `${bookId}:${sourceRecord.id}:${chapter.chapterIndex}`;
  const pending = inFlightFetches.get(flightKey);
  if (pending) {
    const res = await pending;
    return res.content;
  }

  const runFetch = async (): Promise<{ content: string; localPath: string }> => {
    let fetched = '';
    try {
      fetched = await fetchChapterContent(sourceRecord, chapter.url!);
    } catch (err) {
      if (!options.retryOnce) throw err;
      await sleep(350);
      fetched = await fetchChapterContent(sourceRecord, chapter.url!);
    }

    const localPath = await saveChapterContent(bookId, chapter.chapterIndex, fetched);
    await markChapterCached(bookId, chapter.chapterIndex, localPath, fetched.length);
    emitChapterCached({
      bookId,
      chapterIndex: chapter.chapterIndex,
      localPath,
      wordCount: fetched.length,
    });
    return { content: fetched, localPath };
  };

  const promise = runFetch().finally(() => {
    inFlightFetches.delete(flightKey);
  });
  inFlightFetches.set(flightKey, promise);

  const res = await promise;
  return res.content;
}

export function getBookCacheTask(bookId: string): BookCacheProgress | null {
  const state = activeTasks.get(bookId);
  return state ? { ...state.progress } : null;
}

export function cancelBookCacheTask(bookId: string): void {
  const state = activeTasks.get(bookId);
  if (!state) return;
  state.cancelled = true;
  if (state.progress.status === 'running') {
    state.progress = { ...state.progress, status: 'cancelled' };
    emitProgress(state.progress);
  }
}

export function clearBookCacheTaskState(bookId: string): void {
  cancelBookCacheTask(bookId);
  activeTasks.delete(bookId);
}

export function cancelAllBookCacheTasks(): void {
  for (const bookId of Array.from(activeTasks.keys())) {
    cancelBookCacheTask(bookId);
    activeTasks.delete(bookId);
  }
}

export function startBookCacheTask(params: {
  bookId: string;
  chapters: Chapter[];
  sourceRecord: BookSourceRecord;
  startIndex: number;
  mode: BookCacheMode;
  concurrency?: number;
}): BookCacheProgress {
  const { bookId, chapters, sourceRecord, startIndex, mode, concurrency = 4 } = params;

  // Cancel any existing batch task for this book before starting a new one
  const prev = activeTasks.get(bookId);
  if (prev) {
    prev.cancelled = true;
  }

  const queue = buildCacheOrder(chapters, startIndex, mode);
  const taskId = nextTaskId++;

  if (queue.length === 0) {
    const doneProgress: BookCacheProgress = {
      bookId,
      mode,
      status: 'done',
      total: 0,
      completed: 0,
      succeeded: 0,
      failed: 0,
    };
    activeTasks.set(bookId, { id: taskId, cancelled: false, progress: doneProgress });
    emitProgress(doneProgress);
    return doneProgress;
  }

  const state: ActiveTaskState = {
    id: taskId,
    cancelled: false,
    progress: {
      bookId,
      mode,
      status: 'running',
      total: queue.length,
      completed: 0,
      succeeded: 0,
      failed: 0,
    },
  };
  activeTasks.set(bookId, state);
  emitProgress(state.progress);

  let cursor = 0;
  const workerCount = Math.max(1, Math.min(concurrency, queue.length));

  const runWorker = async () => {
    while (!state.cancelled) {
      const idx = cursor++;
      if (idx >= queue.length) break;
      const ch = queue[idx];
      try {
        const text = await ensureChapterCached(bookId, ch, sourceRecord, { retryOnce: true });
        if (state.cancelled) break;
        state.progress = {
          ...state.progress,
          completed: state.progress.completed + 1,
          succeeded: state.progress.succeeded + (text ? 1 : 0),
          failed: state.progress.failed + (text ? 0 : 1),
        };
      } catch {
        if (state.cancelled) break;
        state.progress = {
          ...state.progress,
          completed: state.progress.completed + 1,
          failed: state.progress.failed + 1,
        };
      }
      emitProgress(state.progress);
    }
  };

  void Promise.all(Array.from({ length: workerCount }, () => runWorker())).then(() => {
    const current = activeTasks.get(bookId);
    if (!current || current.id !== taskId) return;
    if (!current.cancelled && current.progress.status === 'running') {
      current.progress = { ...current.progress, status: 'done' };
      emitProgress(current.progress);
    }
  });

  return { ...state.progress };
}

export function subscribeBookCache(
  bookId: string,
  handlers: {
    onProgress?: ProgressListener;
    onChapterCached?: ChapterCachedListener;
  }
): () => void {
  if (handlers.onProgress) {
    let set = progressListeners.get(bookId);
    if (!set) {
      set = new Set();
      progressListeners.set(bookId, set);
    }
    set.add(handlers.onProgress);
  }
  if (handlers.onChapterCached) {
    let set = chapterCachedListeners.get(bookId);
    if (!set) {
      set = new Set();
      chapterCachedListeners.set(bookId, set);
    }
    set.add(handlers.onChapterCached);
  }

  return () => {
    if (handlers.onProgress) {
      const set = progressListeners.get(bookId);
      set?.delete(handlers.onProgress);
      if (set && set.size === 0) progressListeners.delete(bookId);
    }
    if (handlers.onChapterCached) {
      const set = chapterCachedListeners.get(bookId);
      set?.delete(handlers.onChapterCached);
      if (set && set.size === 0) chapterCachedListeners.delete(bookId);
    }
  };
}
