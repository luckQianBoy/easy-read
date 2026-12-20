import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';
import { Platform } from 'react-native';

import { pickCoverColor } from '@/constants/reader-themes';
import {
  extractBookTitleFromFilename,
  parseTxtToChapters,
} from '@/parsers/txtParser';
import type { Book } from '@/types/models';

export interface ImportedLocalBookResult {
  canceled: boolean;
  book?: Book;
  chapters?: { title: string; content: string }[];
  error?: string;
}

function formatFileSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return '本地 TXT';
  if (bytes < 1024 * 1024) {
    return `本地 TXT · ${(bytes / 1024).toFixed(0)}KB`;
  }
  return `本地 TXT · ${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}

/**
 * Opens iOS Files / system document picker to import a local .txt file,
 * reads its contents, splits chapters automatically, and prepares SQLite records.
 */
export async function pickAndParseLocalTxtBook(): Promise<ImportedLocalBookResult> {
  const result = await DocumentPicker.getDocumentAsync({
    type: ['text/plain', 'public.plain-text', '*/*'],
    copyToCacheDirectory: true,
    multiple: false,
  });

  if (result.canceled || !result.assets || result.assets.length === 0) {
    return { canceled: true };
  }

  const asset = result.assets[0];
  let rawText = '';

  try {
    if (Platform.OS === 'web') {
      if (asset.file) {
        rawText = await asset.file.text();
      } else {
        const res = await fetch(asset.uri);
        rawText = await res.text();
      }
    } else {
      const pickedFile = new File(asset.uri);
      rawText = await pickedFile.text();
    }
  } catch (err) {
    return {
      canceled: false,
      error: err instanceof Error ? err.message : '读取文件失败，请确认文件为 UTF-8 TXT 文本',
    };
  }

  const chapters = parseTxtToChapters(rawText);
  const title = extractBookTitleFromFilename(asset.name);
  const now = Date.now();
  const id = `local_${now}_${Math.random().toString(36).slice(2, 7)}`;

  const book: Book = {
    id,
    title,
    author: '本地导入',
    bookType: 'novel',
    origin: 'local',
    inShelf: true,
    sourceId: null,
    sourceName: formatFileSize(asset.size),
    bookUrl: null,
    coverUrl: null,
    coverColor: pickCoverColor(title),
    intro: `由本地文件 ${asset.name} 导入，共自动识别 ${chapters.length} 章。`,
    totalChapters: chapters.length,
    currentChapterIndex: 0,
    currentPageIndex: 0,
    latestChapterTitle: chapters[chapters.length - 1]?.title ?? '正文',
    unreadCount: 0,
    lastReadAt: now,
    createdAt: now,
  };

  return { canceled: false, book, chapters };
}
