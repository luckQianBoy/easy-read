import { afterEach, describe, expect, it } from 'vitest';

import {
  executeLegadoRequest,
  parseSourceHeaders,
  sanitizeHttpHeadersForFetch,
  sanitizeRequestUrlForFetch,
} from '@/engine/httpClient';
import { runSimpleLegadoJs } from '@/engine/jsRunner';
import { createEvalContext, evaluateStringRule } from '@/engine/ruleParser';
import { mergeStableSourceCandidates } from '@/utils/sourceCandidateMerge';
import {
  computeVerticalOverscroll,
  evaluateTouchEdgePull,
} from '@/utils/verticalOverscroll';

describe('Android safety guards (OkHttp header/URL sanitization, RN XHR & vertical edge pull)', () => {
  const originalXhr = globalThis.XMLHttpRequest;
  const originalFileReader = globalThis.FileReader;
  const originalNavigatorDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

  afterEach(() => {
    globalThis.XMLHttpRequest = originalXhr;
    globalThis.FileReader = originalFileReader;
    if (originalNavigatorDesc) {
      Object.defineProperty(globalThis, 'navigator', originalNavigatorDesc);
    }
  });

  it('sanitizes non-ASCII headers and CR/LF control chars to prevent Android OkHttp crashes', () => {
    const clean = sanitizeHttpHeadersForFetch({
      Referer: 'https://example.com/search?q=龙袍下的她',
      'User-Agent': 'Mozilla/5.0\r\nInjected: bad',
      Cookie: 'sid=abc; 中文=123',
      'Invalid Header Name': 'ignored',
    });

    expect(clean.Referer).toBe('https://example.com/search?q=%E9%BE%99%E8%A2%8D%E4%B8%8B%E7%9A%84%E5%A5%B9');
    expect(clean['User-Agent']).not.toContain('\r');
    expect(clean['User-Agent']).not.toContain('\n');
    expect(clean.Cookie).toBe('sid=abc; =123');
    expect(clean['Invalid Header Name']).toBeUndefined();
  });

  it('handles object-valued Legado header fields safely without throwing', () => {
    const parsed = parseSourceHeaders({ 'User-Agent': 'CustomUA', proxy: 'ignored' }, 'https://a.com');
    expect(parsed).toEqual({ 'User-Agent': 'CustomUA' });
  });

  it('sanitizes spaces and stray braces in Legado URLs safely', () => {
    expect(sanitizeRequestUrlForFetch('https://a.com/s?q=hello world&x={1}')).toBe(
      'https://a.com/s?q=hello%20world&x=%7B1%7D'
    );
    expect(sanitizeRequestUrlForFetch('javascript:alert(1)')).toBe('');
  });

  it('handles non-standard HTTP status codes (600/999/0) and closes native RN blobs safely', async () => {
    let closedCount = 0;
    let capturedWithCredentials: boolean | null = null;
    let capturedTimeout = 0;

    class MockRnXhr {
      status = 601;
      responseURL = 'https://waf.example.com/search';
      responseType = '';
      withCredentials = true;
      timeout = 0;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      ontimeout: (() => void) | null = null;
      onabort: (() => void) | null = null;
      response = {
        size: 128,
        close: () => {
          closedCount++;
        },
      };
      open() {}
      setRequestHeader() {}
      getResponseHeader(name: string) {
        return name.toLowerCase() === 'content-type' ? 'text/html' : '128';
      }
      abort() {}
      send() {
        capturedWithCredentials = this.withCredentials;
        capturedTimeout = this.timeout;
        queueMicrotask(() => this.onload?.());
      }
    }

    class MockFileReader {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      result: string | null = null;
      readAsText() {
        this.result = '<html>ok</html>';
        queueMicrotask(() => this.onload?.());
      }
    }

    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { product: 'ReactNative' },
    });
    globalThis.XMLHttpRequest = MockRnXhr as unknown as typeof XMLHttpRequest;
    globalThis.FileReader = MockFileReader as unknown as typeof FileReader;

    const res = await executeLegadoRequest(
      { url: 'https://waf.example.com/search', method: 'GET', headers: {} },
      4000
    );

    expect(res.status).toBe(601);
    expect(res.text).toBe('');
    expect(closedCount).toBe(1);
    expect(capturedWithCredentials).toBe(false);
    expect(capturedTimeout).toBe(4000);
  });

  it('rejects dangerous Legado JS snippets and strips bloated style/svg blocks before DOM parse', () => {
    const out = runSimpleLegadoJs('while(true) {}', {
      result: 'safe',
      src: '',
      baseUrl: 'https://example.com',
      vars: {},
    });
    expect(out).toBe('safe');

    const ctx = createEvalContext(
      '<html><style>.x{color:red}</style><svg><path d="M0 0"/></svg><div class="title">龙袍下的她</div></html>',
      'https://example.com'
    );
    expect(evaluateStringRule(ctx, '.title@text')).toBe('龙袍下的她');
    expect(ctx.rawText).not.toContain('<style>');
    expect(ctx.rawText).not.toContain('<svg>');
  });

  it('merges multiple candidates from the same sourceId without crashing (龙袍下的她 regression)', () => {
    const prev = [
      {
        sourceId: 'src_yangshizi',
        sourceName: '洋柿子',
        bookType: 'novel' as const,
        title: '龙袍下的她',
        author: '黛妃',
        bookUrl: 'https://www.talebed.com/detail?id=726421',
        coverUrl: null,
        intro: '',
        latestChapter: '第73章',
        kind: '',
        latencyMs: 0,
      },
    ];
    const incoming = [
      {
        sourceId: 'src_lashuku',
        sourceName: '辣书库',
        bookType: 'novel' as const,
        title: '龙袍下的她',
        author: '黛妃',
        bookUrl: 'https://lashuku.example/1',
        coverUrl: null,
        intro: '',
        latestChapter: '第73章',
        kind: '',
        latencyMs: 420,
      },
      {
        sourceId: 'src_lashuku',
        sourceName: '辣书库',
        bookType: 'novel' as const,
        title: '龙袍下的她',
        author: '楚娈',
        bookUrl: 'https://lashuku.example/2',
        coverUrl: null,
        intro: '',
        latestChapter: '第12章',
        kind: '',
        latencyMs: 420,
      },
    ];

    const merged = mergeStableSourceCandidates(prev, incoming);
    expect(merged).toHaveLength(3);
    expect(merged[0].sourceId).toBe('src_yangshizi');
    expect(merged[1].bookUrl).toBe('https://lashuku.example/1');
    expect(merged[2].bookUrl).toBe('https://lashuku.example/2');
  });

  it('triggers prev-chapter on pull down at top and next-chapter on pull up at bottom', () => {
    const atTop = computeVerticalOverscroll({ offsetY: 0, contentHeight: 3000, layoutHeight: 800 });
    expect(atTop.isAtTop).toBe(true);
    expect(atTop.isAtBottom).toBe(false);

    const atBottom = computeVerticalOverscroll({ offsetY: 2200, contentHeight: 3000, layoutHeight: 800 });
    expect(atBottom.isAtBottom).toBe(true);
    expect(atBottom.isAtTop).toBe(false);

    expect(
      evaluateTouchEdgePull({
        pullUpPx: 60,
        pullDownPx: 0,
        horizontalDriftPx: 5,
        hasNextChapter: true,
        hasPrevChapter: true,
      })
    ).toBe('ready_next');

    expect(
      evaluateTouchEdgePull({
        pullUpPx: 0,
        pullDownPx: 75,
        horizontalDriftPx: 5,
        hasNextChapter: true,
        hasPrevChapter: true,
      })
    ).toBe('ready_prev');
  });
});
