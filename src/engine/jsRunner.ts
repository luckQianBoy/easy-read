export const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

export interface LegadoJsEnv {
  result: unknown;
  src: string;
  baseUrl: string;
  vars: Record<string, string>;
}

/**
 * Executes lightweight pure-JS Legado rule snippets (no Android JavaImporter/Packages)
 * operating on `result`, `src`, `baseUrl`, and `java.put/get/t2s/getWebViewUA/log`.
 */
export function runSimpleLegadoJs(jsCode: string, env: LegadoJsEnv): unknown {
  const code = jsCode.trim();
  if (!code) return env.result;
  // Skip scripts requiring Android Rhino Java packages or synchronous blocking java.ajax/post
  if (/(?:JavaImporter|Packages\.|java\.ajax|java\.post|java\.startBrowser|okhttp3)/i.test(code)) {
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
  try {
    const exprFn = new Function(
      'result',
      'src',
      'baseUrl',
      'java',
      `return (\n${withoutTrailingSemi}\n);`
    ) as (r: unknown, s: string, b: string, j: typeof javaShim) => unknown;
    try {
      const out = exprFn(env.result, env.src, env.baseUrl, javaShim);
      return out !== undefined ? out : env.result;
    } catch {
      return env.result;
    }
  } catch {
    // Not a single expression — execute as multi-statement script below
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

  try {
    // Legado Rhino scripts frequently assign undeclared variables (e.g. `a = result.replace(...)`),
    // so run in standard non-strict function scope with isolated arguments.
    const fn = new Function(
      'result',
      'src',
      'baseUrl',
      'java',
      bodyLines.join('\n')
    ) as (r: unknown, s: string, b: string, j: typeof javaShim) => unknown;
    const out = fn(env.result, env.src, env.baseUrl, javaShim);
    return out !== undefined ? out : env.result;
  } catch {
    return env.result;
  }
}
