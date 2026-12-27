import { selectAll } from 'css-select';
import type { AnyNode, Document, Element } from 'domhandler';
import { getAttributeValue, getInnerHTML, getOuterHTML, textContent } from 'domutils';
import { parseDocument } from 'htmlparser2';

import { runSimpleLegadoJs } from '@/engine/jsRunner';

export { runSimpleLegadoJs };

export interface EvalContext {
  kind: 'html' | 'json';
  htmlNode?: AnyNode | Document;
  jsonValue?: unknown;
  rawText?: string;
  baseUrl: string;
  vars?: Record<string, string>;
}

const MAX_DOM_PARSE_CHARS = 750_000;

export function createEvalContext(
  rawText: string,
  baseUrl: string,
  vars: Record<string, string> = {}
): EvalContext {
  const trimmedHead = rawText.trimStart();
  if (trimmedHead.startsWith('{') || trimmedHead.startsWith('[')) {
    const safeJson =
      rawText.length > MAX_DOM_PARSE_CHARS ? rawText.slice(0, MAX_DOM_PARSE_CHARS) : rawText;
    const trimmed = safeJson.trim();
    if (
      (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
      (trimmed.startsWith('[') && trimmed.endsWith(']'))
    ) {
      try {
        return {
          kind: 'json',
          jsonValue: JSON.parse(trimmed),
          rawText: safeJson,
          baseUrl,
          vars,
        };
      } catch {
        // Not valid JSON; treat as HTML
      }
    }
  }

  // Strip bulky non-content blocks (<style>, <svg>, HTML comments) before building a DOM tree
  // so bloated pages never spike Hermes RAM or stack depth on Android.
  const compacted = rawText
    .replace(/<style\b[\s\S]*?<\/style>/gi, '')
    .replace(/<svg\b[\s\S]*?<\/svg>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '');
  const safeHtml =
    compacted.length > MAX_DOM_PARSE_CHARS ? compacted.slice(0, MAX_DOM_PARSE_CHARS) : compacted;

  return {
    kind: 'html',
    htmlNode: parseDocument(safeHtml),
    rawText: safeHtml,
    baseUrl,
    vars,
  };
}

/**
 * Converts HTML chapter content into clean paragraph-separated plain text.
 * - Preserves intentional `<br>` / `<p>` / `<div>` paragraph breaks while collapsing
 *   accidental HTML source-code line wraps inside `<p>` tags (which otherwise split a
 *   Chinese word across two paragraphs).
 * - Recovers paragraph breaks when plain text or a single `<div>` uses repeated
 *   full-width spaces (`\u3000\u3000`) or 4+ ASCII spaces instead of newlines.
 */
export function htmlToReadableText(html: string): string {
  if (!html) return '';

  let text = html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, '')
    .replace(/<template[\s\S]*?<\/template>/gi, '')
    .replace(/<svg[\s\S]*?<\/svg>/gi, '')
    .replace(/<(?:nav|footer|aside|dialog|select)(?:\s[^>]*)?>[\s\S]*?<\/(?:nav|footer|aside|dialog|select)>/gi, '');

  const brCount = (text.match(/<br\s*\/?>/gi) ?? []).length;
  const pCount = (text.match(/<\/?p(?:\s[^>]*)?>/gi) ?? []).length;
  const blockCloseCount = (text.match(/<\/(?:div|li|h[1-6]|tr)>/gi) ?? []).length;
  const hasStructuredHtmlBreaks = brCount >= 1 || pCount >= 2 || blockCloseCount >= 2;

  if (hasStructuredHtmlBreaks) {
    // In structured HTML, raw source newlines inside a `<p>` are soft wraps, not paragraphs.
    // Join CJK characters directly across raw source wraps so words never gain stray spaces.
    text = text
      .replace(
        /([\u4e00-\u9fff\u3000-\u303f\uff00-\uffef])[ \t]*\r?\n[ \t]*([\u4e00-\u9fff\u3000-\u303f\uff00-\uffef])/g,
        '$1$2'
      )
      .replace(/\r?\n+/g, ' ');
  }

  text = text
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|h[1-6]|tr)>/gi, '\n\n')
    .replace(/<(?:p|div|li|h[1-6]|tr)(?:\s[^>]*)?>/gi, '\n\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&emsp;/gi, '\u3000')
    .replace(/&ensp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&')
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\r\n?/g, '\n');

  // Recover paragraph boundaries for space-indented walls of text (e.g. `……。\u3000\u3000下一段`)
  text = text.replace(/(\S)(?:\u3000{2,}| {4,})(?=\S)/g, '$1\n\n');

  return text
    .split(/\n+/)
    .map((line) => line.replace(/^[\s\u3000]+|[\s\u3000]+$/g, ''))
    .filter(Boolean)
    .join('\n\n');
}

