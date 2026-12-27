import type { ReplaceRule } from '@/types/models';

export type SmartPurifyMode = 'similar' | 'tail_cutoff' | 'exact';

export interface SmartPurifyPreview {
  name: string;
  pattern: string;
  isRegex: boolean;
  matchCount: number;
  removedChars: number;
}

const TAIL_NAV_FINGERPRINT_RE =
  /^(?:上一[章页话].*?(?:目录|跳转|书架).*?下一[章页话]|(?:目录|跳转).*?下一[章页话].*?(?:目录|书架))$/i;
const TAIL_LEGAL_FINGERPRINT_RE =
  /(?:18\s*U\.S\.C\.\s*§\s*2257|DMCA\s*[/·|]\s*版权投诉|dmca@)/i;
const TAIL_READER_WIDGET_SIGNALS = [
  /米黄.*浅色.*护眼.*夜间/,
  /^阅读区宽度$/,
  /^还原默认快捷键/,
  /^跳转到章节$/,
  /^查看完整目录\s*[→>]?$/,
  /^书架主页$/,
  /^A[−\-]\s*\d+px\s*A\+$/i,
  /^紧凑.*默认.*宽松$/,
  /^衬线.*无衬线/,
];

/**
 * Strips high-confidence webpage footer / embedded reader-control drawer noise that
 * occasionally leaks into the end of a chapter when a Legado source's content selector
 * is overly broad. Only triggers in the trailing portion of a chapter on unmistakable
 * UI fingerprints so normal novel prose and dialogue are never harmed.
 */
export function stripWebpageFooterNoise(content: string): string {
  const lines = content
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length < 3) return content;

  // Start from index 1 (never empty the opening paragraph) since a long 20+ line webpage
  // footer drawer can outnumber short chapters' prose lines.
  let cutIndex = -1;

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];

    if (TAIL_LEGAL_FINGERPRINT_RE.test(line)) {
      // Also trim an immediately preceding webpage nav line like `上一章目录 / 跳转下一章`
      if (i > 1 && TAIL_NAV_FINGERPRINT_RE.test(lines[i - 1])) {
        cutIndex = i - 1;
      } else {
        cutIndex = i;
      }
      break;
    }

    if (TAIL_NAV_FINGERPRINT_RE.test(line)) {
      // Confirm at least one more footer/widget cue follows, or it's within the last 3 lines
      const tailSlice = lines.slice(i + 1, i + 12);
      const hasFollowupSignal =
        i >= lines.length - 3 ||
        tailSlice.some(
          (t) =>
            TAIL_LEGAL_FINGERPRINT_RE.test(t) ||
            t === '阅读设置' ||
            TAIL_READER_WIDGET_SIGNALS.some((re) => re.test(t))
        );
      if (hasFollowupSignal) {
        cutIndex = i;
        break;
      }
    }

    if (line === '阅读设置' || line === '跳转到章节') {
      const lookahead = lines.slice(i + 1, i + 14);
      let hits = 0;
      for (const candidate of lookahead) {
        if (TAIL_READER_WIDGET_SIGNALS.some((re) => re.test(candidate))) {
          hits++;
        }
      }
      if (hits >= 2) {
        cutIndex = i > 1 && TAIL_NAV_FINGERPRINT_RE.test(lines[i - 1]) ? i - 1 : i;
        break;
      }
    }
  }

  if (cutIndex <= 0) return content;
  return lines.slice(0, cutIndex).join('\n\n');
}

