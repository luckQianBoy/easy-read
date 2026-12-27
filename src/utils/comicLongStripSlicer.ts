import { ImageFormat, Skia } from '@shopify/react-native-skia';
import { Directory, File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';

import { shouldAutoSliceUltraTallImage } from '@/utils/comicLayout';

const SLICE_CACHE_DIR = 'easyread_comic_slices';
const MAX_SLICE_HEIGHT_PX = 2048;
const MAX_SLICE_CACHE_GROUPS = 40;

export interface ComicImageSlice {
  uri: string;
  width: number;
  height: number;
}

const memorySliceCache = new Map<string, ComicImageSlice[]>();
const inFlightSliceMap = new Map<string, Promise<ComicImageSlice[] | null>>();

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

function evictOldSlicesIfNeeded() {
  while (memorySliceCache.size > MAX_SLICE_CACHE_GROUPS) {
    const first = memorySliceCache.entries().next().value as
      | [string, ComicImageSlice[]]
      | undefined;
    if (!first) break;
    const [key, slices] = first;
    memorySliceCache.delete(key);
    for (const s of slices) {
      try {
        const f = new File(s.uri);
        if (f.exists) f.delete();
      } catch {
        // Ignore cleanup errors
      }
    }
  }
}

/**
 * Slices an ultra-tall Webtoon comic image (e.g. 800x12000) into crisp <=2048px vertical
 * JPEG segments on disk via Skia offscreen rendering, preventing mobile GPU texture
 * downsampling/blur while preserving exact original height for seamless 0px stitching.
 */
export async function sliceUltraTallComicImageToCache(
  imageUri: string,
  headers: Record<string, string>
): Promise<ComicImageSlice[] | null> {
  if (Platform.OS === 'web' || !imageUri) return null;

  const key = hashKey(imageUri);
  const cached = memorySliceCache.get(key);
  if (cached && cached.length > 0) {
    const allExist = cached.every((s) => {
      try {
        return new File(s.uri).exists;
      } catch {
        return false;
      }
    });
    if (allExist) return cached;
    memorySliceCache.delete(key);
  }

  const existing = inFlightSliceMap.get(key);
  if (existing) return existing;

  const task = (async (): Promise<ComicImageSlice[] | null> => {
    try {
      let bytes: Uint8Array;
      if (imageUri.startsWith('file://')) {
        const localFile = new File(imageUri);
        if (!localFile.exists) return null;
        bytes = await localFile.bytes();
      } else {
        const res = await fetch(imageUri, { headers });
        if (!res.ok) return null;
        const buf = await res.arrayBuffer();
        bytes = new Uint8Array(buf);
      }

      const skData = Skia.Data.fromBytes(bytes);
      const srcImg = Skia.Image.MakeImageFromEncoded(skData);
      if (!srcImg) return null;

      const w = srcImg.width();
      const h = srcImg.height();
      if (!shouldAutoSliceUltraTallImage(w, h)) {
        return null;
      }

      const sliceCount = Math.ceil(h / MAX_SLICE_HEIGHT_PX);
      const dir = new Directory(Paths.cache, SLICE_CACHE_DIR);
      if (!dir.exists) {
        dir.create({ intermediates: true, idempotent: true });
      }

      const results: ComicImageSlice[] = [];
      const paint = Skia.Paint();

      for (let i = 0; i < sliceCount; i++) {
        const srcY = i * MAX_SLICE_HEIGHT_PX;
        const sliceH = Math.min(MAX_SLICE_HEIGHT_PX, h - srcY);
        if (sliceH <= 0) break;

        const targetFile = new File(dir, `wt_${key}_${i}_${w}x${sliceH}.jpg`);
        if (targetFile.exists && targetFile.size > 256) {
          results.push({ uri: targetFile.uri, width: w, height: sliceH });
          continue;
        }

        const surface = Skia.Surface.MakeOffscreen(w, sliceH);
        if (!surface) return null;
        const canvas = surface.getCanvas();
        const srcRect = Skia.XYWHRect(0, srcY, w, sliceH);
        const dstRect = Skia.XYWHRect(0, 0, w, sliceH);
        canvas.drawImageRect(srcImg, srcRect, dstRect, paint);

        const snapshot = surface.makeImageSnapshot();
        const outBytes = snapshot.encodeToBytes(ImageFormat.JPEG, 92);
        if (!outBytes || outBytes.byteLength < 128) return null;

        await targetFile.write(outBytes);
        results.push({ uri: targetFile.uri, width: w, height: sliceH });
      }

      if (results.length <= 1) return null;
      memorySliceCache.set(key, results);
      evictOldSlicesIfNeeded();
      return results;
    } catch {
      return null;
    }
  })();

  inFlightSliceMap.set(key, task);
  try {
    return await task;
  } finally {
    inFlightSliceMap.delete(key);
  }
}
