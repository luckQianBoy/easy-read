export interface PaginationMetrics {
  width: number;
  height: number;
  fontSize: number;
  lineHeight: number;
  horizontalPadding: number;
  /** Real native CoreText lines per paragraph (from `<Text onTextLayout>`). */
  measuredParagraphs?: string[][] | null;
}

export interface PageBlock {
  text: string;
  isContinued: boolean;
  isSplitEnd: boolean;
  /** Source paragraph index inside `splitParagraphs(content)` (-1 for synthetic placeholder) */
  paraIndex: number;
  /** Inclusive UTF-16 offset inside the unindented source paragraph */
  paraStartOffset: number;
  /** Exclusive UTF-16 offset inside the unindented source paragraph */
  paraEndOffset: number;
}

export interface ReaderPage {
  pageIndex: number;
  isFirstPageOfChapter: boolean;
  chapterTitle: string;
  /** Paragraph-level blocks rendered by native CoreText with true `textAlign: 'justify'`. */
  blocks: PageBlock[];
  /** Computed inter-paragraph gap (px) so every full page aligns to the exact same bottom baseline. */
  paraGapPx: number;
  /** Line-level fallback kept for native Swift module & tests. */
  lines: string[];
}

export interface TtsSegment {
  /** Clean spoken text passed to Speech.speak() */
  text: string;
  /** True if this segment represents the chapter title on page 0 */
  isTitle: boolean;
  /** Target block index inside `page.blocks` (-1 when `isTitle` is true or off-page) */
  blockIndex: number;
  /** Inclusive UTF-16 start offset inside `page.blocks[blockIndex].text` */
  startOffset: number;
  /** Exclusive UTF-16 end offset inside `page.blocks[blockIndex].text` */
  endOffset: number;
  /** Optional source paragraph index inside `splitParagraphs(content)` (-1 for title) */
  paraIndex?: number;
  /** Optional inclusive UTF-16 start offset inside the unindented source paragraph */
  paraStartOffset?: number;
  /** Optional exclusive UTF-16 end offset inside the unindented source paragraph */
  paraEndOffset?: number;
}

export interface ChapterTtsSegment {
  /** Clean spoken text (complete semantic paragraph or sentence group, never split mid-word) */
  text: string;
  /** True if this segment represents the chapter title */
  isTitle: boolean;
  /** Source paragraph index inside `splitParagraphs(content)` (-1 when `isTitle` is true) */
  paraIndex: number;
  /** Inclusive UTF-16 start offset inside the unindented source paragraph */
  paraStartOffset: number;
  /** Exclusive UTF-16 end offset inside the unindented source paragraph */
  paraEndOffset: number;
}

const NO_LINE_START_CHARS = new Set([
  '，', '。', '、', '！', '？', '；', '：', '”', '’', '）', '》', '】', '」', '』',
  ',', '.', '!', '?', ';', ':', ')', ']', '}', '…', '—',
]);

const NARROW_CJK_PUNCT = new Set([
  '‘', '’', '“', '”', '（', '）', '《', '》', '【', '】', '「', '」',
]);

const REGULAR_CJK_PUNCT = new Set([
  '，', '。', '、', '！', '？', '；', '：',
]);

export function splitParagraphs(content: string): string[] {
  return content
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean);
}

/**
 * Extracts clean speech text for a single paginated reader page.
 * Includes the chapter title only on the first page of a chapter.
 */
export function getPageSpeechText(page: ReaderPage | null | undefined): string {
  if (!page) return '';
  const body = page.blocks
    .map((b) => b.text.replace(/^[\u3000\s]+/, '').trim())
    .filter((t) => t.length > 0 && t !== '（本章暂无内容）')
    .join('\n');
  if (page.isFirstPageOfChapter && page.chapterTitle.trim()) {
    return body ? `${page.chapterTitle.trim()}。\n${body}` : page.chapterTitle.trim();
  }
  return body;
}

