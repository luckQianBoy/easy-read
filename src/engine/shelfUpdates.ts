import type { TocEntry } from '@/engine/legadoTypes';
import type { Chapter } from '@/types/models';

type SavedChapter = Pick<Chapter, 'title' | 'url'>;

/** Keep existing indexes intact, including when the source returns a rolling window. */
export function findAppendedChapters(saved: SavedChapter[], fetched: TocEntry[]): TocEntry[] | null {
  const latest = saved.at(-1);
  if (!latest?.url) return null;

  const savedUrls = new Map<string | null, number>();
  const fetchedUrls = new Map<string, number>();
  for (const { url } of saved) savedUrls.set(url, (savedUrls.get(url) ?? 0) + 1);
  for (const { url } of fetched) fetchedUrls.set(url, (fetchedUrls.get(url) ?? 0) + 1);

  const key = ({ title, url }: SavedChapter) =>
    JSON.stringify((savedUrls.get(url) ?? 0) > 1 || (fetchedUrls.get(url ?? '') ?? 0) > 1
      ? [url, title.trim()]
      : [url]);
  const latestKey = key(latest);
  const matchingIndexes = fetched.flatMap((entry, index) => key(entry) === latestKey ? [index] : []);
  if (matchingIndexes.length !== 1) return null;

  const known = new Set(saved.map(key));
  const appended = fetched.slice(matchingIndexes[0] + 1);
  // A known chapter after the anchor means the catalogue order changed or is reversed.
  if (appended.some((chapter) => !chapter.url || known.has(key(chapter)))) return null;
  return [...new Map(appended.map((chapter) => [key(chapter), chapter])).values()];
}

export function remapUnreadChapters(
  unreadIndexes: number[],
  previous: Chapter[],
  next: Chapter[]
): number[] {
  const unread = new Set(unreadIndexes);
  const key = ({ url, title }: SavedChapter) => JSON.stringify([url, title]);
  const unreadKeys = new Set(previous.filter((chapter) => unread.has(chapter.chapterIndex)).map(key));
  return next.filter((chapter) => unreadKeys.has(key(chapter))).map((chapter) => chapter.chapterIndex);
}
