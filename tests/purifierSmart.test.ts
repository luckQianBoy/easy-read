import { describe, expect, it } from 'vitest';

import {
  buildSmartPurifyRule,
  previewSmartPurifyRule,
  purifyChapterContent,
  stripWebpageFooterNoise,
} from '@/engine/purifier';
import { htmlToReadableText } from '@/engine/ruleParser';

describe('smart purifier & webpage footer noise cleanup', () => {
  it('strips webpage footer & reader widget drawer noise from real chapter tail without harming prose', () => {
    const sample = [
      '长廊尽头的烛火摇曳不定，她缓缓抬起头，目光落在龙案前的玉玺之上。',
      '“陛下，臣妾不敢。”她轻声道，袖中手指却攥紧了那半枚虎符。',
      '风雪敲打着雕花窗棂，殿内一时静得只剩更漏滴答。',
      '上一章目录 / 跳转下一章',
      '18 U.S.C. § 2257·DMCA / 版权投诉·dmca@',
      '阅读设置',
      '主题',
      '米黄浅色护眼夜间',
      '字号',
      'A−18pxA+',
      '行距',
      '紧凑默认宽松',
      '阅读区宽度',
      '窄中宽超宽',
      '字体',
      '衬线（书宋）无衬线（黑体）',
      '还原默认快捷键 ← 上一章 · → 下一章',
      '完成',
      '跳转到章节',
      '共 73 章',
      '跳转',
      '查看完整目录 →',
      '关闭',
      '详情',
      '龙袍下的她',
      '第 1 / 73 章',
      '书架主页',
    ].join('\n\n');

    const cleaned = purifyChapterContent(sample, []);
    expect(cleaned).toContain('她缓缓抬起头，目光落在龙案前的玉玺之上。');
    expect(cleaned).toContain('风雪敲打着雕花窗棂，殿内一时静得只剩更漏滴答。');
    expect(cleaned).not.toContain('上一章目录');
    expect(cleaned).not.toContain('2257');
    expect(cleaned).not.toContain('阅读设置');
    expect(cleaned).not.toContain('书架主页');
  });

  it('does not falsely truncate normal novel prose mentioning 下一章 or 阅读设置', () => {
    const prose = [
      '林渊合上手中的笔记，笑着说：“这一章讲完，下一章就轮到你们上场了。”',
      '众人哄堂大笑，窗外朝阳正好洒进教室。',
      '他顺手点开了平板的阅读设置，把字号调大了一点，继续翻看资料。',
      '接下来的实验记录密密麻麻写满了整整三页纸。',
    ].join('\n\n');

    expect(stripWebpageFooterNoise(prose)).toBe(prose);
  });

  it('generates generalized regex rules that match similar dynamic lines without manual regex', () => {
    const rule = buildSmartPurifyRule({
      sampleText: '第 1 / 73 章',
      mode: 'similar',
      scope: 'global',
    });
    expect(rule.isRegex).toBe(true);

    const chapter = [
      '真正的小说正文第一段。',
      '第 1 / 73 章',
      '第 28 / 120 章',
      '真正的小说正文第二段。',
    ].join('\n\n');

    const preview = previewSmartPurifyRule(chapter, '第 1 / 73 章', 'similar');
    expect(preview.matchCount).toBe(2);

    const cleaned = purifyChapterContent(chapter, [rule]);
    expect(cleaned).toBe('真正的小说正文第一段。\n\n真正的小说正文第二段。');
  });

  it('supports tail_cutoff mode to wipe an entire multi-line trailing garbage block in one click', () => {
    const rule = buildSmartPurifyRule({
      sampleText: '本章完，访问 www.abc123.com 看最新章节',
      mode: 'tail_cutoff',
      scope: 'global',
    });

    const chapter = [
      '剑光如虹，一剑破空。',
      '本章完，访问 www.xyz999.net 看最新章节',
      '手机端阅读体验更佳',
      '推荐好友送书币',
    ].join('\n\n');

    const cleaned = purifyChapterContent(chapter, [rule]);
    expect(cleaned).toBe('剑光如虹，一剑破空。');
  });

  it('strips semantic webpage chrome tags (nav/footer/dialog/select) during HTML extraction', () => {
    const html = `
      <div class="content">
        <p>第一段正文内容。</p>
        <p>第二段正文内容。</p>
        <nav><a href="/prev">上一章</a><a href="/next">下一章</a></nav>
        <footer>18 U.S.C. § 2257 · DMCA</footer>
        <dialog>阅读设置 主题 米黄 夜间</dialog>
      </div>
    `;
    const text = htmlToReadableText(html);
    expect(text).toContain('第一段正文内容。');
    expect(text).toContain('第二段正文内容。');
    expect(text).not.toContain('上一章');
    expect(text).not.toContain('2257');
    expect(text).not.toContain('阅读设置');
  });
});
