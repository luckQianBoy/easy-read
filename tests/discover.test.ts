import { describe, expect, it } from 'vitest';

import {
  clearDiscoverFeedCache,
  listDiscoverableSources,
  loadDiscoverFeed,
  markDiscoverSourceHealth,
} from '../src/engine/discoverService';
import {
  buildUnifiedGenreSummaries,
  matchTitleToUnifiedGenre,
  resolveCandidatesForUnifiedGenre,
} from '../src/engine/discoverTaxonomy';
import { buildLegadoRequest } from '../src/engine/httpClient';
import {
  fetchLegadoExplorePage,
  inspectLegadoDiscoverCapabilities,
  isRankExploreTitle,
  parseLegadoExploreUrl,
} from '../src/engine/legadoExplore';
import {
  buildVeneraBookSourceRecord,
  fetchVeneraCategoryComics,
  fetchVeneraExplorePage,
  fetchVeneraRankingPage,
  inspectVeneraDiscoverCapabilities,
} from '../src/engine/veneraRuntime';
import type { BookSourceRecord } from '../src/types/models';

function makeLegadoSource(overrides: Partial<Record<string, unknown>> = {}): BookSourceRecord {
  const raw = {
    bookSourceName: '测试小说发现源',
    bookSourceUrl: 'https://novel.example.com',
    bookSourceType: 0,
    searchUrl: '/search?q={{key}}',
    exploreUrl: [
      '【排行榜】::',
      '人气热榜::/rank/hot/{{page}}.html',
      '完本榜::/rank/finish/{{page}}.html',
      '【分类】::',
      '玄幻奇幻::/sort/1/{{page}}.html',
      '轻小说::/sort/2/{{page}}.html',
    ].join('\n'),
    ruleExplore: {
      bookList: '.book-item',
      name: '.title@text',
      author: '.author@text',
      bookUrl: 'a@href',
      coverUrl: 'img@src',
      intro: '.intro@text',
      lastChapter: '.latest@text',
      kind: '.tag@text',
    },
    ...overrides,
  };
  return {
    id: 'src_legado_discover',
    name: String(raw.bookSourceName),
    url: String(raw.bookSourceUrl),
    groupName: '测试组',
    bookType: 'novel',
    enabled: true,
    latencyMs: 120,
    ruleSummary: 'CSS',
    rawJson: JSON.stringify(raw),
    updatedAt: 1,
  };
}

const SAMPLE_VENERA_DISCOVER_SCRIPT = `
class DemoDiscoverComic extends ComicSource {
  name = "示例精选漫画";
  key = "demo_discover";
  version = "1.0.0";
  url = "https://comic.example.com";

  explore = [
    {
      title: "首页精选",
      type: "multiPartPage",
      load: async (page) => [
        {
          title: "编辑推荐",
          comics: [
            { id: "c1", title: "小魔女学园", subTitle: "Trigger", cover: "https://img.example.com/c1.jpg", tags: ["奇幻", "校园"], description: "魔法学院故事" }
          ]
        },
        {
          title: "近期更新",
          comics: [
            { id: "c2", title: "葬送的芙莉莲", subTitle: "山田钟人", cover: "https://img.example.com/c2.jpg", tags: ["奇幻"] }
          ]
        }
      ]
    },
    {
      title: "人气排行",
      type: "multiPageComicList",
      load: async (page) => ({
        comics: [
          { id: "r" + page, title: "榜首漫画 " + page, subTitle: "作者A", cover: "https://img.example.com/r.jpg", tags: ["热血"] }
        ],
        maxPage: 3
      })
    }
  ];

  category = {
    title: "分类",
    parts: [
      {
        name: "题材",
        type: "fixed",
        categories: ["奇幻", "恋爱"],
        itemType: "category",
        categoryParams: ["fantasy", "romance"]
      }
    ],
    enableRankingPage: true
  };

  categoryComics = {
    load: async (category, param, options, page) => ({
      comics: [
        {
          id: param + "_" + options.join("_") + "_" + page,
          title: category + "作品#" + page,
          subTitle: "作者B",
          cover: "https://img.example.com/cat.jpg",
          tags: [category]
        }
      ],
      maxPage: 2
    }),
    optionList: [
      { options: ["hot-最热", "new-最新"] },
      { options: ["all-全部", "done-完结"] }
    ],
    ranking: {
      options: ["day-日榜", "week-周榜"],
      load: async (option, page) => ({
        comics: [
          { id: "rk_" + option + "_" + page, title: "排行(" + option + ")#" + page, subTitle: "作者C", cover: "https://img.example.com/rk.jpg" }
        ],
        maxPage: 2
      })
    }
  };
}
`;