function applyLegadoRegex(input: string, regexParts: string[]): string {
  if (regexParts.length === 0) return input;
  const pattern = regexParts[0];
  const replacement = regexParts[1] ?? '';
  const replaceFirst = regexParts.length >= 3;
  if (!pattern) return input;
  try {
    if (replaceFirst) {
      // Legado 3.0 `##pattern##replacement###`: extract ONLY the first match and apply replacement
      // (so `/book/12345.html` with `##.+\D((\d+)\d{3})\D##/files/$2/$1/$1s.jpg###` yields `.jpg`, not `.jpghtml`).
      const re = new RegExp(pattern);
      const match = re.exec(input);
      return match ? match[0].replace(re, replacement) : '';
    }
    return input.replace(new RegExp(pattern, 'g'), replacement);
  } catch {
    return input;
  }
}

function splitRuleAndRegex(rule: string): { expr: string; regexParts: string[] } {
  const idx = rule.indexOf('##');
  if (idx === -1) return { expr: rule.trim(), regexParts: [] };
  const expr = rule.slice(0, idx).trim();
  const rest = rule.slice(idx + 2);
  const parts = rest.split('##');
  return { expr, regexParts: parts };
}

// --- Lightweight JSONPath Evaluator ($.a.b[*].c, $.data[0].name, template {{$.id}}) ---

const MAX_RECURSIVE_JSON_DEPTH = 20;
const MAX_RECURSIVE_JSON_RESULTS = 400;

function collectRecursive(node: unknown, key: string, out: unknown[], depth = 0): void {
  if (
    node == null ||
    typeof node !== 'object' ||
    depth > MAX_RECURSIVE_JSON_DEPTH ||
    out.length >= MAX_RECURSIVE_JSON_RESULTS
  ) {
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) {
      if (out.length >= MAX_RECURSIVE_JSON_RESULTS) break;
      collectRecursive(item, key, out, depth + 1);
    }
    return;
  }
  const obj = node as Record<string, unknown>;
  if (key === '*') {
    for (const v of Object.values(obj)) {
      if (out.length >= MAX_RECURSIVE_JSON_RESULTS) break;
      out.push(v);
      collectRecursive(v, key, out, depth + 1);
    }
    return;
  }
  if (Object.prototype.hasOwnProperty.call(obj, key) && obj[key] !== undefined) {
    out.push(obj[key]);
  }
  for (const v of Object.values(obj)) {
    if (out.length >= MAX_RECURSIVE_JSON_RESULTS) break;
    collectRecursive(v, key, out, depth + 1);
  }
}

