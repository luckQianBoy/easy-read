import { describe, expect, it } from 'vitest';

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
import type { ReplaceRule } from '../src/types/models';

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
