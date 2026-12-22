import { describe, expect, it } from 'vitest';

import {
  buildAzureSsml,
  buildAzureTtsEndpoint,
  formatProsodyRate,
  resolveSupportedStyle,
} from '../src/engine/azureTtsConfig';
import {
  buildCacheOrder,
  mergeOnlineTocWithExistingCache,
} from '../src/engine/chapterCachePlanner';
import { buildEdgeTtsWsUrl, generateSecMsGecV2 } from '../src/engine/edgeTtsDrm';
import { decodeResponseBuffer } from '../src/engine/httpClient';
import { runSimpleLegadoJs } from '../src/engine/jsRunner';
import { decodeGbkBytes } from '../src/utils/gbkDecoder';
import { getSplashPeriod } from '../src/utils/splashTime';
import {
  computeVerticalOverscroll,
  evaluateOverscrollRelease,
} from '../src/utils/verticalOverscroll';
import { parseLegadoSourceJson } from '../src/engine/legadoImporter';
import { purifyChapterContent } from '../src/engine/purifier';
import {
  buildPageTtsSegments,
  getPageSpeechText,
  paginateChapter,
} from '../src/parsers/paginator';
import {
  extractBookTitleFromFilename,
  parseTxtToChapters,
} from '../src/parsers/txtParser';
import type { Chapter, ReplaceRule } from '../src/types/models';

describe('TXT chapter parser', () => {
  it('splits Chinese chapter headings and keeps substantial prologue', () => {
    const sample = [
      '这是一段足够长的楔子说明文字，用于测试在第一章出现之前如果存在较长引子文本时能够被自动保留下来而不会被误删。',
      '',
      '第一章 绯红',
      '痛！好痛！头好痛！',
      '一缕绯红的月光透过玻璃窗洒进来。',
      '',
      '第二章 情况',
      '周明瑞翻身坐起。',
    ].join('\n');

    const chapters = parseTxtToChapters(sample);
    expect(chapters).toHaveLength(3);
    expect(chapters[0].title).toBe('序言 / 引子');
    expect(chapters[1].title).toBe('第一章 绯红');
    expect(chapters[1].content).toContain('一缕绯红的月光');
    expect(chapters[2].title).toBe('第二章 情况');
  });

  it('chunks unstructured TXT without headings into manageable sections', () => {
    const para = '这是一段没有章节标题的纯文本小说内容测试段落。'.repeat(25);
    const bigText = Array.from({ length: 12 }, () => para).join('\n\n');
    const chapters = parseTxtToChapters(bigText);
    expect(chapters.length).toBeGreaterThan(1);
    expect(chapters[0].title).toBe('第 1 节');
  });

  it('extracts clean title from filename', () => {
    expect(extractBookTitleFromFilename('诡秘之主_精校版.txt')).toBe('诡秘之主 精校版');
  });
});

describe('Purification engine', () => {
  it('removes matched ads and safely ignores malformed regex rules', () => {
    const rules: ReplaceRule[] = [
      {
        id: '1',
        name: 'clean url',
        pattern: 'www\\.[a-z]+\\.com',
        replacement: '',
        isRegex: true,
        enabled: true,
        scope: 'global',
      },
      {
        id: '2',
        name: 'bad regex',
        pattern: '[unclosed(',
        replacement: '',
        isRegex: true,
        enabled: true,
        scope: 'global',
      },
      {
        id: '3',
        name: 'disabled',
        pattern: '保留我',
        replacement: '',
        isRegex: false,
        enabled: false,
        scope: 'global',
      },
    ];

    const cleaned = purifyChapterContent('正文开始 www.testad.com 保留我\n\n\n\n第二段', rules);
    expect(cleaned).not.toContain('www.testad.com');
    expect(cleaned).toContain('保留我');
    expect(cleaned).toBe('正文开始  保留我\n\n第二段');
  });
});

