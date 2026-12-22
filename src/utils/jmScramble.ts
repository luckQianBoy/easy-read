export const JM_ROWS_HASH_PREFIX = '#easyread_jm_rows=';

export interface JmStripCopyOp {
  srcY: number;
  dstY: number;
  stripHeight: number;
}

/**
 * Extracts the vertical slice count (`const num = N`) from JMComic's Venera `modifyImage` hook.
 */
export function extractJmScrambleRowsFromModifyScript(script: string | null | undefined): number {
  if (!script || typeof script !== 'string') return 0;
  const match = /\b(?:const|let|var)\s+num\s*=\s*(\d+)/.exec(script);
  if (!match) return 0;
  const num = Number(match[1]);
  return Number.isInteger(num) && num > 1 && num <= 64 ? num : 0;
}

export function attachJmScrambleTag(url: string, rows: number): string {
  if (!url || rows <= 1) return url;
  const clean = url.split(JM_ROWS_HASH_PREFIX)[0];
  return `${clean}${JM_ROWS_HASH_PREFIX}${rows}`;
}

export function parseJmScrambleTag(url: string): { cleanUrl: string; rows: number } {
  const idx = url.indexOf(JM_ROWS_HASH_PREFIX);
  if (idx === -1) return { cleanUrl: url, rows: 0 };
  const cleanUrl = url.slice(0, idx);
  const rows = Number(url.slice(idx + JM_ROWS_HASH_PREFIX.length));
  return {
    cleanUrl,
    rows: Number.isInteger(rows) && rows > 1 && rows <= 64 ? rows : 0,
  };
}

/**
 * Computes the exact vertical strip copy coordinates matching JMComic's `jm.js` descrambling algorithm:
 * the scrambled image is sliced into `rows` horizontal strips (last strip absorbs `height % rows`),
 * then stacked in reverse order from bottom strip to top strip.
 */
export function computeJmDescrambleStrips(imageHeight: number, rows: number): JmStripCopyOp[] {
  if (imageHeight <= 0 || rows <= 1) return [];
  const blockSize = Math.floor(imageHeight / rows);
  if (blockSize <= 0) return [];
  const remainder = imageHeight % rows;

  const blocks: { start: number; height: number }[] = [];
  for (let i = 0; i < rows; i++) {
    const start = i * blockSize;
    const height = blockSize + (i === rows - 1 ? remainder : 0);
    blocks.push({ start, height });
  }

  const ops: JmStripCopyOp[] = [];
  let dstY = 0;
  for (let i = blocks.length - 1; i >= 0; i--) {
    const b = blocks[i];
    ops.push({
      srcY: b.start,
      dstY,
      stripHeight: b.height,
    });
    dstY += b.height;
  }
  return ops;
}