describe('Legado exploreUrl parser & discover engine', () => {
  it('parses line format, && format, JSON array format, and separates ranks vs categories', () => {
    const lineItems = parseLegadoExploreUrl('【榜】::\n人气榜::/hot/{{page}}\n【类】::\n玄幻::/xh/{{page}}');
    expect(lineItems).toEqual([
      { title: '人气榜', url: '/hot/{{page}}', groupTitle: '榜' },
      { title: '玄幻', url: '/xh/{{page}}', groupTitle: '类' },
    ]);

    const ampItems = parseLegadoExploreUrl('新书榜::/new&&科幻::/sf');
    expect(ampItems).toHaveLength(2);
    expect(isRankExploreTitle(ampItems[0].title)).toBe(true);
    expect(isRankExploreTitle(ampItems[1].title)).toBe(false);

    const jsonItems = parseLegadoExploreUrl(
      JSON.stringify([
        { title: '男频', url: '' },
        { title: '仙侠', url: '/xx/{{page}}' },
        { title: '完本榜', url: '/done/{{page}}' },
      ])
    );
    expect(jsonItems).toEqual([
      { title: '仙侠', url: '/xx/{{page}}', groupTitle: '男频' },
      { title: '完本榜', url: '/done/{{page}}', groupTitle: '男频' },
    ]);
  });

  it('inspects Legado capabilities and fetches paginated explore items', async () => {
    const source = makeLegadoSource();
    const caps = inspectLegadoDiscoverCapabilities(source);
    expect(caps).not.toBeNull();
    expect(caps!.rankEntries.map((e) => e.title)).toEqual(['人气热榜', '完本榜']);
    expect(caps!.categoryGroups[0].entries.map((e) => e.title)).toEqual(['玄幻奇幻', '轻小说']);

    const mockHtml = `
      <div class="book-item">
        <a href="/book/101"><span class="title">诡秘之主</span></a>
        <span class="author">作者：爱潜水的乌贼</span>
        <img src="/covers/101.jpg" />
        <p class="intro">蒸汽与机械的浪潮</p>
        <span class="latest">第1432章</span>
        <span class="tag">玄幻</span>
      </div>
    `;
    const res = await fetchLegadoExplorePage(
      source,
      '/sort/1/{{page}}.html',
      2,
      async (req) => {
        expect(req.url).toBe('https://novel.example.com/sort/1/2.html');
        return {
          status: 200,
          url: req.url,
          text: mockHtml,
          contentType: 'text/html',
          latencyMs: 42,
        };
      }
    );
    expect(res.items).toHaveLength(1);
    expect(res.items[0].title).toBe('诡秘之主');
    expect(res.items[0].author).toBe('爱潜水的乌贼');
    expect(res.items[0].coverUrl).toBe('https://novel.example.com/covers/101.jpg');
    expect(res.items[0].bookUrl).toBe('https://novel.example.com/book/101');
  });
});

