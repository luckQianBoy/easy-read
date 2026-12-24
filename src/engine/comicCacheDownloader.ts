import { Platform } from 'react-native';

import { copyLocalFileToComicCache, saveComicImageFile } from '@/db/storage';
import {
  cleanBaseUrl,
  mergeHeadersCaseInsensitive,
  parseSourceHeaders,
} from '@/engine/httpClient';
import { DEFAULT_USER_AGENT } from '@/engine/jsRunner';
import {
  parseComicImageHeaders,
  parseComicImages,
  parseRawLegadoSource,
  serializeComicImages,
} from '@/engine/sourceRunner';
import type { BookSourceRecord } from '@/types/models';
import { parseJmScrambleTag } from '@/utils/jmScramble';

export function isComicContentFullyOffline(content: string): boolean {
  const urls = parseComicImages(content);
  if (urls.length === 0) return false;
  return urls.every((u) => u.startsWith('file://'));
}

function inferImageExtension(url: string, contentType?: string | null): string {
  const ct = (contentType || '').toLowerCase();
  if (ct.includes('webp')) return 'webp';
  if (ct.includes('png')) return 'png';
  if (ct.includes('gif')) return 'gif';
  if (ct.includes('avif')) return 'avif';
  if (ct.includes('jpeg') || ct.includes('jpg')) return 'jpg';

  const clean = url.split(/[?#]/)[0].toLowerCase();
  if (clean.endsWith('.webp')) return 'webp';
  if (clean.endsWith('.png')) return 'png';
  if (clean.endsWith('.gif')) return 'gif';
  return 'jpg';
}

function buildComicDownloadHeaders(
  rawContent: string,
  sourceRecord: BookSourceRecord | null,
  chapterUrl?: string | null
): Record<string, string> {
  const chapterHeaders = parseComicImageHeaders(rawContent);
  let sourceLvl: Record<string, string> | undefined;
  if (sourceRecord) {
    const rawSource = parseRawLegadoSource(sourceRecord);
    if (rawSource?.header) {
      sourceLvl = parseSourceHeaders(rawSource.header, cleanBaseUrl(sourceRecord.url));
    }
  }
  const merged =
    sourceLvl && chapterHeaders
      ? mergeHeadersCaseInsensitive(sourceLvl, chapterHeaders)
      : (chapterHeaders ?? sourceLvl ?? {});

  const cleanSourceUrl = sourceRecord?.url ? cleanBaseUrl(sourceRecord.url) : '';
  const isHttpChap = Boolean(chapterUrl && /^https?:\/\//i.test(chapterUrl));
  const isHttpSource =
    /^https?:\/\//i.test(cleanSourceUrl) &&
    !/cdn\.jsdelivr\.net|raw\.githubusercontent\.com|github\.com/i.test(cleanSourceUrl);
  const referer =
    isHttpSource && (!isHttpChap || /\/\/api\.|\/api\//i.test(chapterUrl || ''))
      ? cleanSourceUrl
      : isHttpChap
        ? (chapterUrl as string)
        : isHttpSource
          ? cleanSourceUrl
          : '';

  const base: Record<string, string> = {
    'User-Agent': DEFAULT_USER_AGENT,
    ...(referer ? { Referer: referer } : {}),
  };
  return mergeHeadersCaseInsensitive(base, merged);
}

/**
 * Downloads every panel image of a comic episode to local disk (descrambling JMComic
 * scrambled images into ready-to-render JPEGs) and returns a serialized offline manifest.
 */
export async function downloadComicEpisodeImages(params: {
  bookId: string;
  chapterIndex: number;
  rawContent: string;
  sourceRecord: BookSourceRecord | null;
  chapterUrl?: string | null;
  isCancelled?: () => boolean;
  onImageProgress?: (done: number, total: number) => void;
}): Promise<{ serialized: string; imageCount: number; failedCount: number }> {
  const {
    bookId,
    chapterIndex,
    rawContent,
    sourceRecord,
    chapterUrl,
    isCancelled,
    onImageProgress,
  } = params;

  const urls = parseComicImages(rawContent);
  if (urls.length === 0) {
    return { serialized: rawContent, imageCount: 0, failedCount: 0 };
  }
  if (Platform.OS === 'web' || urls.every((u) => u.startsWith('file://'))) {
    return { serialized: rawContent, imageCount: urls.length, failedCount: 0 };
  }

  const headers = buildComicDownloadHeaders(rawContent, sourceRecord, chapterUrl);
  const localUrls = new Array<string>(urls.length);
  let cursor = 0;
  let done = 0;
  let failedCount = 0;

  const downloadOne = async (idx: number): Promise<void> => {
    const rawUrl = urls[idx];
    if (rawUrl.startsWith('file://')) {
      localUrls[idx] = rawUrl;
      return;
    }

    const { cleanUrl, rows } = parseJmScrambleTag(rawUrl);
    if (rows > 1) {
      const { descrambleComicImageToCache } = await import('@/utils/comicImageDescrambler');
      const descrambledCacheUri = await descrambleComicImageToCache(rawUrl, headers);
      if (descrambledCacheUri.startsWith('file://')) {
        const persisted = copyLocalFileToComicCache(
          descrambledCacheUri,
          bookId,
          chapterIndex,
          idx,
          'jpg'
        );
        localUrls[idx] = persisted;
        return;
      }
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 16_000);
    try {
      const res = await fetch(cleanUrl, { headers, signal: controller.signal });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const buf = await res.arrayBuffer();
      if (buf.byteLength < 64) {
        throw new Error('Empty comic image');
      }
      const ext = inferImageExtension(cleanUrl, res.headers.get('content-type'));
      const savedUri = await saveComicImageFile(
        bookId,
        chapterIndex,
        idx,
        new Uint8Array(buf),
        ext
      );
      localUrls[idx] = savedUri || rawUrl;
    } finally {
      clearTimeout(timer);
    }
  };

  const worker = async () => {
    while (!isCancelled?.()) {
      const idx = cursor++;
      if (idx >= urls.length) break;
      try {
        await downloadOne(idx);
      } catch {
        // Retry once before giving up on a single image
        try {
          await downloadOne(idx);
        } catch {
          failedCount += 1;
          localUrls[idx] = urls[idx];
        }
      } finally {
        done += 1;
        onImageProgress?.(done, urls.length);
      }
    }
  };

  const workerCount = Math.min(3, urls.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  const finalUrls = localUrls.map((u, i) => u || urls[i]);
  const localizedCount = finalUrls.filter((u) => u.startsWith('file://')).length;
  const serialized = serializeComicImages(
    finalUrls,
    failedCount > 0 ? parseComicImageHeaders(rawContent) : undefined
  );

  return {
    serialized,
    imageCount: localizedCount,
    failedCount,
  };
}