function escapeRegexLiteral(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Converts a concrete noisy sentence into a generalized regex fragment:
 * - URLs -> generic URL pattern
 * - Emails / `dmca@` prefixes -> generic email pattern
 * - Numbers (e.g. `第 1 / 73 章`, `18px`, `共 73 章`) -> `\d+`
 * - Whitespace -> `\s*`
 */
export function buildGeneralizedPatternFragment(rawSample: string): string {
  const sample = rawSample.replace(/^[\s\u3000]+|[\s\u3000]+$/g, '');
  if (!sample) return '';

  const tokenRe =
    /(https?:\/\/\S+|www\.[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}(?:\/\S*)?|[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]*|\d+(?:\.\d+)?|[\s\u3000]+)/g;

  let out = '';
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRe.exec(sample)) !== null) {
    if (match.index > lastIndex) {
      out += escapeRegexLiteral(sample.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (/^https?:\/\//i.test(token) || /^www\./i.test(token)) {
      out += '(?:https?:\\/\\/)?(?:www\\.)?[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,}(?:\\/\\S*)?';
    } else if (token.includes('@')) {
      out += '[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]*';
    } else if (/^\d/.test(token)) {
      out += '\\d+(?:\\.\\d+)?';
    } else {
      out += '\\s*';
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < sample.length) {
    out += escapeRegexLiteral(sample.slice(lastIndex));
  }
  return out;
}

/**
 * Builds a ready-to-save ReplaceRule from any selected/long-pressed sentence without
 * requiring the user to write regular expressions manually.
 */
export function buildSmartPurifyRule(params: {
  sampleText: string;
  mode: SmartPurifyMode;
  scope: 'global' | string;
  id?: string;
}): ReplaceRule {
  const clean = params.sampleText.replace(/^[\s\u3000]+|[\s\u3000]+$/g, '');
  const shortLabel = clean.length > 16 ? `${clean.slice(0, 16)}…` : clean;
  const id = params.id ?? `rule_smart_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;

  if (params.mode === 'exact') {
    return {
      id,
      name: `精准屏蔽：${shortLabel}`,
      pattern: clean,
      replacement: '',
      isRegex: false,
      enabled: true,
      scope: params.scope,
    };
  }

  const fragment = buildGeneralizedPatternFragment(clean);
  if (params.mode === 'tail_cutoff') {
    return {
      id,
      name: `章末截断：${shortLabel}`,
      pattern: `[ \\t\\u3000]*${fragment}[\\s\\S]*$`,
      replacement: '',
      isRegex: true,
      enabled: true,
      scope: params.scope,
    };
  }

  return {
    id,
    name: `智能屏蔽：${shortLabel}`,
    pattern: `^[ \\t\\u3000]*${fragment}[ \\t\\u3000]*$`,
    replacement: '',
    isRegex: true,
    enabled: true,
    scope: params.scope,
  };
}

/**
 * Previews how many matches and characters a candidate ReplaceRule will clean in a chapter.
 */
export function previewSmartPurifyRule(
  chapterContent: string,
  sampleText: string,
  mode: SmartPurifyMode
): SmartPurifyPreview {
  const draft = buildSmartPurifyRule({
    sampleText,
    mode,
    scope: 'global',
    id: 'preview',
  });
  if (!draft.pattern || !chapterContent) {
    return {
      name: draft.name,
      pattern: draft.pattern,
      isRegex: draft.isRegex,
      matchCount: 0,
      removedChars: 0,
    };
  }

  let matchCount = 0;
  let removedChars = 0;

  if (draft.isRegex) {
    try {
      const re = new RegExp(draft.pattern, 'gm');
      let m: RegExpExecArray | null;
      while ((m = re.exec(chapterContent)) !== null) {
        if (m[0].length === 0) {
          re.lastIndex++;
          continue;
        }
        matchCount++;
        removedChars += m[0].length;
        if (matchCount > 500) break;
      }
    } catch {
      // Ignore malformed preview regex
    }
  } else {
    let idx = 0;
    while (idx < chapterContent.length) {
      const found = chapterContent.indexOf(draft.pattern, idx);
      if (found < 0) break;
      matchCount++;
      removedChars += draft.pattern.length;
      idx = found + draft.pattern.length;
    }
  }

  return {
    name: draft.name,
    pattern: draft.pattern,
    isRegex: draft.isRegex,
    matchCount,
    removedChars,
  };
}

/**
 * Applies built-in webpage footer noise cleanup plus enabled user purification/replacement rules.
 * Malformed regex rules are safely skipped instead of crashing the reader.
 */
export function purifyChapterContent(
  content: string,
  rules: ReplaceRule[],
  bookId?: string
): string {
  let output = stripWebpageFooterNoise(content);

  for (const rule of rules) {
    if (!rule.enabled || !rule.pattern) continue;
    if (rule.scope !== 'global' && rule.scope !== bookId) continue;

    if (rule.isRegex) {
      try {
        const regex = new RegExp(rule.pattern, 'gm');
        output = output.replace(regex, rule.replacement);
      } catch {
        // Skip invalid user regex without breaking reading
      }
    } else {
      output = output.split(rule.pattern).join(rule.replacement);
    }
  }

  return output
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .join('\n\n');
}
