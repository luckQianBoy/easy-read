import { ImageFormat, Skia } from '@shopify/react-native-skia';
import { Directory, File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';

import { computeJmDescrambleStrips, parseJmScrambleTag } from '@/utils/jmScramble';

export {
  attachJmScrambleTag,
  computeJmDescrambleStrips,
  extractJmScrambleRowsFromModifyScript,
  JM_ROWS_HASH_PREFIX,
  type JmStripCopyOp,
  parseJmScrambleTag,
} from '@/utils/jmScramble';

const DESCRAMBLE_CACHE_DIR = 'easyread_comic_descramble';
const MAX_DESCRAMBLE_CACHE_ENTRIES = 120;

const memoryCache = new Map<string, string>();
const inFlightMap = new Map<string, Promise<string>>();

function hashKey(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ c, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(36)}_${(h2 >>> 0).toString(36)}`;
}

function evictOldCacheIfNeeded() {
  while (memoryCache.size > MAX_DESCRAMBLE_CACHE_ENTRIES) {
    const first = memoryCache.entries().next().value as [string, string] | undefined;
    if (!first) break;
    const [k, uri] = first;
    memoryCache.delete(k);
    try {
      const f = new File(uri);
      if (f.exists) f.delete();
    } catch {
      // Ignore cleanup errors
    }
  }
}

/**
 * Fetches a JMComic scrambled image, reconstructs the vertical strips via Skia offscreen
 * rendering, caches the clean JPEG on disk, and returns a local `file://` URI.
 */
export async function descrambleComicImageToCache(
  taggedUrl: string,
  headers: Record<string, string>
): Promise<string> {
  const { cleanUrl, rows } = parseJmScrambleTag(taggedUrl);
  if (rows <= 1 || Platform.OS === 'web') {
    return cleanUrl;
  }

  const key = hashKey(`${cleanUrl}|${rows}`);
  const cached = memoryCache.get(key);
  if (cached) {
    try {
      const f = new File(cached);
      if (f.exists) return cached;
    } catch {
      // Fall through to re-generate
    }
    memoryCache.delete(key);
  }

  const existing = inFlightMap.get(key);
  if (existing) return existing;

  const task = (async (): Promise<string> => {
    const dir = new Directory(Paths.cache, DESCRAMBLE_CACHE_DIR);
    if (!dir.exists) {
      dir.create({ intermediates: true, idempotent: true });
    }
    const targetFile = new File(dir, `jm_${key}.jpg`);
    if (targetFile.exists && targetFile.size > 512) {
      memoryCache.set(key, targetFile.uri);
      return targetFile.uri;
    }

    const res = await fetch(cleanUrl, { headers });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const buf = await res.arrayBuffer();
    const bytes = new Uint8Array(buf);
    const skData = Skia.Data.fromBytes(bytes);
    const srcImg = Skia.Image.MakeImageFromEncoded(skData);
    if (!srcImg) {
      return cleanUrl;
    }

    const w = srcImg.width();
    const h = srcImg.height();
    const ops = computeJmDescrambleStrips(h, rows);
    if (w <= 0 || h <= 0 || ops.length === 0) {
      return cleanUrl;
    }

    const surface = Skia.Surface.MakeOffscreen(w, h);
    if (!surface) {
      return cleanUrl;
    }

    const canvas = surface.getCanvas();
    const paint = Skia.Paint();
    for (const op of ops) {
      const srcRect = Skia.XYWHRect(0, op.srcY, w, op.stripHeight);
      const dstRect = Skia.XYWHRect(0, op.dstY, w, op.stripHeight);
      canvas.drawImageRect(srcImg, srcRect, dstRect, paint);
    }

    const snapshot = surface.makeImageSnapshot();
    const outBytes = snapshot.encodeToBytes(ImageFormat.JPEG, 92);
    if (!outBytes || outBytes.byteLength < 256) {
      return cleanUrl;
    }

    await targetFile.write(outBytes);
    memoryCache.set(key, targetFile.uri);
    evictOldCacheIfNeeded();
    return targetFile.uri;
  })();

  inFlightMap.set(key, task);
  try {
    return await task;
  } finally {
    inFlightMap.delete(key);
  }
}