function queryJsonPath(root: unknown, rawPath: string): unknown[] {
  let path = rawPath.trim().replace(/^@json:/i, '').trim();
  if (path === '$' || path === '') return [root];
  if (path.startsWith('$') && !path.startsWith('$..')) {
    path = path.startsWith('$.') ? path.slice(2) : path.slice(1);
  } else if (path.startsWith('$..')) {
    path = path.slice(1); // keep leading `..`
  }

  // Tokenize supporting recursive descent (`..key`), dot keys (`key`), and brackets (`[*]`, `[0]`)
  const tokens: { key: string; recursive: boolean }[] = [];
  const tokenRegex = /(\.\.)?([^.[\]]+)|\[([^\]]+)\]/g;
  let match: RegExpExecArray | null;
  while ((match = tokenRegex.exec(path)) !== null) {
    if (match[3] !== undefined) {
      tokens.push({ key: match[3].trim(), recursive: false });
    } else if (match[2] !== undefined) {
      tokens.push({ key: match[2].trim(), recursive: Boolean(match[1]) });
    }
  }

  let current: unknown[] = [root];
  for (const token of tokens) {
    const next: unknown[] = [];
    const cleanKey = token.key.replace(/^['"]|['"]$/g, '');

    if (token.recursive) {
      for (const item of current) {
        collectRecursive(item, cleanKey, next);
      }
      current = next;
      continue;
    }

    for (const item of current) {
      if (item == null) continue;
      if (cleanKey === '*') {
        if (Array.isArray(item)) next.push(...item);
        else if (typeof item === 'object') next.push(...Object.values(item as Record<string, unknown>));
      } else if (/^-?\d+$/.test(cleanKey) && Array.isArray(item)) {
        const idx = Number(cleanKey);
        const resolved = idx < 0 ? item.length + idx : idx;
        if (resolved >= 0 && resolved < item.length) next.push(item[resolved]);
      } else if (typeof item === 'object' && !Array.isArray(item)) {
        const val = (item as Record<string, unknown>)[cleanKey];
        if (val !== undefined) next.push(val);
      }
    }
    current = next;
  }
  return current;
}

function evaluateJsonString(root: unknown, ruleExpr: string): string {
  const trimmed = ruleExpr.trim();
  if (!trimmed) return '';

  // Support both double-brace `{{$.id}}` / `{{$..comic_id}}` and single-brace `{$.id}` Legado templates
  if (trimmed.includes('{{') && trimmed.includes('}}')) {
    return trimmed.replace(/\{\{([^}]+)\}\}/g, (_, inner: string) => {
      const vals = queryJsonPath(root, inner.trim());
      return vals.length > 0 && vals[0] != null ? String(vals[0]) : '';
    });
  }
  if (/\{\$\.?[^}]+\}/.test(trimmed)) {
    return trimmed.replace(/\{(\$[^}]+)\}/g, (_, inner: string) => {
      const vals = queryJsonPath(root, inner.trim());
      return vals.length > 0 && vals[0] != null ? String(vals[0]) : '';
    });
  }

  const values = queryJsonPath(root, trimmed);
  const flattened: string[] = [];
  for (const v of values) {
    if (v == null) continue;
    if (Array.isArray(v)) {
      for (const sub of v) {
        if (sub != null) flattened.push(typeof sub === 'object' ? JSON.stringify(sub) : String(sub));
      }
    } else {
      flattened.push(typeof v === 'object' ? JSON.stringify(v) : String(v));
    }
  }
  return flattened.join('\n').trim();
}

// --- CSS + Legado Jsoup Shorthand Evaluator ---

const TERMINAL_EXTRACTORS = new Set([
  'text',
  'owntext',
  'textnodes',
  'html',
  'all',
  'href',
  'src',
  'data-src',
  'data-original',
  'content',
  'title',
  'alt',
  'value',
]);

function isElement(node: AnyNode): node is Element {
  return node.type === 'tag' || node.type === 'script' || node.type === 'style';
}

function applyIndexFilter(elements: Element[], spec: string): Element[] {
  if (!spec) return elements;

  // Exclude syntax: `!0` or `!0:1`
  if (spec.startsWith('!')) {
    const excludeSet = new Set(
      spec
        .slice(1)
        .split(':')
        .map((n) => Number(n))
        .filter((n) => !Number.isNaN(n))
        .map((n) => (n < 0 ? elements.length + n : n))
    );
    return elements.filter((_, idx) => !excludeSet.has(idx));
  }

  // Range syntax: `0:5`
  if (spec.includes(':')) {
    const [startRaw, endRaw] = spec.split(':');
    const start = startRaw ? Number(startRaw) : 0;
    const end = endRaw ? Number(endRaw) : elements.length;
    return elements.slice(start, end);
  }

  // Single index: `0`, `-1`
  const idx = Number(spec);
  if (Number.isNaN(idx)) return elements;
  const resolved = idx < 0 ? elements.length + idx : idx;
  return resolved >= 0 && resolved < elements.length ? [elements[resolved]] : [];
}

