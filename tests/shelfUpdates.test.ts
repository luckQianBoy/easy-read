import { describe, expect, it, vi } from 'vitest';

import {
  appendShelfBookChapters,
  getBookById,
  getChaptersByBookId,
  insertOnlineBookWithToc,
  listBooks,
  listReadingHistory,
  markChapterCached,
  recordBookOpened,
  updateBookProgress,
} from '@/db/database';
import { saveChapterContent } from '@/db/storage';
import { ensureChapterCached } from '@/engine/chapterCacheManager';
import { findSourceSwitchChapterIndex } from '@/engine/chapterMatcher';
import { findAppendedChapters } from '@/engine/shelfUpdates';
import { fetchChapterContent } from '@/engine/sourceRunner';
import type { Book, BookSourceRecord } from '@/types/models';

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }));
vi.mock('expo-sqlite', () => ({}));
vi.mock('expo-file-system', () => ({}));
vi.mock('@/engine/sourceRunner', () => ({ fetchChapterContent: vi.fn() }));

function entry(number: number) {
  return { title: `第 ${number} 章`, url: `https://example.com/chapter/${number}` };
}

function book(id: string, lastReadAt: number): Book {
  return {
    id,
    title: id,
    author: '',
    bookType: 'novel',
    origin: 'online',
    inShelf: true,
    sourceId: 'source',
    sourceName: '示例书源',
    bookUrl: `https://example.com/book/${id}`,
    coverUrl: null,
    coverColor: '#38555A',
    intro: '',
    totalChapters: 2,
    currentChapterIndex: 1,
    currentPageIndex: 6,
    latestChapterTitle: entry(2).title,
    unreadCount: 0,
    lastReadAt,
    createdAt: lastReadAt,
  };
}

describe('shelf chapter updates', () => {
  it('detects chapters at the end of complete and rolling directories', () => {
    const saved = [entry(1), entry(2)];
    expect(findAppendedChapters(saved, [...saved, entry(3)])).toEqual([entry(3)]);
    expect(findAppendedChapters(saved, [entry(2), entry(3), entry(4)])).toEqual([entry(3), entry(4)]);
    expect(findAppendedChapters(saved, [entry(2)])).toEqual([]);
    expect(findAppendedChapters(saved, [entry(3)])).toBeNull();
    expect(findAppendedChapters(saved, [entry(3), entry(2), entry(1)])).toBeNull();
  });

  it('distinguishes chapters that share one URL', () => {
    const shared = [1, 2, 3].map((number) => ({ ...entry(number), url: 'https://example.com/book/shared' }));
    expect(findAppendedChapters(shared.slice(0, 2), shared)).toEqual([shared[2]]);
  });

  it('preserves shelf order, progress and existing chapters while tracking updates individually', async () => {
    const older = book('older', 1);
    const newer = book('newer', 2);
    const initialToc = [entry(1), entry(2)];
    const nextToc = [...initialToc, entry(3), entry(4)];
    await insertOnlineBookWithToc(older, initialToc);
    await insertOnlineBookWithToc(newer, initialToc);
    const oldChapters = await getChaptersByBookId(older.id);

    await expect(appendShelfBookChapters(older, nextToc)).resolves.toMatchObject({
      currentChapterIndex: 1,
      currentPageIndex: 6,
      lastReadAt: 1,
      totalChapters: 4,
      unreadCount: 2,
      unreadChapterIndexes: [2, 3],
    });
    await expect(appendShelfBookChapters(older, nextToc)).resolves.toBeNull();
    await expect(appendShelfBookChapters({ ...older, sourceId: 'stale' }, nextToc)).resolves.toBeNull();
    expect((await getChaptersByBookId(older.id)).slice(0, 2)).toEqual(oldChapters);

    await updateBookProgress(older.id, 1, 6, true);
    expect((await listBooks())[1].unreadChapterIndexes).toEqual([2, 3]);
    await recordBookOpened(older.id, true);
    await expect(updateBookProgress(older.id, 3, 0, true)).resolves.toMatchObject({
      currentChapterIndex: 3,
      unreadChapterIndexes: [2],
      unreadCount: 1,
      lastReadAt: 1,
    });
    await expect(updateBookProgress(older.id, 3, 1, true)).resolves.toMatchObject({ unreadCount: 1 });
    expect((await listBooks()).map(({ id }) => id)).toEqual([newer.id, older.id]);
    expect((await listReadingHistory())[0].currentChapterIndex).toBe(3);
    await expect(updateBookProgress(older.id, 2, 0, true)).resolves.toMatchObject({ unreadCount: 0 });
    expect((await listBooks()).map(({ id }) => id)).toEqual([newer.id, older.id]);
  });
});

describe('reopening a novel after correcting its online catalog order', () => {
  it('opens at the beginning and does not load the old last chapter cache from index zero', async () => {
    const novel = { ...book('corrected-catalog', 1), currentChapterIndex: 0, currentPageIndex: 3 };
    const toc = [entry(1), entry(2)];
    await insertOnlineBookWithToc(novel, [...toc].reverse());
    const previous = await getChaptersByBookId(novel.id);
    const lastPath = await saveChapterContent(novel.id, 0, '最后一章正文');
    await markChapterCached(previous[0], 'source', lastPath, 6);

    const source: BookSourceRecord = {
      id: 'source', name: '示例书源', url: 'https://example.com', groupName: '', bookType: 'novel',
      enabled: true, latencyMs: null, ruleSummary: '', rawJson: '{}', updatedAt: 0,
    };
    vi.mocked(fetchChapterContent).mockResolvedValueOnce('第一章正文');
    await insertOnlineBookWithToc(novel, toc);

    const [first, last] = await getChaptersByBookId(novel.id);
    await expect(getBookById(novel.id)).resolves.toMatchObject({ currentChapterIndex: 0, currentPageIndex: 0 });
    await expect(markChapterCached(previous[0], 'source', lastPath, 6)).resolves.toBe(false);
    await expect(ensureChapterCached(novel.id, first, source)).resolves.toBe('第一章正文');
    await expect(ensureChapterCached(novel.id, last, source)).resolves.toBe('最后一章正文');

    expect(findSourceSwitchChapterIndex(previous, 0, toc, novel.latestChapterTitle)).toBe(0);
  });

  it('keeps the chapter and page of a novel the reader had already progressed in', async () => {
    const novel = { ...book('catalog-progress', 1), currentChapterIndex: 1 };
    const toc = [entry(1), entry(2), entry(3), entry(4)];
    await insertOnlineBookWithToc(novel, [...toc].reverse());
    await insertOnlineBookWithToc(novel, toc);
    await expect(getBookById(novel.id)).resolves.toMatchObject({ currentChapterIndex: 2, currentPageIndex: 6 });

    const chapters = await getChaptersByBookId(novel.id);
    expect(findSourceSwitchChapterIndex(chapters, 2, toc.slice(0, 2), novel.latestChapterTitle)).toBe(0);
    expect(findSourceSwitchChapterIndex(chapters, 2, toc.slice(1, 3), novel.latestChapterTitle)).toBe(1);
  });
});
