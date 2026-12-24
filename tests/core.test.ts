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
import {
  buildChapterTtsTimeline,
  computeChapterElapsedSeconds,
  findSegmentIndexAtChapterTime,
  pickLockScreenLyricAtProgress,
  splitLockScreenLyricLines,
} from '../src/utils/lockScreenLyrics';
import {
  filterTocChapters,
  formatChapterProgressFooter,
  formatReaderClock,
} from '../src/utils/readerChrome';
import { resolveReaderFontFamily } from '../src/utils/readerFonts';
import {
  buildLastNDaysChart,
  computeStreakDays,
  formatStudyDuration,
  pickDianaStudyQuote,
} from '../src/utils/readingStats';
import {
  clampSleepTimerMinutes,
  consumeChapterForSleepTimer,
  createChapterSleepTimer,
  createTimeSleepTimer,
  extendTimeSleepTimer,
  formatSleepTimerShortLabel,
  getSleepTimerRemainingMs,
  markSleepTimerWaitingSentenceEnd,
  pauseSleepTimer,
  resumeSleepTimer,
} from '../src/utils/sleepTimer';
import {
  relocateChapterStorageUri,
  relocateComicManifestUris,
} from '../src/utils/storagePath';
import { getSplashPeriod } from '../src/utils/splashTime';
import {
  computeVerticalOverscroll,
  evaluateOverscrollRelease,
} from '../src/utils/verticalOverscroll';
import { parseLegadoSourceJson } from '../src/engine/legadoImporter';
import { purifyChapterContent } from '../src/engine/purifier';
import { htmlToReadableText } from '../src/engine/ruleParser';
import {
  planSourceConsolidation,
  reconcileSubscriptionsWithSources,
} from '../src/engine/sourceCleaner';
import {
  attachJmScrambleTag,
  computeJmDescrambleStrips,
  extractJmScrambleRowsFromModifyScript,
  parseJmScrambleTag,
} from '../src/utils/jmScramble';
import {
  buildChapterTtsSegments,
  buildPageTtsSegments,
  findFirstSegmentIndexForPage,
  findFirstSegmentIndexForParagraph,
  findPageIndexForSegment,
  getPageSpeechText,
  paginateChapter,
  resolveHighlightForPage,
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

  it('keeps cross-page sentences intact in chapter-level TTS and resolves exact page/scroll highlights', () => {
    const content = [
      '像菩萨低眉又像精怪撩拨。',
      '她鬼使神差，仰头便吻了上去。',
      '因此，严格来算，两次接吻都是戚林漪主动的。',
      '此刻两人第二次缠吻在一起，节奏比前一次更和缓，但也显得更加缱绻，戚林漪耳边全是低沉平稳的呼吸声。',
    ].join('\n\n');

    // Reproduce the exact screenshot line wrap ("...戚林漪主" at bottom of page 0, "动的。" at top of page 1)
    const pages = paginateChapter('第十二章 缠吻', content, {
      width: 340,
      height: 212,
      fontSize: 20,
      lineHeight: 1.8,
      horizontalPadding: 20,
      measuredParagraphs: [
        ['\u3000\u3000像菩萨低眉又像精怪撩拨。'],
        ['\u3000\u3000她鬼使神差，仰头便吻了上去。'],
        ['\u3000\u3000因此，严格来算，两次接吻都是戚林漪主', '动的。'],
        [
          '\u3000\u3000此刻两人第二次缠吻在一起，节奏比前一',
          '次更和缓，但也显得更加缱绻，戚林漪耳边全',
          '是低沉平稳的呼吸声。',
        ],
      ],
    });

    const splitBlock = pages.flatMap((p) => p.blocks).find((b) => b.paraIndex === 2 && b.isSplitEnd);
    expect(splitBlock).toBeDefined();

    const segments = buildChapterTtsSegments('第十二章 缠吻', content);
    const targetSeg = segments.find((s) => s.paraIndex === 2);
    expect(targetSeg).toBeDefined();
    // Never splits "主动的" across page boundary!
    expect(targetSeg!.text).toBe('因此，严格来算，两次接吻都是戚林漪主动的。');
    expect(targetSeg!.paraStartOffset).toBe(0);
    expect(targetSeg!.paraEndOffset).toBe('因此，严格来算，两次接吻都是戚林漪主动的。'.length);

    // Every page holding a piece of paragraph 2 gets exact non-overlapping highlight bounds
    const matchingPages = pages.filter((p) => p.blocks.some((b) => b.paraIndex === 2));
    expect(matchingPages.length).toBeGreaterThanOrEqual(2);
    const reconstructed = matchingPages
      .map((p) => {
        const hl = resolveHighlightForPage(targetSeg!, p);
        expect(hl).not.toBeNull();
        expect(hl!.paraIndex).toBe(2);
        return p.blocks[hl!.blockIndex].text.slice(hl!.startOffset, hl!.endOffset);
      })
      .join('');
    expect(reconstructed).toBe('因此，严格来算，两次接吻都是戚林漪主动的。');

    // Page/paragraph jump helpers map deterministically
    const pageForTarget = findPageIndexForSegment(pages, targetSeg!);
    expect(pageForTarget).toBeGreaterThanOrEqual(0);
    expect(findFirstSegmentIndexForParagraph(segments, 2)).toBe(segments.indexOf(targetSeg!));
    const segIdxPage1 = findFirstSegmentIndexForPage(pages, segments, 1);
    expect(segIdxPage1).toBeGreaterThan(0);
  });

  it('groups long multi-sentence paragraphs into smooth semantic TTS chunks without tiny orphan tails', () => {
    const longPara =
      '“你真的打算今夜动身？”林澈握紧剑柄，目光穿过重重雨幕望向城楼。“再不走就来不及了。”苏晚将密信收入袖中，声音却出奇地平静。雨点打在青石板上发出细密声响，远处隐约传来更夫的梆子声，三更已过，整座长安城仿佛都沉入了一场深不见底的梦境。他沉默片刻，终究还是点了点头。';
    const segments = buildChapterTtsSegments('', longPara);
    expect(segments.length).toBe(2);
    expect(segments.every((s) => s.text.length >= 25 && s.text.length <= 118)).toBe(true);
    expect(segments.map((s) => s.text).join('')).toBe(longPara);
    for (const seg of segments) {
      expect(longPara.slice(seg.paraStartOffset, seg.paraEndOffset)).toBe(seg.text);
    }
  });

  it('repairs HTML source line-wraps inside <p> tags and recovers space-indented paragraphs', () => {
    const wrappedHtml =
      '<p>因此，严格来算，两次接吻都是戚林漪主\n动的。</p><p>此刻两人第二次缠吻在一起。</p>';
    expect(htmlToReadableText(wrappedHtml)).toBe(
      '因此，严格来算，两次接吻都是戚林漪主动的。\n\n此刻两人第二次缠吻在一起。'
    );

    const biqugeHtml = '<div id="content">第一段结束。<br/>\n<br/>第二段开始。</div>';
    expect(htmlToReadableText(biqugeHtml)).toBe('第一段结束。\n\n第二段开始。');

    const singleDivNewlines = '<div id="content">\n第一段\n第二段\n第三段\n</div>';
    expect(htmlToReadableText(singleDivNewlines)).toBe('第一段\n\n第二段\n\n第三段');

    const spaceGlued = '第一段话结束。\u3000\u3000第二段话开始。    第三段话结尾。';
    expect(htmlToReadableText(spaceGlued)).toBe('第一段话结束。\n\n第二段话开始。\n\n第三段话结尾。');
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
    expect(formatProsodyRate(2.5)).toBe('+150%');
    expect(formatProsodyRate(1.15)).toBe('+15%');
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

describe('Lock Screen & Dynamic Island live lyrics helper', () => {
  it('splits multi-sentence TTS segments into readable lines and tracks audio progress by char weight', () => {
    const shortSeg = '因此，严格来算，两次接吻都是戚林漪主动的。';
    expect(splitLockScreenLyricLines(shortSeg)).toEqual([shortSeg]);

    const multiSeg =
      '“退后！”白衣剑修眸色骤冷，指尖在剑脊轻轻一弹。刹那间，清越剑鸣响彻云海，三千道青色剑气自虚空倒垂而下！';
    const lines = splitLockScreenLyricLines(multiSeg);
    expect(lines.length).toBeGreaterThanOrEqual(2);
    expect(lines.join('')).toBe(multiSeg);
    expect(pickLockScreenLyricAtProgress(lines, 0)).toBe(lines[0]);
    expect(pickLockScreenLyricAtProgress(lines, 0.99)).toBe(lines[lines.length - 1]);
  });

  it('builds a monotonic whole-chapter timeline and maps Lock Screen seek positions back to segments', () => {
    const segs = [
      { text: '第一章 序幕' },
      { text: '像菩萨低眉又像精怪撩拨。' },
      { text: '因此，严格来算，两次接吻都是戚林漪主动的。' },
      { text: '此刻两人第二次缠吻在一起，节奏比前一次更和缓，但也显得更加缱绻，戚林漪耳边全是低沉平稳的呼吸声。' },
    ];
    const timeline1x = buildChapterTtsTimeline(segs, 1.0);
    const timeline2x = buildChapterTtsTimeline(segs, 2.0);
    expect(timeline1x.segStarts).toHaveLength(4);
    expect(timeline1x.totalSeconds).toBeGreaterThan(timeline2x.totalSeconds);
    expect(computeChapterElapsedSeconds(timeline1x, 0, 0)).toBe(0);
    expect(computeChapterElapsedSeconds(timeline1x, 3, 1)).toBeCloseTo(timeline1x.totalSeconds, 1);

    // Seeking to start, middle, and end maps cleanly to exact segments
    expect(findSegmentIndexAtChapterTime(timeline1x, 0)).toBe(0);
    expect(findSegmentIndexAtChapterTime(timeline1x, timeline1x.segStarts[2] + 0.5)).toBe(2);
    expect(findSegmentIndexAtChapterTime(timeline1x, timeline1x.totalSeconds - 0.1)).toBe(3);
  });
});

describe('JMComic image descrambler & source consolidation', () => {
  it('parses jm.js modifyImage slice counts and computes exact reversed strip coordinates', () => {
    const script = `let modifyImage = (image) => { const num = 10; return image; }`;
    expect(extractJmScrambleRowsFromModifyScript(script)).toBe(10);

    const tagged = attachJmScrambleTag('https://cdn.example.com/12345/00001.webp', 10);
    expect(parseJmScrambleTag(tagged)).toEqual({
      cleanUrl: 'https://cdn.example.com/12345/00001.webp',
      rows: 10,
    });

    const strips = computeJmDescrambleStrips(1003, 10);
    expect(strips).toHaveLength(10);
    // Last strip (absorbing remainder 3) moves to dstY = 0
    expect(strips[0]).toEqual({ srcY: 900, dstY: 0, stripHeight: 103 });
    expect(strips[9]).toEqual({ srcY: 0, dstY: 903, stripHeight: 100 });
    expect(strips.reduce((sum, s) => sum + s.stripHeight, 0)).toBe(1003);
  });

  it('removes dead/disabled sources, deduplicates by domain/key keeping fastest, and merges groups', () => {
    const base = {
      ruleSummary: 'CSS',
      rawJson: '{}',
      updatedAt: 1000,
    };
    const plan = planSourceConsolidation(
      [
        {
          ...base,
          id: 'dead_1',
          name: '死源',
          url: 'https://dead.example.com',
          groupName: 'A',
          bookType: 'novel',
          enabled: true,
          latencyMs: -1,
        },
        {
          ...base,
          id: 'dup_slow',
          name: '快站旧版',
          url: 'http://www.book.example.com/',
          groupName: 'A',
          bookType: 'novel',
          enabled: true,
          latencyMs: 900,
        },
        {
          ...base,
          id: 'dup_fast',
          name: '快站新版',
          url: 'https://book.example.com',
          groupName: 'B',
          bookType: 'novel',
          enabled: true,
          latencyMs: 180,
        },
        {
          ...base,
          id: 'comic_1',
          name: '禁漫天堂',
          url: 'https://cdn.jsdelivr.net/gh/venera-app/venera-configs@main/jm.js',
          groupName: 'Venera',
          bookType: 'comic',
          enabled: true,
          latencyMs: 320,
        },
      ],
      { mode: 'single_group' }
    );

    expect(plan.deadRemovedCount).toBe(1);
    expect(plan.duplicateRemovedCount).toBe(1);
    expect(plan.finalCount).toBe(2);
    expect(plan.toUpsert.map((s) => s.id).sort()).toEqual(['comic_1', 'dup_fast']);
    expect(plan.toUpsert.every((s) => s.groupName === '精选书源')).toBe(true);
  });

  it('auto-cancels orphaned subscriptions and updates remaining counts when sources are deleted', () => {
    const remainingSources = [
      {
        id: 's1',
        name: '源1',
        url: 'https://a.example.com',
        groupName: '分组A',
        bookType: 'novel' as const,
        enabled: true,
        latencyMs: 120,
        ruleSummary: 'CSS',
        rawJson: '{}',
        updatedAt: 1000,
      },
    ];
    const subs = [
      {
        id: 'sub_a',
        name: '订阅A',
        url: 'https://a.example.com/a.json',
        kind: 'legado' as const,
        bookType: 'novel' as const,
        groupName: '分组A',
        selectedKeys: [],
        intervalHours: 24,
        autoUpdate: true,
        enabled: true,
        lastSyncedAt: 1000,
        lastSourceCount: 5,
        lastError: null,
        createdAt: 1000,
      },
      {
        id: 'sub_b',
        name: '订阅B',
        url: 'https://b.example.com/b.json',
        kind: 'venera_index' as const,
        bookType: 'comic' as const,
        groupName: '分组B',
        selectedKeys: [],
        intervalHours: 24,
        autoUpdate: true,
        enabled: true,
        lastSyncedAt: 1000,
        lastSourceCount: 6,
        lastError: null,
        createdAt: 1000,
      },
    ];
    const rec = reconcileSubscriptionsWithSources(
      remainingSources,
      subs,
      new Set(['分组A', '分组B'])
    );
    expect(rec.toDeleteIds).toEqual(['sub_b']);
    expect(rec.toUpdate).toHaveLength(1);
    expect(rec.toUpdate[0].lastSourceCount).toBe(1);
    expect(rec.keptSubscriptions).toHaveLength(1);
  });
});

describe('TTS sleep timer utilities', () => {
  it('handles timed countdown, pause/resume freeze, +10m extend, and waiting-sentence state', () => {
    const t0 = 1_750_000_000_000;
    const timer = createTimeSleepTimer(15, '15m', t0, true);
    expect(getSleepTimerRemainingMs(timer, t0 + 60_000)).toBe(14 * 60_000);
    expect(formatSleepTimerShortLabel(timer, t0 + 60_000)).toBe('14:00');

    const paused = pauseSleepTimer(timer, t0 + 5 * 60_000);
    expect(getSleepTimerRemainingMs(paused, t0 + 20 * 60_000)).toBe(10 * 60_000);

    const resumed = resumeSleepTimer(paused, t0 + 20 * 60_000);
    expect(getSleepTimerRemainingMs(resumed, t0 + 21 * 60_000)).toBe(9 * 60_000);

    const waiting = markSleepTimerWaitingSentenceEnd(resumed);
    expect(formatSleepTimerShortLabel(waiting, t0 + 40 * 60_000)).toBe('本句完停');

    const extended = extendTimeSleepTimer(waiting, 10, t0 + 40 * 60_000);
    expect(getSleepTimerRemainingMs(extended, t0 + 40 * 60_000)).toBe(10 * 60_000);
    expect(formatSleepTimerShortLabel(extended, t0 + 40 * 60_000)).toBe('10:00');
  });

  it('decrements chapter-based sleep timer and stops cleanly at end of target chapter', () => {
    const chTimer = createChapterSleepTimer(2, 'ch2');
    expect(formatSleepTimerShortLabel(chTimer)).toBe('剩 2 章');

    const step1 = consumeChapterForSleepTimer(chTimer);
    expect(step1.shouldStopNow).toBe(false);
    expect(formatSleepTimerShortLabel(step1.nextState)).toBe('播完本章');

    const step2 = consumeChapterForSleepTimer(step1.nextState);
    expect(step2.shouldStopNow).toBe(true);
    expect(step2.nextState.mode).toBe('off');
  });

  it('clamps and snaps custom sleep timer minutes to 5-120 min in 5-min steps', () => {
    expect(clampSleepTimerMinutes(2)).toBe(5);
    expect(clampSleepTimerMinutes(23)).toBe(25);
    expect(clampSleepTimerMinutes(200)).toBe(120);
  });
});

describe('Reader chrome formatting (chapter progress & clock)', () => {
  it('formats chapter progress with smooth intra-chapter percentage', () => {
    expect(formatChapterProgressFooter(13, 428, 2, 9)).toBe('14/428 章 · 3.1%');
    expect(formatChapterProgressFooter(427, 428, 8, 9)).toBe('428/428 章 · 100%');
    expect(formatChapterProgressFooter(0, 100, 0, 5)).toBe('1/100 章 · 0.2%');
  });

  it('formats 24-hour HH:MM clock string cleanly', () => {
    expect(formatReaderClock(new Date(2026, 11, 24, 9, 7))).toBe('09:07');
    expect(formatReaderClock(new Date(2026, 11, 24, 23, 59))).toBe('23:59');
  });

  it('filters TOC chapters by chapter number or title keyword and supports reverse order', () => {
    const chaps = [
      { id: 'c0', chapterIndex: 0, title: '第一章 绯红' },
      { id: 'c13', chapterIndex: 13, title: '第14章 白帝城' },
      { id: 'c787', chapterIndex: 787, title: '第788章 螳螂捕蝉' },
    ];
    expect(filterTocChapters(chaps, '788', false).map((c) => c.id)).toEqual(['c787']);
    expect(filterTocChapters(chaps, '白帝', false).map((c) => c.id)).toEqual(['c13']);
    expect(filterTocChapters(chaps, '', true).map((c) => c.id)).toEqual(['c787', 'c13', 'c0']);
  });
});

describe('Reader fonts, comic cache planner, and Diana study stats', () => {
  it('resolves platform-specific reader font families cleanly', () => {
    expect(resolveReaderFontFamily('system', 'ios')).toBeUndefined();
    expect(resolveReaderFontFamily('serif', 'ios')).toBe('Songti SC');
    expect(resolveReaderFontFamily('kai', 'ios')).toBe('Kaiti SC');
    expect(resolveReaderFontFamily('round', 'android')).toBe('sans-serif');
  });

  it('supports ahead10 and selected chapter modes for comic offline caching', () => {
    const eps = Array.from({ length: 15 }, (_, i) => ({
      id: `ep_${i}`,
      bookId: 'comic1',
      chapterIndex: i,
      title: `第 ${i + 1} 话`,
      url: `https://example.com/${i}`,
      localPath: null,
      wordCount: 0,
      isCached: i === 2,
    }));
    const ahead10 = buildCacheOrder(eps, 0, 'ahead10');
    expect(ahead10).toHaveLength(10); // 0..10 minus already-cached index 2
    const selected = buildCacheOrder(eps, 0, 'selected', [5, 8, 5]);
    expect(selected.map((c) => c.chapterIndex)).toEqual([5, 8]);
  });

  it('computes reading streak days, 7-day chart buckets, and Diana study quotes', () => {
    expect(computeStreakDays(['2026-12-22', '2026-12-23', '2026-12-24'], '2026-12-24')).toBe(3);
    // Yesterday-ending streak still counts before today's first reading session
    expect(computeStreakDays(['2026-12-22', '2026-12-23'], '2026-12-24')).toBe(2);
    expect(computeStreakDays(['2026-12-20'], '2026-12-24')).toBe(0);

    const daily = new Map<string, { readSeconds: number; ttsSeconds: number }>([
      ['2026-12-24', { readSeconds: 1800, ttsSeconds: 2400 }],
    ]);
    const chart = buildLastNDaysChart(daily, '2026-12-24', 7);
    expect(chart).toHaveLength(7);
    expect(chart[6].label).toBe('今日');
    expect(chart[6].readSeconds).toBe(1800);
    expect(formatStudyDuration(4200)).toBe('1 小时 10 分');
    expect(pickDianaStudyQuote(4200, 5)).toContain('相信的心就是你的魔法');
  });

  it('relocates stale iOS container UUID paths for local chapters and offline comic manifests', () => {
    const newDocs = 'file:///var/mobile/Containers/Data/Application/NEW-UUID/Documents/';
    const staleChapter =
      'file:///var/mobile/Containers/Data/Application/OLD-UUID/Documents/easyread_chapters/demo-welcome-guide/ch_0.txt';
    expect(relocateChapterStorageUri(staleChapter, newDocs)).toBe(
      'file:///var/mobile/Containers/Data/Application/NEW-UUID/Documents/easyread_chapters/demo-welcome-guide/ch_0.txt'
    );

    const staleManifest =
      '__EASYREAD_COMIC_IMAGES__\n' +
      'file:///var/mobile/Containers/Data/Application/OLD-UUID/Documents/easyread_chapters/c1/comic_ch_0/p_0000.jpg\n' +
      'https://cdn.example.com/p_0001.jpg';
    const fixedManifest = relocateComicManifestUris(staleManifest, newDocs);
    expect(fixedManifest).toContain(
      'file:///var/mobile/Containers/Data/Application/NEW-UUID/Documents/easyread_chapters/c1/comic_ch_0/p_0000.jpg'
    );
    expect(fixedManifest).toContain('https://cdn.example.com/p_0001.jpg');
  });
});
