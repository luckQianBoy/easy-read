const LYRIC_SENTENCE_RE = /(?:[。！？!?；;…]+|\.{3,})(?:[”’」』】）》"'）])*/g;
const LYRIC_CLAUSE_RE = /[，,、：:]+(?:[”’」』】）》"'）])*/g;
const MAX_SINGLE_LYRIC_LINE = 36;
const MIN_LYRIC_FRAGMENT = 8;

function splitLongLyricSentence(sentence: string): string[] {
  const trimmed = sentence.trim();
  if (!trimmed) return [];
  if (trimmed.length <= MAX_SINGLE_LYRIC_LINE) return [trimmed];

  LYRIC_CLAUSE_RE.lastIndex = 0;
  const cuts: number[] = [];
  let match: RegExpExecArray | null;
  while ((match = LYRIC_CLAUSE_RE.exec(trimmed)) !== null) {
    cuts.push(match.index + match[0].length);
  }
  if (cuts.length === 0) return [trimmed];

  const lines: string[] = [];
  let start = 0;
  let lastValidCut = -1;
  for (const cut of cuts) {
    if (cut - start > MAX_SINGLE_LYRIC_LINE && lastValidCut > start) {
      lines.push(trimmed.slice(start, lastValidCut).trim());
      start = lastValidCut;
    }
    lastValidCut = cut;
    if (cut - start >= MAX_SINGLE_LYRIC_LINE - 4) {
      lines.push(trimmed.slice(start, cut).trim());
      start = cut;
      lastValidCut = -1;
    }
  }
  if (start < trimmed.length) {
    lines.push(trimmed.slice(start).trim());
  }

  return lines.filter(Boolean);
}

/**
 * Splits a semantic TTS segment into crisp, single-sentence lyric lines suitable
 * for iOS Dynamic Island & Lock Screen "Now Playing" title scrolling.
 */
export function splitLockScreenLyricLines(segmentText: string): string[] {
  const clean = segmentText.replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  if (clean.length <= MAX_SINGLE_LYRIC_LINE) return [clean];

  const rawLines: string[] = [];
  LYRIC_SENTENCE_RE.lastIndex = 0;
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = LYRIC_SENTENCE_RE.exec(clean)) !== null) {
    const end = match.index + match[0].length;
    rawLines.push(...splitLongLyricSentence(clean.slice(cursor, end)));
    cursor = end;
  }
  if (cursor < clean.length) {
    rawLines.push(...splitLongLyricSentence(clean.slice(cursor)));
  }

  // Merge tiny orphan fragments (e.g. `“喂？”` or 4-char tails) with neighbor when compact
  const merged: string[] = [];
  for (const line of rawLines) {
    if (
      merged.length > 0 &&
      line.length < MIN_LYRIC_FRAGMENT &&
      merged[merged.length - 1].length + line.length <= MAX_SINGLE_LYRIC_LINE
    ) {
      merged[merged.length - 1] += line;
    } else if (
      merged.length > 0 &&
      merged[merged.length - 1].length < MIN_LYRIC_FRAGMENT &&
      merged[merged.length - 1].length + line.length <= MAX_SINGLE_LYRIC_LINE
    ) {
      merged[merged.length - 1] += line;
    } else {
      merged.push(line);
    }
  }

  return merged.length > 0 ? merged : [clean];
}

/**
 * Selects the currently spoken lyric line from `lines` based on audio playback
 * progress ratio `[0, 1]`, weighted by character count so each line rolls in sync
 * with speech timing.
 */
export function pickLockScreenLyricAtProgress(lines: string[], progressRatio: number): string {
  if (lines.length === 0) return '';
  if (lines.length === 1) return lines[0];

  const clamped = Math.max(0, Math.min(0.9999, Number.isFinite(progressRatio) ? progressRatio : 0));
  const totalChars = lines.reduce((sum, l) => sum + Math.max(1, l.length), 0);
  const targetChar = clamped * totalChars;

  let acc = 0;
  for (const line of lines) {
    acc += Math.max(1, line.length);
    if (targetChar < acc) {
      return line;
    }
  }
  return lines[lines.length - 1];
}

export interface ChapterTtsTimeline {
  totalSeconds: number;
  segStarts: number[];
  segDurations: number[];
}

const BASE_CHARS_PER_SECOND = 4.6;
const SEGMENT_BREATH_SECONDS = 0.35;

/**
 * Estimates a monotonic whole-chapter playback timeline (in wall-clock seconds)
 * so the iOS Lock Screen progress bar can represent and scrub across the entire chapter
 * even while TTS streams segment-by-segment.
 */
export function buildChapterTtsTimeline(
  segments: { text: string }[],
  rate: number
): ChapterTtsTimeline {
  const safeRate = Math.max(0.5, Math.min(2.5, Number.isFinite(rate) ? rate : 1.0));
  const segStarts: number[] = [];
  const segDurations: number[] = [];
  let cursor = 0;

  for (const seg of segments) {
    const chars = Math.max(1, seg.text.trim().length);
    const estDur = Math.max(
      1.2,
      Number((chars / (BASE_CHARS_PER_SECOND * safeRate) + SEGMENT_BREATH_SECONDS).toFixed(2))
    );
    segStarts.push(Number(cursor.toFixed(2)));
    segDurations.push(estDur);
    cursor += estDur;
  }

  return {
    totalSeconds: Math.max(1, Number(cursor.toFixed(2))),
    segStarts,
    segDurations,
  };
}

/**
 * Maps the active segment index and its intra-segment playback progress `[0, 1]`
 * onto the whole-chapter elapsed time (in seconds).
 */
export function computeChapterElapsedSeconds(
  timeline: ChapterTtsTimeline,
  segIndex: number,
  intraSegmentRatio = 0
): number {
  if (timeline.segStarts.length === 0) return 0;
  const idx = Math.max(0, Math.min(segIndex, timeline.segStarts.length - 1));
  const clampedRatio = Math.max(0, Math.min(1, Number.isFinite(intraSegmentRatio) ? intraSegmentRatio : 0));
  const raw = timeline.segStarts[idx] + clampedRatio * timeline.segDurations[idx];
  return Math.max(0, Math.min(timeline.totalSeconds, Number(raw.toFixed(2))));
}

/**
 * Resolves a Lock Screen scrubber position (seconds) back to the target chapter segment index.
 */
export function findSegmentIndexAtChapterTime(
  timeline: ChapterTtsTimeline,
  positionSeconds: number
): number {
  const count = timeline.segStarts.length;
  if (count <= 1) return 0;
  if (!Number.isFinite(positionSeconds) || positionSeconds <= 0) return 0;
  if (positionSeconds >= timeline.totalSeconds) return count - 1;

  for (let i = 0; i < count; i++) {
    const end = timeline.segStarts[i] + timeline.segDurations[i];
    if (positionSeconds < end) {
      return i;
    }
  }
  return count - 1;
}
