import { describe, expect, it, vi } from 'vitest';

import {
  appendShelfBookChapters,
  getChaptersByBookId,
  insertOnlineBookWithToc,
  listBooks,
  listReadingHistory,
  recordBookOpened,
  updateBookProgress,
} from '@/db/database';
import { findAppendedChapters } from '@/engine/shelfUpdates';
import type { Book } from '@/types/models';

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }));
vi.mock('expo-sqlite', () => ({}));
vi.mock('@/db/storage', () => ({}));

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