function expandRoots(roots: AnyNode[]): AnyNode[] {
  const out: AnyNode[] = [];
  for (const r of roots) {
    if (r.type === 'root' && 'children' in r && Array.isArray(r.children)) {
      out.push(...r.children);
    } else {
      out.push(r);
    }
  }
  return out;
}

function splitRuleWithTrailingJs(rule: string): {
  mainRule: string;
  trailingJs: string | null;
  leadingOnlyJs: string | null;
} {
  const trimmed = rule.trim();
  // Pure @js: or <js>...</js> rule with no prefix selector
  if (trimmed.startsWith('@js:')) {
    return { mainRule: '', trailingJs: null, leadingOnlyJs: trimmed.slice(4).trim() };
  }
  const pureTag = /^<js>([\s\S]*?)<\/js>$/i.exec(trimmed);
  if (pureTag) {
    return { mainRule: '', trailingJs: null, leadingOnlyJs: pureTag[1].trim() };
  }

  // Strip leading `<js>...</js>` transform if followed by a normal rule
  const withoutLeading = trimmed.replace(/^<js>[\s\S]*?<\/js>\s*/i, '').trim();

  // Extract trailing `<js>...</js>` or `@js:...` transform
  const trailingTag = /<js>([\s\S]*?)<\/js>\s*$/i.exec(withoutLeading);
  if (trailingTag) {
    return {
      mainRule: withoutLeading.slice(0, trailingTag.index).trim(),
      trailingJs: trailingTag[1].trim(),
      leadingOnlyJs: null,
    };
  }
  const jsIdx = withoutLeading.indexOf('@js:');
  if (jsIdx >= 0) {
    return {
      mainRule: withoutLeading.slice(0, jsIdx).trim(),
      trailingJs: withoutLeading.slice(jsIdx + 4).trim(),
      leadingOnlyJs: null,
    };
  }

  return { mainRule: withoutLeading, trailingJs: null, leadingOnlyJs: null };
}

/**
 * Evaluates Legado `@put:{k1:rule1, k2:rule2}` directives, stores variables into `ctx.vars`,
 * and returns the rule with `@put:{...}` removed.
 */