const SENTENCE_END_RE = /(?:[。！？!?；;…]+|\.{3,})(?:[”’」』】）》"'）])*/g;
const SOFT_CLAUSE_RE = /[，,、：:]+(?:[”’」』】）》"'）])*/g;
const MAX_SOFT_SENTENCE_LEN = 88;
const IDEAL_CHAPTER_TTS_MAX_LEN = 96;
const SOFT_CHAPTER_TTS_MERGE_MAX_LEN = 118;
const MIN_TAIL_CHUNK_LEN = 18;
const HARD_CLAUSE_TTS_MAX_LEN = 108;
const HARD_UNPUNCTUATED_TTS_MAX_LEN = 136;

function trimSpan(raw: string, rangeStart: number, rangeEnd: number): { start: number; end: number } | null {
  let s = rangeStart;
  let e = rangeEnd;
  while (s < e && (raw[s] === '\u3000' || /\s/.test(raw[s]))) s++;
  while (e > s && (raw[e - 1] === '\u3000' || /\s/.test(raw[e - 1]))) e--;
  if (e <= s) return null;
  return { start: s, end: e };
}

function splitLongSpanIntoRanges(
  raw: string,
  spanStart: number,
  spanEnd: number,
  maxLen: number
): { start: number; end: number }[] {
  const trimmed = trimSpan(raw, spanStart, spanEnd);
  if (!trimmed) return [];
  if (trimmed.end - trimmed.start <= maxLen) {
    return [trimmed];
  }

  const sub = raw.slice(trimmed.start, trimmed.end);
  SOFT_CLAUSE_RE.lastIndex = 0;
  const cuts: number[] = [];
  let m: RegExpExecArray | null;
  while ((m = SOFT_CLAUSE_RE.exec(sub)) !== null) {
    cuts.push(trimmed.start + m.index + m[0].length);
  }

  const out: { start: number; end: number }[] = [];
  if (cuts.length === 0) {
    // Only split unpunctuated walls of text if extraordinarily long
    if (trimmed.end - trimmed.start <= HARD_UNPUNCTUATED_TTS_MAX_LEN) {
      return [trimmed];
    }
    let cursor = trimmed.start;
    while (cursor < trimmed.end) {
      const nextEnd = Math.min(trimmed.end, cursor + maxLen);
      const piece = trimSpan(raw, cursor, nextEnd);
      if (piece) out.push(piece);
      cursor = nextEnd;
    }
    return out;
  }

  let chunkStart = trimmed.start;
  let lastValidCut = -1;
  for (const cut of cuts) {
    if (cut - chunkStart >= maxLen && lastValidCut > chunkStart) {
      const piece = trimSpan(raw, chunkStart, lastValidCut);
      if (piece) out.push(piece);
      chunkStart = lastValidCut;
    }
    lastValidCut = cut;
    if (cut - chunkStart >= maxLen) {
      const piece = trimSpan(raw, chunkStart, cut);
      if (piece) out.push(piece);
      chunkStart = cut;
      lastValidCut = -1;
    }
  }
  if (chunkStart < trimmed.end) {
    const piece = trimSpan(raw, chunkStart, trimmed.end);
    if (piece) out.push(piece);
  }
  return out;
}

/**
 * Splits a full chapter into natural semantic TTS segments based on whole paragraphs
 * and sentence punctuation — completely decoupled from screen pagination so words
 * are NEVER split mid-sentence across page/line boundaries.
 *
 * - Paragraphs up to ~115 chars stay intact as a single smooth utterance so neural TTS
 *   controls natural phrasing and pauses without choppy inter-file gaps.
 * - Longer paragraphs split cleanly on terminal punctuation (`。！？；…`) and greedily
 *   group short sentences into ~60-96 char chunks without leaving tiny orphan tails.
 */
export function buildChapterTtsSegments(
  chapterTitle: string,
  content: string
): ChapterTtsSegment[] {
  const segments: ChapterTtsSegment[] = [];
  const cleanTitle = chapterTitle.trim();
  if (cleanTitle) {
    segments.push({
      text: cleanTitle,
      isTitle: true,
      paraIndex: -1,
      paraStartOffset: 0,
      paraEndOffset: 0,
    });
  }

  const paragraphs = splitParagraphs(content);
  for (let paraIndex = 0; paraIndex < paragraphs.length; paraIndex++) {
    const raw = paragraphs[paraIndex];
    if (!raw || raw === '（本章暂无内容）') continue;

    if (raw.length <= SOFT_CHAPTER_TTS_MERGE_MAX_LEN) {
      segments.push({
        text: raw,
        isTitle: false,
        paraIndex,
        paraStartOffset: 0,
        paraEndOffset: raw.length,
      });
      continue;
    }

    // Extract atomic sentence ranges within this paragraph
    const atomicRanges: { start: number; end: number }[] = [];
    SENTENCE_END_RE.lastIndex = 0;
    let cursor = 0;
    let match: RegExpExecArray | null;
    while ((match = SENTENCE_END_RE.exec(raw)) !== null) {
      const end = match.index + match[0].length;
      atomicRanges.push(...splitLongSpanIntoRanges(raw, cursor, end, HARD_CLAUSE_TTS_MAX_LEN));
      cursor = end;
    }
    if (cursor < raw.length) {
      atomicRanges.push(...splitLongSpanIntoRanges(raw, cursor, raw.length, HARD_CLAUSE_TTS_MAX_LEN));
    }

    if (atomicRanges.length === 0) continue;

    // Greedily merge consecutive atomic sentences up to IDEAL_CHAPTER_TTS_MAX_LEN
    const grouped: { start: number; end: number }[] = [];
    for (const range of atomicRanges) {
      if (grouped.length === 0) {
        grouped.push({ ...range });
        continue;
      }
      const prev = grouped[grouped.length - 1];
      if (range.end - prev.start <= IDEAL_CHAPTER_TTS_MAX_LEN) {
        prev.end = range.end;
      } else {
        grouped.push({ ...range });
      }
    }

    // Avoid tiny orphan trailing chunks when merging stays comfortably bounded
    if (grouped.length >= 2) {
      const last = grouped[grouped.length - 1];
      const prev = grouped[grouped.length - 2];
      if (
        last.end - last.start < MIN_TAIL_CHUNK_LEN &&
        last.end - prev.start <= SOFT_CHAPTER_TTS_MERGE_MAX_LEN
      ) {
        prev.end = last.end;
        grouped.pop();
      }
    }

    for (const g of grouped) {
      const trimmed = trimSpan(raw, g.start, g.end);
      if (!trimmed) continue;
      const text = raw.slice(trimmed.start, trimmed.end);
      if (!text || text === '（本章暂无内容）') continue;
      segments.push({
        text,
        isTitle: false,
        paraIndex,
        paraStartOffset: trimmed.start,
        paraEndOffset: trimmed.end,
      });
    }
  }

  return segments;
}

/**
 * Resolves a chapter-level TTS segment onto the exact `blockIndex` and UTF-16 range
 * visible on `page` (for Paged / Curl / Skia modes) while also preserving exact
 * `(paraIndex, paraStartOffset, paraEndOffset)` for Vertical Scroll mode.
 */
export function resolveHighlightForPage(
  segment: ChapterTtsSegment | null | undefined,
  page: ReaderPage | null | undefined
): TtsSegment | null {
  if (!segment) return null;

  if (segment.isTitle) {
    return {
      text: segment.text,
      isTitle: true,
      blockIndex: -1,
      startOffset: 0,
      endOffset: page?.isFirstPageOfChapter ? page.chapterTitle.length : segment.text.length,
      paraIndex: -1,
      paraStartOffset: 0,
      paraEndOffset: 0,
    };
  }

  if (page) {
    for (let blockIndex = 0; blockIndex < page.blocks.length; blockIndex++) {
      const block = page.blocks[blockIndex];
      if (block.paraIndex !== segment.paraIndex) continue;
      const overlapStart = Math.max(block.paraStartOffset, segment.paraStartOffset);
      const overlapEnd = Math.min(block.paraEndOffset, segment.paraEndOffset);
      if (overlapEnd <= overlapStart) continue;

      const indentPrefix =
        !block.isContinued && block.text.startsWith('\u3000\u3000') ? 2 : 0;
      const startOffset = Math.max(
        0,
        Math.min(block.text.length, indentPrefix + (overlapStart - block.paraStartOffset))
      );
      const endOffset = Math.max(
        startOffset,
        Math.min(block.text.length, indentPrefix + (overlapEnd - block.paraStartOffset))
      );

      if (endOffset > startOffset) {
        return {
          text: segment.text,
          isTitle: false,
          blockIndex,
          startOffset,
          endOffset,
          paraIndex: segment.paraIndex,
          paraStartOffset: segment.paraStartOffset,
          paraEndOffset: segment.paraEndOffset,
        };
      }
    }
  }

  return {
    text: segment.text,
    isTitle: false,
    blockIndex: -1,
    startOffset: 0,
    endOffset: 0,
    paraIndex: segment.paraIndex,
    paraStartOffset: segment.paraStartOffset,
    paraEndOffset: segment.paraEndOffset,
  };
}

/**
 * Finds the best page index to display when speaking a chapter-level TTS segment.
 * If a segment spans two pages and only a tiny sliver (<10 chars) sits at the bottom
 * of the first page while most of it is on the next page, jumps straight to the next page.
 */
export function findPageIndexForSegment(
  pages: ReaderPage[],
  segment: ChapterTtsSegment
): number {
  if (pages.length === 0 || segment.isTitle) return 0;

  let firstMatchPage = -1;
  let firstOverlapLen = 0;
  let secondMatchPage = -1;
  let secondOverlapLen = 0;

  for (let p = 0; p < pages.length; p++) {
    for (const block of pages[p].blocks) {
      if (block.paraIndex !== segment.paraIndex) continue;
      const overlap =
        Math.min(block.paraEndOffset, segment.paraEndOffset) -
        Math.max(block.paraStartOffset, segment.paraStartOffset);
      if (overlap > 0) {
        if (firstMatchPage === -1) {
          firstMatchPage = p;
          firstOverlapLen = overlap;
        } else {
          secondMatchPage = p;
          secondOverlapLen = overlap;
          break;
        }
      }
    }
    if (secondMatchPage !== -1) break;
  }

  if (firstMatchPage === -1) return 0;
  if (
    secondMatchPage > firstMatchPage &&
    firstOverlapLen < 10 &&
    secondOverlapLen > firstOverlapLen * 2
  ) {
    return secondMatchPage;
  }
  return firstMatchPage;
}

/**
 * Finds the first chapter TTS segment corresponding to the start of `pageIndex`.
 */
export function findFirstSegmentIndexForPage(
  pages: ReaderPage[],
  segments: ChapterTtsSegment[],
  pageIndex: number
): number {
  if (segments.length === 0 || pageIndex <= 0) return 0;
  const clampedPage = Math.min(pageIndex, pages.length - 1);
  const firstBlock = pages[clampedPage]?.blocks[0];
  if (!firstBlock || firstBlock.paraIndex < 0) return 0;

  const idx = segments.findIndex(
    (seg) =>
      !seg.isTitle &&
      (seg.paraIndex > firstBlock.paraIndex ||
        (seg.paraIndex === firstBlock.paraIndex &&
          seg.paraEndOffset > firstBlock.paraStartOffset))
  );
  return idx >= 0 ? idx : 0;
}

/**
 * Finds the first chapter TTS segment starting at or after a given paragraph index
 * (used when starting TTS from the user's current scroll position in vertical mode).
 */
export function findFirstSegmentIndexForParagraph(
  segments: ChapterTtsSegment[],
  paraIndex: number
): number {
  if (segments.length === 0 || paraIndex <= 0) return 0;
  const idx = segments.findIndex((seg) => !seg.isTitle && seg.paraIndex >= paraIndex);
  return idx >= 0 ? idx : 0;
}

function pushTrimmedRange(
  raw: string,
  rangeStart: number,
  rangeEnd: number,
  blockIndex: number,
  out: TtsSegment[]
) {
  let s = rangeStart;
  let e = rangeEnd;
  while (s < e && (raw[s] === '\u3000' || /\s/.test(raw[s]))) s++;
  while (e > s && (raw[e - 1] === '\u3000' || /\s/.test(raw[e - 1]))) e--;
  if (e <= s) return;
  const text = raw.slice(s, e);
  if (text === '（本章暂无内容）') return;
  out.push({
    text,
    isTitle: false,
    blockIndex,
    startOffset: s,
    endOffset: e,
  });
}

function splitLongSpanByClause(
  raw: string,
  spanStart: number,
  spanEnd: number,
  blockIndex: number,
  out: TtsSegment[]
) {
  if (spanEnd - spanStart <= MAX_SOFT_SENTENCE_LEN) {
    pushTrimmedRange(raw, spanStart, spanEnd, blockIndex, out);
    return;
  }

  const sub = raw.slice(spanStart, spanEnd);
  SOFT_CLAUSE_RE.lastIndex = 0;
  const cuts: number[] = [];
  let m: RegExpExecArray | null;
  while ((m = SOFT_CLAUSE_RE.exec(sub)) !== null) {
    cuts.push(spanStart + m.index + m[0].length);
  }

  if (cuts.length === 0) {
    pushTrimmedRange(raw, spanStart, spanEnd, blockIndex, out);
    return;
  }

  let chunkStart = spanStart;
  let lastValidCut = -1;
  for (const cut of cuts) {
    if (cut - chunkStart >= MAX_SOFT_SENTENCE_LEN && lastValidCut > chunkStart) {
      pushTrimmedRange(raw, chunkStart, lastValidCut, blockIndex, out);
      chunkStart = lastValidCut;
    }
    lastValidCut = cut;
    if (cut - chunkStart >= MAX_SOFT_SENTENCE_LEN) {
      pushTrimmedRange(raw, chunkStart, cut, blockIndex, out);
      chunkStart = cut;
      lastValidCut = -1;
    }
  }
  if (chunkStart < spanEnd) {
    pushTrimmedRange(raw, chunkStart, spanEnd, blockIndex, out);
  }
}

/**
 * Splits a paginated reader page into sentence-level TTS segments with exact
 * UTF-16 character offsets inside each `page.blocks[blockIndex].text`.
 */
export function buildPageTtsSegments(page: ReaderPage | null | undefined): TtsSegment[] {
  if (!page) return [];
  const segments: TtsSegment[] = [];

  if (page.isFirstPageOfChapter && page.chapterTitle.trim()) {
    segments.push({
      text: page.chapterTitle.trim(),
      isTitle: true,
      blockIndex: -1,
      startOffset: 0,
      endOffset: page.chapterTitle.length,
    });
  }

  for (let blockIndex = 0; blockIndex < page.blocks.length; blockIndex++) {
    const raw = page.blocks[blockIndex].text;
    if (!raw || raw.trim() === '（本章暂无内容）') continue;

    SENTENCE_END_RE.lastIndex = 0;
    let cursor = 0;
    let match: RegExpExecArray | null;
    while ((match = SENTENCE_END_RE.exec(raw)) !== null) {
      const end = match.index + match[0].length;
      splitLongSpanByClause(raw, cursor, end, blockIndex, segments);
      cursor = end;
    }
    if (cursor < raw.length) {
      splitLongSpanByClause(raw, cursor, raw.length, blockIndex, segments);
    }
  }

  return segments;
}

/**
 * Maps flat `<Text onTextLayout>` lines from `paragraphs.map(p => '\u3000\u3000' + p).join('\n')`
 * back into exact per-paragraph CoreText line arrays, regardless of whether iOS preserves `\n`.
 */
export function mapNativeLayoutLinesToParagraphs(
  paragraphs: string[],
  nativeLines: { text: string }[]
): string[][] | null {
  if (paragraphs.length === 0 || nativeLines.length === 0) return null;

  const indented = paragraphs.map((p) => `\u3000\u3000${p}`);
  const result: string[][] = indented.map(() => []);
  let paraIdx = 0;
  let charCursor = 0;

  for (const rawLine of nativeLines) {
    if (paraIdx >= indented.length) break;
    const cleaned = rawLine.text.replace(/\r?\n$/, '');
    if (cleaned.length === 0) {
      if (charCursor >= indented[paraIdx].length) {
        paraIdx++;
        charCursor = 0;
      }
      continue;
    }

    result[paraIdx].push(cleaned);
    charCursor += cleaned.length;
    while (charCursor < indented[paraIdx].length && indented[paraIdx][charCursor] === ' ') {
      charCursor++;
    }

    const hadExplicitBreak = rawLine.text.endsWith('\n');
    if (hadExplicitBreak || charCursor >= indented[paraIdx].length) {
      paraIdx++;
      charCursor = 0;
    }
  }

  // Verify every paragraph got at least 1 line
  if (result.some((lines) => lines.length === 0)) {
    return null;
  }

  return result;
}

function estimateCharPx(ch: string, fontSize: number): number {
  const code = ch.charCodeAt(0);
  if (code <= 0x007f) {
    if (ch >= 'A' && ch <= 'Z') return fontSize * 0.7;
    if (
      ch === 'i' ||
      ch === 'l' ||
      ch === '1' ||
      ch === '.' ||
      ch === ',' ||
      ch === ':' ||
      ch === ';' ||
      ch === '\'' ||
      ch === ' '
    ) {
      return fontSize * 0.32;
    }
    if (ch === 'm' || ch === 'w') return fontSize * 0.8;
    return fontSize * 0.54;
  }
  if (NARROW_CJK_PUNCT.has(ch)) return fontSize * 0.68;
  if (REGULAR_CJK_PUNCT.has(ch)) return fontSize * 0.86;
  return fontSize * 0.98;
}

function splitIntoEstimatedLines(text: string, usableWidth: number, fontSize: number): string[] {
  const lines: string[] = [];
  let lineStart = 0;
  let usedPx = 0;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const chPx = estimateCharPx(ch, fontSize);

    if (usedPx + chPx > usableWidth && i > lineStart) {
      let cut = i;
      if (/[A-Za-z0-9]/.test(text[cut]) && /[A-Za-z0-9]/.test(text[cut - 1])) {
        let back = cut - 1;
        while (back > lineStart && /[A-Za-z0-9]/.test(text[back - 1])) {
          back--;
        }
        if (back > lineStart) {
          cut = back;
        }
      }
      if (cut < text.length && NO_LINE_START_CHARS.has(text[cut]) && cut - lineStart > 2) {
        cut--;
      }

      lines.push(text.slice(lineStart, cut));
      lineStart = cut;
      usedPx = 0;
      i = cut - 1;
    } else {
      usedPx += chPx;
    }
  }

  if (lineStart < text.length) {
    lines.push(text.slice(lineStart));
  }
  return lines;
}

/**
 * Paginates chapter content using real CoreText measured lines when available,
 * and subtly balances inter-paragraph gaps on full pages so every page ends
 * cleanly at a consistent bottom baseline.
 */
export function paginateChapter(
  chapterTitle: string,
  content: string,
  metrics: PaginationMetrics
): ReaderPage[] {
  const usableWidth = Math.max(160, metrics.width - metrics.horizontalPadding * 2);
  const linePx = Math.round(metrics.fontSize * metrics.lineHeight);
  const baseParaGapPx = Math.round(metrics.fontSize * 0.68);
  const maxParaGapPx = baseParaGapPx + Math.round(linePx * 0.48);
  const topPaddingPx = 6;
  const bottomSafePx = 4;
  const usableHeight = Math.max(200, metrics.height - topPaddingPx - bottomSafePx);

  const titleFontSize = metrics.fontSize + 5;
  const titleLinePx = Math.round(titleFontSize * 1.4);
  const titleLinesCount = Math.max(
    1,
    Math.ceil((chapterTitle.length * titleFontSize) / Math.max(120, usableWidth))
  );
  const titleBlockPx = titleLinesCount * titleLinePx + 16;

  const paragraphs = splitParagraphs(content);

  if (paragraphs.length === 0) {
    return [
      {
        pageIndex: 0,
        isFirstPageOfChapter: true,
        chapterTitle,
        blocks: [
          {
            text: '（本章暂无内容）',
            isContinued: false,
            isSplitEnd: false,
            paraIndex: -1,
            paraStartOffset: 0,
            paraEndOffset: 0,
          },
        ],
        paraGapPx: baseParaGapPx,
        lines: ['（本章暂无内容）'],
      },
    ];
  }

  interface PendingPara {
    paraIndex: number;
    fullParaLen: number;
    consumedParaChars: number;
    lines: string[];
    isContinued: boolean;
  }

  const useMeasured =
    metrics.measuredParagraphs &&
    metrics.measuredParagraphs.length === paragraphs.length;

  const queue: PendingPara[] = paragraphs.map((p, idx) => ({
    paraIndex: idx,
    fullParaLen: p.length,
    consumedParaChars: 0,
    lines: useMeasured
      ? metrics.measuredParagraphs![idx]
      : splitIntoEstimatedLines(`\u3000\u3000${p}`, usableWidth, metrics.fontSize),
    isContinued: false,
  }));

  const makePageBlock = (
    current: PendingPara,
    take: string[],
    hasMoreLines: boolean
  ): { block: PageBlock; nextConsumedParaChars: number } => {
    const blockText = take.join('');
    const indentPrefix =
      !current.isContinued && blockText.startsWith('\u3000\u3000') ? 2 : 0;
    const paraStartOffset = current.isContinued ? current.consumedParaChars : 0;
    const visibleChars = Math.max(0, blockText.length - indentPrefix);
    const paraEndOffset = hasMoreLines
      ? Math.min(current.fullParaLen, paraStartOffset + visibleChars)
      : current.fullParaLen;
    return {
      block: {
        text: blockText,
        isContinued: current.isContinued,
        isSplitEnd: hasMoreLines,
        paraIndex: current.paraIndex,
        paraStartOffset,
        paraEndOffset,
      },
      nextConsumedParaChars: paraEndOffset,
    };
  };

  const pages: ReaderPage[] = [];
  let qIndex = 0;

  while (qIndex < queue.length) {
    const isFirst = pages.length === 0;
    const pageBudgetPx = isFirst ? Math.max(linePx * 2, usableHeight - titleBlockPx) : usableHeight;
    let remainingPx = pageBudgetPx;
    const blocks: PageBlock[] = [];
    const flatLines: string[] = [];

    while (qIndex < queue.length) {
      const current = queue[qIndex];
      const gapBefore = blocks.length > 0 ? baseParaGapPx : 0;
      const fullHeight = gapBefore + current.lines.length * linePx;

      if (fullHeight <= remainingPx) {
        const { block } = makePageBlock(current, current.lines, false);
        blocks.push(block);
        if (flatLines.length > 0) flatLines.push('');
        flatLines.push(...current.lines);
        remainingPx -= fullHeight;
        qIndex++;
        continue;
      }

      const availableForLines = remainingPx - gapBefore;
      const maxFitLines = Math.floor(availableForLines / linePx);

      if (maxFitLines <= 0) {
        if (blocks.length === 0) {
          const take = current.lines.slice(0, 1);
          const rest = current.lines.slice(1);
          const { block, nextConsumedParaChars } = makePageBlock(current, take, rest.length > 0);
          blocks.push(block);
          flatLines.push(...take);
          remainingPx = Math.max(0, remainingPx - linePx);
          if (rest.length > 0) {
            queue[qIndex] = {
              ...current,
              lines: rest,
              isContinued: true,
              consumedParaChars: nextConsumedParaChars,
            };
          } else {
            qIndex++;
          }
        }
        break;
      }

      const take = current.lines.slice(0, maxFitLines);
      const rest = current.lines.slice(maxFitLines);
      const { block, nextConsumedParaChars } = makePageBlock(current, take, rest.length > 0);
      blocks.push(block);
      if (flatLines.length > 0) flatLines.push('');
      flatLines.push(...take);
      remainingPx = Math.max(0, remainingPx - (gapBefore + maxFitLines * linePx));

      if (rest.length > 0) {
        queue[qIndex] = {
          ...current,
          lines: rest,
          isContinued: true,
          consumedParaChars: nextConsumedParaChars,
        };
      } else {
        qIndex++;
      }
      break;
    }

    // For every full page (not the final page of the chapter), gently distribute
    // sub-line leftover slack across paragraph gaps so the bottom line lands at the exact same Y!
    const isFinalPageOfChapter = qIndex >= queue.length;
    const gapCount = blocks.length - 1;
    let computedGap = baseParaGapPx;
    if (!isFinalPageOfChapter && gapCount > 0 && remainingPx > 2) {
      const distributed = baseParaGapPx + remainingPx / gapCount;
      computedGap = Math.round(Math.min(maxParaGapPx, distributed) * 10) / 10;
    }

    pages.push({
      pageIndex: pages.length,
      isFirstPageOfChapter: isFirst,
      chapterTitle,
      blocks,
      paraGapPx: computedGap,
      lines: flatLines,
    });
  }

  return pages.length > 0
    ? pages
    : [
        {
          pageIndex: 0,
          isFirstPageOfChapter: true,
          chapterTitle,
          blocks: [
            {
              text: '（本章暂无内容）',
              isContinued: false,
              isSplitEnd: false,
              paraIndex: -1,
              paraStartOffset: 0,
              paraEndOffset: 0,
            },
          ],
          paraGapPx: baseParaGapPx,
          lines: ['（本章暂无内容）'],
        },
      ];
}