describe('Venera comic discover engine & unified discover service', () => {
  it('inspects explore/category/ranking capabilities and runs all 3 endpoints', async () => {
    clearDiscoverFeedCache();
    const record = buildVeneraBookSourceRecord(SAMPLE_VENERA_DISCOVER_SCRIPT, {
      groupName: 'Venera 测试',
      sourceUrl: 'https://comic.example.com/demo.js',
    });
    const caps = inspectVeneraDiscoverCapabilities(record);
    expect(caps).not.toBeNull();
    expect(caps!.featuredEntries.map((e) => e.title)).toEqual(['首页精选', '人气排行']);
    expect(caps!.rankEntries.map((e) => e.title)).toEqual(['人气排行', '日榜', '周榜']);
    expect(caps!.categoryGroups[0].entries.map((e) => e.title)).toEqual(['奇幻', '恋爱']);
    expect(caps!.categoryOptions).toHaveLength(2);
    expect(caps!.categoryOptions[0].options[0]).toEqual({ value: 'hot', label: '最热' });

    const multiPart = await fetchVeneraExplorePage(record, 0, 1);
    expect(multiPart.sections).toHaveLength(2);
    expect(multiPart.sections![0].title).toBe('编辑推荐');
    expect(multiPart.items[0].title).toBe('小魔女学园');

    const pagedExplore = await fetchVeneraExplorePage(record, 1, 1);
    expect(pagedExplore.hasMore).toBe(true);
    expect(pagedExplore.maxPage).toBe(3);
    expect(pagedExplore.items[0].title).toBe('榜首漫画 1');

    const catFeed = await fetchVeneraCategoryComics(record, '奇幻', 'fantasy', ['new', 'done'], 1);
    expect(catFeed.hasMore).toBe(true);
    expect(catFeed.items[0].bookUrl).toContain('fantasy_new_done_1');

    const rankFeed = await fetchVeneraRankingPage(record, 'week', 1);
    expect(rankFeed.items[0].title).toBe('排行(week)#1');

    // Unified service lists discoverable sources and caches feed
    const novelSrc = makeLegadoSource();
    const discoverableComics = listDiscoverableSources([novelSrc, record], 'comic');
    expect(discoverableComics).toHaveLength(1);
    expect(discoverableComics[0].source.id).toBe(record.id);

    const unified = await loadDiscoverFeed(record, caps!.featuredEntries[0], 1);
    expect(unified.sections).toHaveLength(2);
  });

  it('skips enabledExplore=false, evaluates page arithmetic templates, and ranks healthy sources first', () => {
    clearDiscoverFeedCache();
    const disabledExp = makeLegadoSource({ enabledExplore: false });
    expect(inspectLegadoDiscoverCapabilities(disabledExp)).toBeNull();

    const req = buildLegadoRequest(
      'https://novel.example.com',
      '/api/books?offset={{(page-1)*20}}&idx={{page-1}}',
      undefined,
      { page: 3 }
    );
    expect(req.url).toBe('https://novel.example.com/api/books?offset=40&idx=2');

    const srcA = { ...makeLegadoSource({ bookSourceName: '源A' }), id: 'src_a', latencyMs: 50 };
    const srcB = { ...makeLegadoSource({ bookSourceName: '源B' }), id: 'src_b', latencyMs: null };
    markDiscoverSourceHealth('src_a', { status: 'fail', itemCount: 0, latencyMs: -1 });
    markDiscoverSourceHealth('src_b', { status: 'ok', itemCount: 20, latencyMs: 180 });
    const ranked = listDiscoverableSources([srcA, srcB], 'novel');
    expect(ranked[0].source.id).toBe('src_b');
    expect(ranked[1].source.id).toBe('src_a');
  });

  it('normalizes source categories into unified standard genres and drops book-title noise', () => {
    clearDiscoverFeedCache();
    expect(matchTitleToUnifiedGenre('玄幻小说', 'novel')).toBe('xuanhuan');
    expect(matchTitleToUnifiedGenre('历史军事', 'novel')).toBe('lishi');
    expect(matchTitleToUnifiedGenre('科幻未来', 'novel')).toBe('kehuan');
    // Book titles stuffed into exploreUrl must NEVER match a genre
    expect(matchTitleToUnifiedGenre('太荒吞天诀', 'novel')).toBeNull();
    expect(matchTitleToUnifiedGenre('盖世神医', 'novel')).toBeNull();

    const noisySource = makeLegadoSource({
      exploreUrl: [
        '太荒吞天诀::/book/12345.html',
        '盖世神医::/book/67890.html',
        '东方玄幻::/sort/1/{{page}}.html',
        '历史架空::/sort/2/{{page}}.html',
      ].join('\n'),
    });
    const pool = listDiscoverableSources([noisySource], 'novel');
    const summaries = buildUnifiedGenreSummaries(pool, 'novel').filter((s) => s.matchCount > 0);
    expect(summaries.map((s) => s.genre.label)).toEqual(['玄幻', '历史']);

    const historyMatches = resolveCandidatesForUnifiedGenre(pool, 'novel', 'lishi');
    expect(historyMatches).toHaveLength(1);
    expect(historyMatches[0].entry.title).toBe('历史架空');
  });

  it('extracts Legado ### regex covers without trailing .html and falls back from lazy-load placeholders', async () => {
    const regexCoverSource = makeLegadoSource({
      ruleExplore: {
        bookList: '.item',
        name: 'a@text',
        bookUrl: 'a@href',
        coverUrl: 'a@href##.+\\D((\\d+)\\d{3})\\D##/files/article/image/$2/$1/$1s.jpg###',
      },
    });
    const html1 = `<div class="item"><a href="/book/12345.html">大奉打更人</a></div>`;
    const r1 = await fetchLegadoExplorePage(regexCoverSource, '/sort/1/{{page}}.html', 1, async (req) => ({
      status: 200,
      url: req.url,
      text: html1,
      contentType: 'text/html',
      latencyMs: 20,
    }));
    expect(r1.items[0].coverUrl).toBe('https://novel.example.com/files/article/image/12/12345/12345s.jpg');

    const lazySource = makeLegadoSource({
      ruleExplore: {
        bookList: '.item',
        name: 'a@text',
        bookUrl: 'a@href',
        coverUrl: 'img@src',
      },
    });
    const html2 = `<div class="item"><a href="/book/99.html">凡人修仙传</a><img src="/static/loading.gif" data-original="/covers/99.jpg" /></div>`;
    const r2 = await fetchLegadoExplorePage(lazySource, '/sort/1/{{page}}.html', 1, async (req) => ({
      status: 200,
      url: req.url,
      text: html2,
      contentType: 'text/html',
      latencyMs: 20,
    }));
    expect(r2.items[0].coverUrl).toBe('https://novel.example.com/covers/99.jpg');
  });

  it('ranks fast China-direct sources ahead of overseas/gated sources and sorts by real latency', () => {
    clearDiscoverFeedCache();
    const picacg = {
      ...buildVeneraBookSourceRecord(SAMPLE_VENERA_DISCOVER_SCRIPT, {
        groupName: 'Venera 官方漫画源',
        sourceUrl: 'https://cdn.jsdelivr.net/gh/venera/picacg.js',
      }),
      id: 'v_picacg',
      name: 'Picacg',
    };
    const baozi = {
      ...buildVeneraBookSourceRecord(SAMPLE_VENERA_DISCOVER_SCRIPT, {
        groupName: 'Venera 中文漫画源（直连修复）',
        sourceUrl: 'https://cdn.jsdelivr.net/gh/venera/baozi.js',
      }),
      id: 'v_baozi',
      name: '包子漫画',
    };
    const dm5 = {
      ...buildVeneraBookSourceRecord(SAMPLE_VENERA_DISCOVER_SCRIPT, {
        groupName: 'Venera 中文漫画源（直连修复）',
        sourceUrl: 'https://cdn.jsdelivr.net/gh/venera/dm5.js',
      }),
      id: 'v_dm5',
      name: '动漫屋',
    };

    // Before probing, CN-direct Baozi/DM5 rank ahead of overseas/login-gated Picacg
    const initial = listDiscoverableSources([picacg, baozi, dm5], 'comic');
    expect(initial[initial.length - 1].source.id).toBe('v_picacg');

    // After real latency measurement, faster direct source moves strictly to #1
    markDiscoverSourceHealth('v_baozi', { status: 'ok', itemCount: 20, latencyMs: 1200 });
    markDiscoverSourceHealth('v_dm5', { status: 'ok', itemCount: 20, latencyMs: 280 });
    const afterProbe = listDiscoverableSources([picacg, baozi, dm5], 'comic');
    expect(afterProbe[0].source.id).toBe('v_dm5');
    expect(afterProbe[1].source.id).toBe('v_baozi');
  });
});