function processPutDirectives(ctx: EvalContext, rule: string): string {
  if (!rule.includes('@put:')) return rule;
  const vars = ctx.vars ?? (ctx.vars = {});

  return rule
    .replace(/@put:\{([^}]*)\}/gi, (_, body: string) => {
      // Split pairs by comma outside quotes
      const entries = body.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/);
      for (const entry of entries) {
        const colonIdx = entry.indexOf(':');
        if (colonIdx <= 0) continue;
        const key = entry.slice(0, colonIdx).trim().replace(/^['"]|['"]$/g, '');
        const subRule = entry.slice(colonIdx + 1).trim().replace(/^['"]|['"]$/g, '');
        if (!key || !subRule) continue;
        const val = evaluateStringRule(ctx, subRule);
        if (val) {
          vars[key] = val;
        }
      }
      return '';
    })
    .trim();
}

function replaceGetDirectives(text: string, vars?: Record<string, string>): string {
  if (!text.includes('@get:')) return text;
  return text.replace(/@get:\{([^}]+)\}/gi, (_, key: string) => vars?.[key.trim()] ?? '');
}

function selectSingleStep(roots: AnyNode[], stepRaw: string): Element[] {
  const step = stepRaw.trim();
  const searchable = expandRoots(roots);
  if (!step) {
    return searchable.filter(isElement);
  }

  // Handle Legado index/exclude suffix:
  // - exclude: `li!0`, `p!0:-1`
  // - bracket index: `.chapters_frame[-1]`, `div[0]`, `li[0:5]` (ignore CSS attr selectors like `[href]`)
  // - dot index: `class.book-item.0`, `tag.li.-1`, `a.0`
  let selectorPart = step;
  let indexSpec = '';

  const exclIdx = step.indexOf('!');
  const bracketIdxMatch = /^(.*)\[(-?\d+(?::-?\d+)?)\]$/.exec(step);
  if (exclIdx > 0) {
    selectorPart = step.slice(0, exclIdx);
    indexSpec = step.slice(exclIdx);
  } else if (bracketIdxMatch) {
    selectorPart = bracketIdxMatch[1];
    indexSpec = bracketIdxMatch[2];
  } else {
    const tailMatch = /^(.*)\.(-?\d+(?::-?\d+)?)$/.exec(step);
    if (tailMatch) {
      selectorPart = tailMatch[1];
      indexSpec = tailMatch[2];
    }
  }

  let matched: Element[] = [];

  try {
    if (selectorPart.startsWith('class.')) {
      const cls = selectorPart
        .slice(6)
        .trim()
        .split(/\s+/)
        .filter(Boolean)
        .map((c) => `.${c}`)
        .join('');
      matched = cls ? (selectAll(cls, searchable) as Element[]) : [];
    } else if (selectorPart.startsWith('id.')) {
      const idName = selectorPart.slice(3).trim();
      matched = idName ? (selectAll(`#${idName}`, searchable) as Element[]) : [];
    } else if (selectorPart.startsWith('tag.')) {
      const tagName = selectorPart.slice(4).trim();
      matched = tagName ? (selectAll(tagName, searchable) as Element[]) : [];
    } else if (selectorPart.startsWith('text.')) {
      const needle = selectorPart.slice(5).trim();
      const allTags = selectAll('*', searchable) as Element[];
      matched = allTags.filter((el) => textContent(el).includes(needle));
    } else if (selectorPart === 'children') {
      for (const r of roots) {
        if ('children' in r && Array.isArray(r.children)) {
          for (const c of r.children) {
            if (isElement(c)) matched.push(c);
          }
        }
      }
    } else {
      matched = selectAll(selectorPart, searchable) as Element[];
    }
  } catch {
    matched = [];
  }

  return indexSpec ? applyIndexFilter(matched, indexSpec) : matched;
}

function extractFromElements(elements: Element[], extractor: string): string {
  const mode = extractor.toLowerCase();
  if (elements.length === 0) return '';

  if (mode === 'html' || mode === 'all') {
    return elements
      .map((el) =>
        el.name.toLowerCase() === 'img'
          ? getOuterHTML(el, { encodeEntities: 'utf8' })
          : getInnerHTML(el, { encodeEntities: 'utf8' })
      )
      .join('\n');
  }
  if (mode === 'text') {
    return elements
      .map((el) => textContent(el).trim())
      .filter(Boolean)
      .join('\n');
  }
  if (mode === 'owntext' || mode === 'textnodes') {
    const chunks: string[] = [];
    for (const el of elements) {
      for (const child of el.children) {
        if (child.type === 'text') {
          const t = child.data.trim();
          if (t) chunks.push(t);
        }
      }
    }
    return chunks.join('\n');
  }

  // Attribute extraction (@href, @src, @data-src, etc.) — join multiple for comic image lists!
  const attrs: string[] = [];
  for (const el of elements) {
    const val = getAttributeValue(el, extractor);
    if (val != null && val.trim()) {
      attrs.push(val.trim());
    }
  }
  return attrs.join('\n');
}

const HTML_TAG_NAMES = new Set([
  'a', 'p', 'li', 'ul', 'ol', 'dl', 'dt', 'dd', 'div', 'span', 'img', 'tr', 'td', 'th',
  'table', 'tbody', 'thead', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'section', 'article',
  'header', 'footer', 'nav', 'main', 'aside', 'body', 'html', 'b', 'i', 'em', 'strong',
  'small', 'font', 'center', 'figure', 'figcaption', 'br', 'hr', 'meta', 'link', 'option',
]);

function splitAtSteps(expr: string, allowExtractor = true): { steps: string[]; extractor: string } {
  let clean = expr.trim();
  if (clean.startsWith('@css:')) clean = clean.slice(5).trim();

  const parts = clean.split('@').map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) {
    return { steps: [], extractor: 'text' };
  }

  if (!allowExtractor) {
    return { steps: parts, extractor: 'text' };
  }

  const last = parts[parts.length - 1];
  const lastLower = last.toLowerCase();
  const looksLikeExtractor =
    parts.length > 1 &&
    (TERMINAL_EXTRACTORS.has(lastLower) ||
      (!HTML_TAG_NAMES.has(lastLower) &&
        /^[a-zA-Z][a-zA-Z0-9_-]*$/.test(last) &&
        !last.startsWith('class.') &&
        !last.startsWith('id.') &&
        !last.startsWith('tag.') &&
        !last.startsWith('text.')));

  if (looksLikeExtractor) {
    return { steps: parts.slice(0, -1), extractor: last };
  }

  // Single token like `@href`, `@text`, OR bare Legado `text` / `href` / `src` / `html` on current element!
  if (parts.length === 1 && (clean.startsWith('@') || TERMINAL_EXTRACTORS.has(lastLower))) {
    return { steps: [], extractor: parts[0] };
  }

  return { steps: parts, extractor: 'text' };
}