describe('Legado 3.0 book source importer', () => {
  it('imports novel and comic sources with mapped types and rule summary', () => {
    const payload = JSON.stringify([
      {
        bookSourceName: '示例小说源',
        bookSourceUrl: 'https://novel.example.com',
        bookSourceGroup: '主力',
        bookSourceType: 0,
        ruleSearch: { bookList: '.item', name: 'a@text' },
        ruleContent: { content: '#content@html##广告##' },
      },
      {
        bookSourceName: '示例漫画源',
        bookSourceUrl: 'https://comic.example.com',
        bookSourceType: 2,
        ruleSearch: { bookList: '$.data.list[*]' },
      },
    ]);

    const parsed = parseLegadoSourceJson(payload);
    expect(parsed).toHaveLength(2);
    expect(parsed[0].bookType).toBe('novel');
    expect(parsed[0].ruleSummary).toContain('Regex');
    expect(parsed[1].bookType).toBe('comic');
    expect(parsed[1].ruleSummary).toContain('JSONPath');
  });
});

describe('Paginator', () => {
  it('splits a long chapter cleanly across multiple pages', () => {
    const content = Array.from(
      { length: 20 },
      (_, i) => `第${i + 1}段：窗外风声渐息，云层裂开一道细缝，几颗冷冽的寒星悄然垂落天际，照亮了石阶上的薄雪。`
    ).join('\n\n');

    const pages = paginateChapter('第一章 测试分页', content, {
      width: 375,
      height: 540,
      fontSize: 18,
      lineHeight: 1.8,
      horizontalPadding: 20,
    });

    expect(pages.length).toBeGreaterThan(2);
    expect(pages[0].isFirstPageOfChapter).toBe(true);
    expect(pages[1].isFirstPageOfChapter).toBe(false);
    expect(pages.every((p) => p.lines.length > 0)).toBe(true);

    const firstPageSpeech = getPageSpeechText(pages[0]);
    const secondPageSpeech = getPageSpeechText(pages[1]);
    expect(firstPageSpeech).toContain('第一章 测试分页');
    expect(firstPageSpeech).toContain('第1段');
    expect(secondPageSpeech).not.toContain('第一章 测试分页');
    expect(secondPageSpeech).not.toContain('第1段');
    expect(secondPageSpeech.length).toBeGreaterThan(0);

    const firstSegments = buildPageTtsSegments(pages[0]);
    expect(firstSegments.length).toBeGreaterThan(2);
    expect(firstSegments[0].isTitle).toBe(true);
    expect(firstSegments[0].text).toBe('第一章 测试分页');
    for (const seg of firstSegments.slice(1)) {
      expect(seg.isTitle).toBe(false);
      const slice = pages[0].blocks[seg.blockIndex].text.slice(seg.startOffset, seg.endOffset);
      expect(slice).toBe(seg.text);
      expect(slice.startsWith('\u3000')).toBe(false);
    }

    const secondSegments = buildPageTtsSegments(pages[1]);
    expect(secondSegments.length).toBeGreaterThan(0);
    expect(secondSegments[0].isTitle).toBe(false);
    for (const seg of secondSegments) {
      const slice = pages[1].blocks[seg.blockIndex].text.slice(seg.startOffset, seg.endOffset);
      expect(slice).toBe(seg.text);
    }
  });
});

describe('Chapter cache ordering', () => {
  const makeChapters = (count: number, cachedIndices: number[] = []): Chapter[] =>
    Array.from({ length: count }, (_, i) => ({
      id: `b_ch_${i}`,
      bookId: 'b',
      chapterIndex: i,
      title: `第${i + 1}章`,
      url: `https://example.com/ch/${i}`,
      localPath: cachedIndices.includes(i) ? `/tmp/ch_${i}.txt` : null,
      wordCount: cachedIndices.includes(i) ? 1000 : 0,
      isCached: cachedIndices.includes(i),
    }));

  it('caches ahead 50 chapters from current index and skips already cached ones', () => {
    const chapters = makeChapters(80, [10, 12, 15]);
    const queue = buildCacheOrder(chapters, 10, 'ahead50');
    expect(queue[0].chapterIndex).toBe(11);
    expect(queue[queue.length - 1].chapterIndex).toBe(60);
    expect(queue.some((c) => c.chapterIndex === 10 || c.chapterIndex === 12 || c.chapterIndex === 15)).toBe(
      false
    );
    expect(queue).toHaveLength(48);
  });

  it('prioritizes upcoming chapters first then backfills earlier chapters for full-book cache', () => {
    const chapters = makeChapters(6, [1, 4]);
    const queue = buildCacheOrder(chapters, 3, 'all');
    expect(queue.map((c) => c.chapterIndex)).toEqual([3, 5, 0, 2]);
  });

  it('preserves existing cached chapters when re-opening a book from search with refreshed TOC', () => {
    const existing = makeChapters(4, [0, 2]);
    const refreshedToc = [
      { title: '第1章 改名', url: 'https://example.com/ch/0' },
      { title: '第2章', url: 'https://example.com/ch/1' },
      { title: '第3章', url: 'https://example.com/ch/2' },
      { title: '第4章', url: 'https://example.com/ch/3' },
      { title: '第5章 新增', url: 'https://example.com/ch/4' },
    ];
    const merged = mergeOnlineTocWithExistingCache('b', refreshedToc, existing);
    expect(merged).toHaveLength(5);
    expect(merged[0].isCached).toBe(true);
    expect(merged[0].localPath).toBe('/tmp/ch_0.txt');
    expect(merged[1].isCached).toBe(false);
    expect(merged[2].isCached).toBe(true);
    expect(merged[2].localPath).toBe('/tmp/ch_2.txt');
    expect(merged[4].isCached).toBe(false);
  });
});

