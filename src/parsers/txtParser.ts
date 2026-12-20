export interface ParsedTxtChapter {
  title: string;
  content: string;
}

const CHAPTER_HEADING_REGEX =
  /^[ \t\u3000]*(?:第[零一二三四五六七八九十百千万两0-9]{1,9}[章节回卷部篇集折幕](?:[ \t\u3000:：、.\-—].*)?|(?:楔子|序章|序言|引言|前言|番外|尾声|终章|后记)(?:[ \t\u3000:：、.\-—].*)?|Chapter[ \t]+[0-9]+(?:[ \t:：.\-—].*)?)$/i;

const MAX_HEADING_LENGTH = 48;
const FALLBACK_CHUNK_CHARS = 3800;

export function normalizeText(raw: string): string {
  return raw
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .trim();
}

export function cleanChapterBody(lines: string[]): string {
  const paragraphs: string[] = [];
  for (const line of lines) {
    const trimmed = line.replace(/^[\s\u3000]+|[\s\u3000]+$/g, '');
    if (trimmed.length > 0) {
      paragraphs.push(trimmed);
    }
  }
  return paragraphs.join('\n\n');
}

function splitUnstructuredText(text: string): ParsedTxtChapter[] {
  const paragraphs = text
    .split(/\n+/)
    .map((p) => p.replace(/^[\s\u3000]+|[\s\u3000]+$/g, ''))
    .filter(Boolean);

  if (paragraphs.length === 0) {
    return [{ title: '正文', content: '' }];
  }

  const chapters: ParsedTxtChapter[] = [];
  let buffer: string[] = [];
  let charCount = 0;

  for (const para of paragraphs) {
    if (charCount + para.length > FALLBACK_CHUNK_CHARS && buffer.length > 0) {
      chapters.push({
        title: `第 ${chapters.length + 1} 节`,
        content: buffer.join('\n\n'),
      });
      buffer = [];
      charCount = 0;
    }
    buffer.push(para);
    charCount += para.length;
  }

  if (buffer.length > 0) {
    chapters.push({
      title: chapters.length === 0 ? '正文' : `第 ${chapters.length + 1} 节`,
      content: buffer.join('\n\n'),
    });
  }

  return chapters;
}

/**
 * Splits raw TXT novel content into structured chapters using standard
 * Chinese/English chapter heading rules, with automatic chunking fallback.
 */
export function parseTxtToChapters(raw: string): ParsedTxtChapter[] {
  const normalized = normalizeText(raw);
  if (!normalized) {
    return [{ title: '正文', content: '' }];
  }

  const lines = normalized.split('\n');
  const markers: { lineIndex: number; title: string }[] = [];

  for (let i = 0; i < lines.length; i++) {
    const candidate = lines[i].trim();
    if (
      candidate.length > 0 &&
      candidate.length <= MAX_HEADING_LENGTH &&
      CHAPTER_HEADING_REGEX.test(candidate)
    ) {
      markers.push({ lineIndex: i, title: candidate });
    }
  }

  if (markers.length === 0) {
    return splitUnstructuredText(normalized);
  }

  const chapters: ParsedTxtChapter[] = [];

  // Keep prologue text if significant content appears before the first chapter marker
  if (markers[0].lineIndex > 0) {
    const prologueBody = cleanChapterBody(lines.slice(0, markers[0].lineIndex));
    if (prologueBody.length >= 40) {
      chapters.push({
        title: '序言 / 引子',
        content: prologueBody,
      });
    }
  }

  for (let m = 0; m < markers.length; m++) {
    const startLine = markers[m].lineIndex + 1;
    const endLine = m + 1 < markers.length ? markers[m + 1].lineIndex : lines.length;
    const body = cleanChapterBody(lines.slice(startLine, endLine));
    chapters.push({
      title: markers[m].title,
      content: body,
    });
  }

  return chapters;
}

export function extractBookTitleFromFilename(filename: string): string {
  return filename
    .replace(/\.(txt|epub|md)$/i, '')
    .replace(/[_]+/g, ' ')
    .trim() || '未命名图书';
}
