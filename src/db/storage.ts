import { Directory, File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';

import {
  relocateChapterStorageUri,
  relocateComicManifestUris,
} from '@/utils/storagePath';
import { getDesktopApi } from '@/utils/desktopBridge';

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
    const desktop = getDesktopApi();
    if (desktop) {
      await desktop.chapterWrite(bookId, key, content).catch(() => undefined);
    }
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

/**
 * Persists a single comic panel image inside the book's chapter cache folder so
 * disk size reporting and per-book cache cleanup include comic images automatically.
 */
export async function saveComicImageFile(
  bookId: string,
  chapterIndex: number,
  pageIndex: number,
  bytes: Uint8Array,
  ext = 'jpg'
): Promise<string> {
  if (Platform.OS === 'web') {
    return '';
  }
  const epDir = new Directory(getBookChapterDir(bookId), `comic_ch_${chapterIndex}`);
  if (!epDir.exists) {
    epDir.create({ intermediates: true, idempotent: true });
  }
  const cleanExt = ext.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'jpg';
  const fileName = `p_${String(pageIndex).padStart(4, '0')}.${cleanExt}`;
  const file = new File(epDir, fileName);
  await file.write(bytes);
  return file.uri;
}

export function copyLocalFileToComicCache(
  sourceUri: string,
  bookId: string,
  chapterIndex: number,
  pageIndex: number,
  ext = 'jpg'
): string {
  if (Platform.OS === 'web') {
    return sourceUri;
  }
  const epDir = new Directory(getBookChapterDir(bookId), `comic_ch_${chapterIndex}`);
  if (!epDir.exists) {
    epDir.create({ intermediates: true, idempotent: true });
  }
  const cleanExt = ext.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'jpg';
  const fileName = `p_${String(pageIndex).padStart(4, '0')}.${cleanExt}`;
  const dest = new File(epDir, fileName);
  if (dest.exists) {
    dest.delete();
  }
  const src = new File(sourceUri);
  src.copy(dest);
  return dest.uri;
}

export async function readChapterContent(
  bookId: string,
  chapterIndex: number,
  localPath?: string | null
): Promise<string> {
  if (Platform.OS === 'web') {
    const key = localPath ?? chapterKey(bookId, chapterIndex);
    const cached = memoryChapters.get(key);
    if (cached) return cached;
    const desktop = getDesktopApi();
    if (desktop) {
      const fromDisk = await desktop.chapterRead(bookId, key).catch(() => '');
      if (fromDisk) {
        memoryChapters.set(key, fromDisk);
        return fromDisk;
      }
    }
    return '';
  }

  const currentDocUri = Paths.document.uri;
  const candidates: File[] = [];
  const seenUris = new Set<string>();

  const pushCandidate = (file: File) => {
    if (!seenUris.has(file.uri)) {
      seenUris.add(file.uri);
      candidates.push(file);
    }
  };

  if (localPath) {
    // Prefer the path relocated into the CURRENT app Documents container first
    // (critical on iOS where re-signing / reinstalling rotates the container UUID).
    const relocated = relocateChapterStorageUri(localPath, currentDocUri);
    if (relocated) {
      try {
        pushCandidate(new File(relocated));
      } catch {
        // Ignore invalid URI
      }
    }
    try {
      pushCandidate(new File(localPath));
    } catch {
      // Ignore invalid URI
    }
  }
  pushCandidate(new File(getBookChapterDir(bookId), `ch_${chapterIndex}.txt`));

  for (const file of candidates) {
    try {
      if (file.exists) {
        const raw = await file.text();
        if (raw) {
          return relocateComicManifestUris(raw, currentDocUri);
        }
      }
    } catch {
      // Try next fallback path
    }
  }

  return '';
}

export function deleteChapterContent(localPath: string): void {
  if (Platform.OS === 'web') {
    memoryChapters.delete(localPath);
    return;
  }
  const relocated = relocateChapterStorageUri(localPath, Paths.document.uri);
  for (const uri of new Set([relocated, localPath].filter(Boolean) as string[])) {
    try {
      const file = new File(uri);
      if (file.exists) file.delete();
    } catch {
      // The book's cache cleanup can remove the file later.
    }
  }
}

export async function deleteBookChapterFiles(bookId: string): Promise<void> {
  if (Platform.OS === 'web') {
    for (const key of memoryChapters.keys()) {
      if (key.startsWith(`${bookId}::`)) {
        memoryChapters.delete(key);
      }
    }
    const desktop = getDesktopApi();
    if (desktop) {
      await desktop.chapterDeleteBook(bookId).catch(() => undefined);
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
    const desktop = getDesktopApi();
    if (desktop) {
      return desktop.chapterSize(bookIds).catch(() => 0);
    }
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
    const desktop = getDesktopApi();
    if (desktop) {
      return desktop.chapterSize().catch(() => 0);
    }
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
    const desktop = getDesktopApi();
    if (desktop) {
      await desktop.chapterClearAll().catch(() => undefined);
    }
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