describe('Azure TTS SSML builder', () => {
  it('builds valid SSML with XML escaping, prosody rate, and supported style', () => {
    const ssml = buildAzureSsml({
      text: '他说："A < B & C > D"',
      voice: 'zh-CN-XiaoxiaoNeural',
      style: 'narration-relaxed',
      rate: 1.2,
    });
    expect(ssml).toContain("voice name='zh-CN-XiaoxiaoNeural'");
    expect(ssml).toContain("style='narration-relaxed'");
    expect(ssml).toContain("rate='+20%'");
    expect(ssml).toContain('A &lt; B &amp; C &gt; D');
  });

  it('falls back to supported style and sanitizes region endpoint', () => {
    expect(resolveSupportedStyle('zh-CN-liaoning-XiaobeiNeural', 'narration-relaxed')).toBe('general');
    expect(formatProsodyRate(0.8)).toBe('-20%');
    expect(buildAzureTtsEndpoint(' EastAsia ')).toBe(
      'https://eastasia.tts.speech.microsoft.com/cognitiveservices/v1'
    );
  });
});

describe('Edge TTS DRM v2 token', () => {
  it('matches the reference Sec-MS-GEC v2 token bit-for-bit', () => {
    expect(generateSecMsGecV2(1700000000)).toBe(
      '2CD23A2CA0B2595A-F3C846C370E05F9CC83ACC5F995C5F5D87A4D0F14CE8936A0F902E64099E38A2'
    );
    const url = buildEdgeTtsWsUrl('abc123', 1700000000);
    expect(url).toContain('Sec-MS-GEC=2CD23A2CA0B2595A-F3C846C370E05F9CC83ACC5F995C5F5D87A4D0F14CE8936A0F902E64099E38A2');
    expect(url).toContain('Sec-MS-GEC-Version=2-');
  });
});