function evaluateHtmlElements(root: AnyNode, rawExpr: string): Element[] {
  const { steps } = splitAtSteps(rawExpr, false);
  let current: AnyNode[] = [root];

  for (const step of steps) {
    const next = selectSingleStep(current, step);
    current = next;
    if (current.length === 0) break;
  }

  return current.filter(isElement);
}

function evaluateHtmlString(root: AnyNode, rawExpr: string): string {
  const trimmed = rawExpr.trim();
  if (!trimmed) return '';

  // Support template syntax with embedded {{...}}
  if (trimmed.includes('{{') && trimmed.includes('}}')) {
    return trimmed.replace(/\{\{([^}]+)\}\}/g, (_, inner: string) =>
      evaluateHtmlString(root, inner.trim())
    );
  }

  const { steps, extractor } = splitAtSteps(trimmed);
  let current: AnyNode[] = [root];

  for (const step of steps) {
    current = selectSingleStep(current, step);
    if (current.length === 0) return '';
  }

  const elements = current.filter(isElement);
  return extractFromElements(elements, extractor);
}

// --- Public Evaluation API (supports `||` fallback, `&&` concat, `##regex##rep`) ---

function evaluateSingleListExpr(ctx: EvalContext, singleRule: string): EvalContext[] {
  let trimmed = singleRule.trim();
  if (!trimmed) return [];

  // Legado leading `-` reverses the matched list (common in comic TOCs like `-$.data.*`, `-.detail-list@a`)
  let reverseOrder = false;
  if (trimmed.startsWith('-') && trimmed.length > 1) {
    reverseOrder = true;
    trimmed = trimmed.slice(1).trim();
  }

  let items: EvalContext[] = [];

  if (ctx.kind === 'json' || trimmed.startsWith('$.') || /^@json:/i.test(trimmed)) {
    const root = ctx.kind === 'json' ? ctx.jsonValue : undefined;
    if (root === undefined) return [];
    const matched = queryJsonPath(root, trimmed);
    const flattened: unknown[] = [];
    for (const item of matched) {
      if (Array.isArray(item)) flattened.push(...item);
      else if (item != null) flattened.push(item);
    }
    items = flattened.map((jsonValue) => ({
      kind: 'json',
      jsonValue,
      rawText: ctx.rawText,
      baseUrl: ctx.baseUrl,
      vars: ctx.vars,
    }));
  } else if (ctx.htmlNode) {
    const elements = evaluateHtmlElements(ctx.htmlNode, trimmed);
    items = elements.map((el) => ({
      kind: 'html',
      htmlNode: el,
      rawText: ctx.rawText,
      baseUrl: ctx.baseUrl,
      vars: ctx.vars,
    }));
  }

  return reverseOrder ? items.reverse() : items;
}

/**
 * Evaluates a list rule (e.g. `ruleSearch.bookList`, `ruleToc.chapterList`)
 * and returns child EvalContext items.
 */
const MAX_RULE_EVAL_DEPTH = 12;

