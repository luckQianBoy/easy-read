export const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

export interface LegadoJsEnv {
  result: unknown;
  src: string;
  baseUrl: string;
  vars: Record<string, string>;
}

const RESERVED_OR_BOUND_NAMES = new Set([
  'result',
  'src',
  'baseUrl',
  'java',
  'globalThis',
  'window',
  'self',
  'global',
  'return',
  'var',
  'let',
  'const',
  'if',
  'else',
  'for',
  'while',
  'do',
  'switch',
  'case',
  'break',
  'continue',
  'try',
  'catch',
  'finally',
  'throw',
  'new',
  'typeof',
  'instanceof',
  'in',
  'of',
  'void',
  'delete',
  'function',
  'class',
  'this',
  'true',
  'false',
  'null',
  'undefined',
  'async',
  'await',
]);

/**
 * Finds identifiers assigned without `var`/`let`/`const` (e.g. `URL = '/v1/...'` or `a = result.trim()`)
 * so we can declare them locally inside a `'use strict'` function scope and prevent third-party
 * Legado scripts from EVER overwriting host globals like `globalThis.URL`!
 */
function collectBareAssignedIdentifiers(code: string): string[] {
  const found = new Set<string>();
  const re = /(?:^|[;\n{,(])\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*=(?![=>])/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(code)) !== null) {
    const name = match[1];
    if (!RESERVED_OR_BOUND_NAMES.has(name)) {
      found.add(name);
    }
  }
  return Array.from(found);
}

type CompiledLegadoFn = (
  r: unknown,
  s: string,
  b: string,
  j: Record<string, unknown>,
  gt: undefined,
  w: undefined,
  sf: undefined,
  g: undefined
) => unknown;

const MAX_COMPILED_FN_CACHE = 120;
const compiledFnCache = new Map<string, CompiledLegadoFn | null>();

function getOrCompileLegadoFn(cacheKey: string, body: string): CompiledLegadoFn | null {
  if (compiledFnCache.has(cacheKey)) {
    return compiledFnCache.get(cacheKey) ?? null;
  }
  let fn: CompiledLegadoFn | null = null;
  try {
    fn = new Function(
      'result',
      'src',
      'baseUrl',
      'java',
      'globalThis',
      'window',
      'self',
      'global',
      body
    ) as CompiledLegadoFn;
  } catch {
    fn = null;
  }
  if (compiledFnCache.size >= MAX_COMPILED_FN_CACHE) {
    const oldest = compiledFnCache.keys().next().value;
    if (oldest !== undefined) compiledFnCache.delete(oldest);
  }
  compiledFnCache.set(cacheKey, fn);
  return fn;
}

/**
 * Executes lightweight pure-JS Legado rule snippets (no Android JavaImporter/Packages)
 * operating on `result`, `src`, `baseUrl`, and `java.put/get/t2s/getWebViewUA/log`.
 * Always executes in `'use strict'` with shadowed global roots so scripts cannot pollute `globalThis`.
 */
export function runSimpleLegadoJs(jsCode: string, env: LegadoJsEnv): unknown {
  const code = jsCode.trim();
  if (!code || code.length > 6000) return env.result;
  // Skip scripts requiring Android Rhino Java packages, blocking calls, eval, or unbounded loops
  if (
    /(?:JavaImporter|Packages\.|java\.ajax|java\.post|java\.startBrowser|okhttp3|org\.jsoup|\beval\s*\(|\bFunction\s*\(|\bwhile\s*\(|source\.bookSourceComment)/i.test(
      code
    )
  ) {
    return env.result;
  }

  const javaShim = {
    put: (k: string, v: unknown) => {
      const s = v == null ? '' : String(v);
      env.vars[k] = s;
      return s;
    },
    get: (k: string) => env.vars[k] ?? '',
    t2s: (s: unknown) => (s == null ? '' : String(s)),
    s2t: (s: unknown) => (s == null ? '' : String(s)),
    getWebViewUA: () => DEFAULT_USER_AGENT,
    encodeURI: (s: unknown) => (s == null ? '' : encodeURI(String(s))),
    log: () => undefined,
    toast: () => undefined,
    longToast: () => undefined,
  };

  // 1. Fast path: single expression (including multiline `JSON.stringify({\n...\n})`)
  const withoutTrailingSemi = code.replace(/;+\s*$/, '');
  const exprHasBareAssign = collectBareAssignedIdentifiers(withoutTrailingSemi).length > 0;
  if (!exprHasBareAssign) {
    const exprFn = getOrCompileLegadoFn(
      `expr:${withoutTrailingSemi}`,
      `'use strict';\nreturn (\n${withoutTrailingSemi}\n);`
    );
    if (exprFn) {
      try {
        const out = exprFn(
          env.result,
          env.src,
          env.baseUrl,
          javaShim,
          undefined,
          undefined,
          undefined,
          undefined
        );
        return out !== undefined ? out : env.result;
      } catch {
        return env.result;
      }
    }
  }

  const lines = code
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0 && !l.trim().startsWith('//'));
  if (lines.length === 0) return env.result;

  // 2. Multi-statement script: convert final bare expression line into `return (...)`
  const lastIdx = lines.length - 1;
  const lastLine = lines[lastIdx].trim();
  const isControlOrDecl =
    /^(?:return\b|var\b|let\b|const\b|if\b|for\b|while\b|switch\b|try\b|\}|function\b)/.test(
      lastLine
    );
  const bodyLines = [...lines];
  if (!isControlOrDecl) {
    bodyLines[lastIdx] = `return (${lastLine.replace(/;+$/, '')});`;
  } else if (!/\breturn\b/.test(code)) {
    bodyLines.push('return result;');
  }

  const localNames = collectBareAssignedIdentifiers(code);
  const localDecls = localNames.length > 0 ? `var ${localNames.join(', ')};\n` : '';
  const body = `'use strict';\n${localDecls}${bodyLines.join('\n')}`;
  const fn = getOrCompileLegadoFn(`stmt:${body}`, body);
  if (!fn) return env.result;

  try {
    const out = fn(
      env.result,
      env.src,
      env.baseUrl,
      javaShim,
      undefined,
      undefined,
      undefined,
      undefined
    );
    return out !== undefined ? out : env.result;
  } catch {
    return env.result;
  }
}