describe('Vertical overscroll chapter transition', () => {
  it('detects bottom pull, at-bottom upward flick, and top pull while avoiding mid-page misfires', () => {
    // Mid-chapter scroll must never trigger
    expect(
      evaluateOverscrollRelease({
        metrics: { offsetY: 500, contentHeight: 2000, layoutHeight: 800, velocityY: 2.5 },
        dragStartedAtBottom: false,
        dragStartedAtTop: false,
        armedState: 'idle',
        hasNextChapter: true,
        hasPrevChapter: true,
      })
    ).toBeNull();

    // Pulling 60px past bottom triggers next chapter
    const mBottom = { offsetY: 1260, contentHeight: 2000, layoutHeight: 800 };
    expect(computeVerticalOverscroll(mBottom).bottomOverscroll).toBe(60);
    expect(
      evaluateOverscrollRelease({
        metrics: mBottom,
        dragStartedAtBottom: false,
        dragStartedAtTop: false,
        armedState: 'ready_next',
        hasNextChapter: true,
        hasPrevChapter: true,
      })
    ).toBe('next');

    // Already at bottom + deliberate upward flick triggers next chapter even with small overscroll (Android/iOS)
    expect(
      evaluateOverscrollRelease({
        metrics: { offsetY: 1200, contentHeight: 2000, layoutHeight: 800, velocityY: 0.9 },
        dragStartedAtBottom: true,
        dragStartedAtTop: false,
        armedState: 'idle',
        hasNextChapter: true,
        hasPrevChapter: true,
      })
    ).toBe('next');

    // Short chapter (< 1 screen height) still triggers when pulled up past 0
    expect(
      evaluateOverscrollRelease({
        metrics: { offsetY: 58, contentHeight: 400, layoutHeight: 800 },
        dragStartedAtBottom: true,
        dragStartedAtTop: true,
        armedState: 'ready_next',
        hasNextChapter: true,
        hasPrevChapter: true,
      })
    ).toBe('next');

    // Pulling past top triggers prev chapter when available
    expect(
      evaluateOverscrollRelease({
        metrics: { offsetY: -72, contentHeight: 2000, layoutHeight: 800 },
        dragStartedAtBottom: false,
        dragStartedAtTop: true,
        armedState: 'ready_prev',
        hasNextChapter: true,
        hasPrevChapter: true,
      })
    ).toBe('prev');

    // Does not trigger when no next/prev chapter exists
    expect(
      evaluateOverscrollRelease({
        metrics: mBottom,
        dragStartedAtBottom: true,
        dragStartedAtTop: false,
        armedState: 'ready_next',
        hasNextChapter: false,
        hasPrevChapter: false,
      })
    ).toBeNull();
  });
});

describe('Splash day/night time-of-day selector', () => {
  it('picks day from 06:00 to 18:59 and night from 19:00 to 05:59', () => {
    expect(getSplashPeriod(new Date(2026, 0, 1, 5, 59))).toBe('night');
    expect(getSplashPeriod(new Date(2026, 0, 1, 6, 0))).toBe('day');
    expect(getSplashPeriod(new Date(2026, 0, 1, 12, 30))).toBe('day');
    expect(getSplashPeriod(new Date(2026, 0, 1, 18, 59))).toBe('day');
    expect(getSplashPeriod(new Date(2026, 0, 1, 19, 0))).toBe('night');
    expect(getSplashPeriod(new Date(2026, 0, 1, 23, 45))).toBe('night');
    expect(getSplashPeriod(new Date(2026, 0, 1, 0, 15))).toBe('night');
  });
});

describe('Pure-JS GBK decoder & HTTP charset auto-detection', () => {
  it('decodes GBK Chinese text cleanly via header, HTML meta, and mojibake fallback', () => {
    // GBK bytes for "求生游戏：诡秘之主"
    const gbkBytes = new Uint8Array([
      0xc7, 0xf3, 0xc9, 0xfa, 0xd3, 0xce, 0xcf, 0xb7, 0xa3, 0xba,
      0xb9, 0xee, 0xc3, 0xd8, 0xd6, 0xae, 0xd6, 0xf7,
    ]);
    expect(decodeGbkBytes(gbkBytes)).toBe('求生游戏：诡秘之主');

    // Explicit header charset=gbk
    expect(decodeResponseBuffer(gbkBytes, 'text/html; charset=gbk')).toBe('求生游戏：诡秘之主');

    // Missing header charset (auto-recovered via UTF-8 replacement-char fallback)
    expect(decodeResponseBuffer(gbkBytes, 'text/html')).toBe('求生游戏：诡秘之主');

    // Normal UTF-8 stays untouched
    const utf8Bytes = new TextEncoder().encode('相信的心就是你的魔法');
    expect(decodeResponseBuffer(utf8Bytes, 'text/html')).toBe('相信的心就是你的魔法');
  });
});

describe('Legado JS sandbox isolation', () => {
  it('prevents undeclared URL = ... assignments from clobbering globalThis.URL', () => {
    const originalUrlCtor = globalThis.URL;
    const out = runSimpleLegadoJs(
      `URL = '/v1/books?page={{page}}&with_top_comment=1&tags=';\nURL`,
      { result: '', src: '', baseUrl: 'https://example.com', vars: {} }
    );
    expect(out).toBe('/v1/books?page={{page}}&with_top_comment=1&tags=');
    expect(globalThis.URL).toBe(originalUrlCtor);
    expect(new URL('/reader/online_test', 'https://example.com').pathname).toBe(
      '/reader/online_test'
    );
  });
});