export function evaluateListRule(ctx: EvalContext, rule?: string, depth = 0): EvalContext[] {
  if (!rule || !rule.trim() || depth > MAX_RULE_EVAL_DEPTH) return [];
  const afterPut = processPutDirectives(ctx, rule);
  const { mainRule, trailingJs } = splitRuleWithTrailingJs(afterPut);
  if (!mainRule) return [];

  // Handle `||` fallback
  if (mainRule.includes('||')) {
    for (const branch of mainRule.split('||')) {
      const items = evaluateListRule(ctx, branch, depth + 1);
      if (items.length > 0) return items;
    }
    return [];
  }

  // Handle `&&` concat
  if (mainRule.includes('&&')) {
    const combined: EvalContext[] = [];
    for (const branch of mainRule.split('&&')) {
      combined.push(...evaluateListRule(ctx, branch, depth + 1));
    }
    return combined;
  }

  const baseItems = evaluateSingleListExpr(ctx, mainRule);

  // If trailing pure JS transforms a JSON array into mapped `{ text, url }` items (e.g. 光社漫畫)
  if (trailingJs && baseItems.length > 0 && baseItems[0].kind === 'json') {
    const rawJsonList = baseItems.map((b) => b.jsonValue);
    const transformed = runSimpleLegadoJs(trailingJs, {
      result: JSON.stringify(rawJsonList),
      src: ctx.rawText ?? '',
      baseUrl: ctx.baseUrl,
      vars: ctx.vars ?? (ctx.vars = {}),
    });
    if (Array.isArray(transformed) && transformed.length > 0) {
      return transformed.map((jsonValue) => ({
        kind: 'json',
        jsonValue,
        rawText: ctx.rawText,
        baseUrl: ctx.baseUrl,
        vars: ctx.vars,
      }));
    }
  }

  return baseItems;
}

/**
 * Evaluates a string rule (e.g. `name`, `author`, `bookUrl`, `content`)
 * supporting `@put`/`@get`, pure-JS `@js:`/`<js>`, `||`, `&&`, `##regex##replacement`, CSS, and JSONPath.
 */
export function evaluateStringRule(ctx: EvalContext, rule?: string, depth = 0): string {
  if (!rule || !rule.trim() || depth > MAX_RULE_EVAL_DEPTH) return '';
  const afterPut = processPutDirectives(ctx, rule);
  const { mainRule, trailingJs, leadingOnlyJs } = splitRuleWithTrailingJs(afterPut);

  if (leadingOnlyJs) {
    const jsOut = runSimpleLegadoJs(leadingOnlyJs, {
      result: ctx.rawText ?? '',
      src: ctx.rawText ?? '',
      baseUrl: ctx.baseUrl,
      vars: ctx.vars ?? (ctx.vars = {}),
    });
    return replaceGetDirectives(jsOut == null ? '' : String(jsOut), ctx.vars).trim();
  }

  if (!mainRule) return '';

  const resolvedRule = replaceGetDirectives(mainRule, ctx.vars);

  // Legado literal baseUrl / bookUrl references
  if (resolvedRule === 'bookUrl' || resolvedRule === 'baseUrl' || resolvedRule === '{baseUrl}' || resolvedRule === '{{baseUrl}}') {
    return ctx.baseUrl;
  }

  if (resolvedRule.includes('||')) {
    for (const branch of resolvedRule.split('||')) {
      const val = evaluateStringRule(ctx, branch, depth + 1);
      if (val.trim()) return val.trim();
    }
    return '';
  }

  if (resolvedRule.includes('&&')) {
    const pieces: string[] = [];
    for (const branch of resolvedRule.split('&&')) {
      const val = evaluateStringRule(ctx, branch, depth + 1);
      if (val.trim()) pieces.push(val.trim());
    }
    return pieces.join('\n');
  }

  const { expr, regexParts } = splitRuleAndRegex(resolvedRule);
  let value = '';

  if (ctx.kind === 'json' || expr.startsWith('$.') || /^@json:/i.test(expr)) {
    value = evaluateJsonString(ctx.jsonValue, expr);
  } else if (ctx.htmlNode) {
    value = evaluateHtmlString(ctx.htmlNode, expr);
  }

  if (regexParts.length > 0) {
    value = applyLegadoRegex(value, regexParts);
  }

  if (trailingJs) {
    const jsOut = runSimpleLegadoJs(trailingJs, {
      result: value,
      src: ctx.rawText ?? '',
      baseUrl: ctx.baseUrl,
      vars: ctx.vars ?? (ctx.vars = {}),
    });
    if (jsOut != null && typeof jsOut !== 'object') {
      value = String(jsOut);
    }
  }

  return replaceGetDirectives(value, ctx.vars).trim();
}
