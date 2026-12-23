import { Directory, File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';

const CHAPTERS_ROOT = 'easyread_chapters';
const memoryChapters = new Map<string, string>();

function chapterKey(bookId: string, chapterIndex: number): string {
  return `${bookId}::${chapterIndex}`;
}

function getBookChapterDir(bookId: string): Directory {
  return new Directory(Paths.document, CHAPTERS_ROOT, bookId);
}

/**
 * Persists a single chapter's plain text to disk so large TXT/EPUB files
 * never bloat SQLite or JS heap memory.
 */
export async function saveChapterContent(
  bookId: string,
  chapterIndex: number,
  content: string,
  revision?: string
): Promise<string> {
  const suffix = revision ? `.${revision}` : '';
  if (Platform.OS === 'web') {
    const key = chapterKey(bookId, chapterIndex) + suffix;
    memoryChapters.set(key, content);
    return key;
  }

  const dir = getBookChapterDir(bookId);
  if (!dir.exists) {
    dir.create({ intermediates: true, idempotent: true });
  }
  const file = new File(dir, `ch_${chapterIndex}${suffix}.txt`);
  await file.write(content);
  return file.uri;
}

export async function readChapterContent(
  bookId: string,
  chapterIndex: number,
  localPath?: string | null
): Promise<string> {
  if (Platform.OS === 'web') {
    return memoryChapters.get(localPath ?? chapterKey(bookId, chapterIndex)) ?? '';
  }

  try {
    const file = localPath
      ? new File(localPath)
      : new File(getBookChapterDir(bookId), `ch_${chapterIndex}.txt`);
    if (!file.exists) {
      return '';
    }
    return await file.text();
  } catch {
    return '';
  }
}

export function deleteChapterContent(localPath: string): void {
  if (Platform.OS === 'web') {
    memoryChapters.delete(localPath);
    return;
  }
  try {
    const file = new File(localPath);
    if (file.exists) file.delete();
  } catch {
    // The book's cache cleanup can remove the file later.
  }
}

export async function deleteBookChapterFiles(bookId: string): Promise<void> {
  if (Platform.OS === 'web') {
    for (const key of memoryChapters.keys()) {
      if (key.startsWith(`${bookId}::`)) {
        memoryChapters.delete(key);
      }
    }
    return;
  }

  try {
    const dir = getBookChapterDir(bookId);
    if (dir.exists) {
      dir.delete();
    }
  } catch {
    // Ignore cleanup errors for missing directories.
  }
}

export async function getBooksChapterCacheSizeBytes(bookIds: string[]): Promise<number> {
  if (bookIds.length === 0) return 0;
  if (Platform.OS === 'web') {
    const idSet = new Set(bookIds);
    let total = 0;
    for (const [key, val] of memoryChapters.entries()) {
      const bookId = key.split('::')[0];
      if (idSet.has(bookId)) {
        total += val.length * 2;
      }
    }
    return total;
  }

  let total = 0;
  for (const bookId of bookIds) {
    try {
      const dir = getBookChapterDir(bookId);
      if (dir.exists) {
        total += dir.size ?? 0;
      }
    } catch {
      // Ignore missing or unreadable book cache dirs.
    }
  }
  return total;
}

export async function getChapterCacheSizeBytes(): Promise<number> {
  if (Platform.OS === 'web') {
    let total = 0;
    for (const val of memoryChapters.values()) {
      total += val.length * 2;
    }
    return total;
  }

  try {
    const root = new Directory(Paths.document, CHAPTERS_ROOT);
    if (!root.exists) return 0;
    return root.size ?? 0;
  } catch {
    return 0;
  }
}

export async function clearAllChapterCache(): Promise<void> {
  if (Platform.OS === 'web') {
    memoryChapters.clear();
    return;
  }
  try {
    const root = new Directory(Paths.document, CHAPTERS_ROOT);
    if (root.exists) {
      root.delete();
    }
  } catch {
    // Ignore cleanup errors.
  }
}
