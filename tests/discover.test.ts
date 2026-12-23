import { describe, expect, it, vi } from 'vitest';

import {
  clearDiscoverFeedCache,
  gatherBlindboxCandidates,
  getDiscoverRankChannels,
  listDiscoverableSources,
  loadDiscoverFeed,
  loadSourceCategoryGroups,
  markDiscoverSourceHealth,
  raceFastestDiscoverSource,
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

  it('merges channels by URL and only numbers explicitly ranked feeds', () => {
    const source = makeLegadoSource({
      exploreUrl: [
        '编辑推荐::/featured/{{page}}',
        '热门推荐::/hot/{{page}}',
        '人气榜::/hot/{{page}}',
        '完本榜::/finish/{{page}}',
      ].join('\n'),
    });
    const channels = getDiscoverRankChannels(inspectLegadoDiscoverCapabilities(source)!);
    expect(channels.map(({ entry, isRanked }) => [entry.title, isRanked])).toEqual([
      ['人气榜', true],
      ['完本榜', true],
      ['编辑推荐', false],
    ]);

    const recommendations = makeLegadoSource({ exploreUrl: '热门推荐::/hot/{{page}}' });
    expect(getDiscoverRankChannels(inspectLegadoDiscoverCapabilities(recommendations)!)).toEqual([
      { entry: expect.objectContaining({ title: '热门推荐' }), isRanked: false },
    ]);
  });

  it('follows a short category feed and a ranking found in site navigation', async () => {
    clearDiscoverFeedCache();
    const source = makeLegadoSource({ exploreUrl: '玄幻::/genres/fantasy/first.html' });
    const caps = inspectLegadoDiscoverCapabilities(source)!;
    const category = caps.categoryGroups[0].entries[0];
    const baseUrl = source.url;
    const book = (id: number) =>
      `<div class="book-item"><a href="/book/${id}" class="title">作品 ${id}</a></div>`;
    const pages: Record<string, string> = {
      '/genres/fantasy/first.html': `
        <nav><a href="../../charts/overall">排行榜</a></nav>
        ${book(1)}<a href="second.html#books">下一页 »</a>`,
      '/genres/fantasy/second.html': `${book(2)}<a href="invalid.html" aria-disabled="true">下一页</a>`,
      '/genres/fantasy/changed.html': book(3),
      '/charts/overall': `<link rel="next" href="?offset=10">${book(4)}`,
      '/charts/overall?offset=10': book(5),
    };
    const mockFetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const { pathname, search } = new URL(String(input));
      const html = pages[`${pathname}${search}`];
      expect(html).toBeDefined();
      return new Response(html);
    });

    try {
      const first = await loadDiscoverFeed(source, category);
      expect(first.items).toHaveLength(1);
      expect(first.hasMore).toBe(true);
      expect(first.nextPageUrl).toBe(`${baseUrl}/genres/fantasy/second.html`);
      expect(first.rankingEntry).toMatchObject({ title: '排行榜', url: `${baseUrl}/charts/overall` });

      const next = await loadDiscoverFeed(source, category, 2, [], { nextPageUrl: first.nextPageUrl });
      expect(next.items[0].title).toBe('作品 2');
      expect(next.hasMore).toBe(false);
      const changed = await loadDiscoverFeed(source, category, 2, [], {
        nextPageUrl: `${baseUrl}/genres/fantasy/changed.html`,
      });
      expect(changed.items[0].title).toBe('作品 3');

      const channels = getDiscoverRankChannels(caps, first.rankingEntry);
      expect(channels.map(({ entry, isRanked }) => [entry.title, isRanked])).toEqual([
        ['玄幻', false],
        ['排行榜', true],
      ]);
      const ranked = await loadDiscoverFeed(source, channels[1].entry);
      expect(ranked.items[0].title).toBe('作品 4');
      expect(ranked.nextPageUrl).toBe(`${baseUrl}/charts/overall?offset=10`);
      const rankedNext = await loadDiscoverFeed(source, channels[1].entry, 2, [], {
        nextPageUrl: ranked.nextPageUrl,
      });
      expect(rankedNext.items[0].title).toBe('作品 5');
      expect(rankedNext.hasMore).toBe(false);

      const configured = inspectLegadoDiscoverCapabilities(makeLegadoSource())!;
      expect(getDiscoverRankChannels(configured, first.rankingEntry)).toEqual(getDiscoverRankChannels(configured));
    } finally {
      mockFetch.mockRestore();
      clearDiscoverFeedCache();
    }
  });

  it('draws blindbox candidates from the selected source even when it has a failed health check', async () => {
    clearDiscoverFeedCache();
    const source = makeLegadoSource({ exploreUrl: '玄幻::/fantasy/start' });
    const capabilities = inspectLegadoDiscoverCapabilities(source)!;
    markDiscoverSourceHealth(source.id, { status: 'fail', itemCount: 0, latencyMs: -1 });
    const mockFetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = new URL(String(input));
      expect(url.origin).toBe(source.url);
      const isFirstPage = url.pathname === '/fantasy/start';
      expect(['/fantasy/start', '/fantasy/next']).toContain(url.pathname);
      const page = isFirstPage ? 1 : 2;
      return new Response(
        `<div class="book-item"><a href="/book/${page}" class="title">作品 ${page}</a></div>` +
          (isFirstPage ? '<a href="next">下一页</a>' : '')
      );
    });
    const onChunk = vi.fn();

    try {
      const items = await gatherBlindboxCandidates({ source, capabilities }, { onChunk });
      expect(items.map(({ sourceId, title }) => [sourceId, title])).toEqual([
        [source.id, '作品 1'],
        [source.id, '作品 2'],
      ]);
      expect(mockFetch).toHaveBeenCalledTimes(2);
      expect(onChunk).toHaveBeenCalledTimes(2);

      const controller = new AbortController();
      const onAbortedChunk = vi.fn();
      let finishRequest!: (response: Response) => void;
      mockFetch.mockImplementationOnce(() => new Promise((resolve) => { finishRequest = resolve; }));
      const pending = gatherBlindboxCandidates(
        { source, capabilities },
        { signal: controller.signal, onChunk: onAbortedChunk, forceRefresh: true }
      );
      await vi.waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(3));
      controller.abort();
      finishRequest(new Response('<div class="book-item"><a href="/book/3" class="title">作品 3</a></div>'));
      expect(await pending).toEqual([]);
      expect(onAbortedChunk).not.toHaveBeenCalled();
      expect(mockFetch).toHaveBeenCalledTimes(3);
    } finally {
      mockFetch.mockRestore();
      clearDiscoverFeedCache();
    }
  });

  it('ignores cross-origin and self-referencing links and requires a navigation link for a ranking', async () => {
    const source = makeLegadoSource();
    const result = await fetchLegadoExplorePage(source, '/list', 1, async (req) => ({
      status: 200,
      url: req.url,
      contentType: 'text/html',
      latencyMs: 1,
      text: `<link rel="next" href="//other.example.com/list/2">
        <nav><a href="https://other.example.com/ranking">排行榜</a></nav>
        <div class="book-item"><a href="/book/1" class="title">作品 1</a></div>
        <a href="/unrelated-ranking">排行榜</a>
        <a href="#books">下一页</a><a href="javascript:void(0)">下一页</a>`,
    }));
    expect(result.items).toHaveLength(1);
    expect(result.hasMore).toBe(false);
    expect(result.nextPageUrl).toBeUndefined();
    expect(result.rankingEntry).toBeUndefined();
  });

  it.each([404, 410])('ends pagination on HTTP %s for a subsequent page', async (status) => {
    const source = makeLegadoSource();
    const missingPage = async () => ({ status, url: '', text: '', contentType: '', latencyMs: 1 });
    await expect(fetchLegadoExplorePage(source, '/list/{{page}}', 2, missingPage)).resolves.toMatchObject({
      items: [],
      hasMore: false,
    });
    await expect(fetchLegadoExplorePage(source, '/list', 2, missingPage, {
      nextPageUrl: `${source.url}/list/2`,
    })).resolves.toMatchObject({ items: [], hasMore: false });
    await expect(fetchLegadoExplorePage(source, '/list', 1, missingPage)).rejects.toThrow(`HTTP ${status}`);
  });

  it('inspects Legado capabilities and fetches paginated explore items', async () => {
    const source = makeLegadoSource();
    const caps = inspectLegadoDiscoverCapabilities(source);
    expect(caps).not.toBeNull();
    expect(caps!.rankEntries.map((e) => e.title)).toEqual(['人气热榜', '完本榜']);
    expect(caps!.categoryGroups[0].entries.map((e) => e.title)).toEqual(['玄幻奇幻', '轻小说']);

    const mockHtml = `
      <link rel="next" href="/ignored-page-link">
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
      },
      { nextPageUrl: `${source.url}/ignored-page-link` }
    );
    expect(res.items).toHaveLength(1);
    expect(res.hasMore).toBe(true);
    expect(res.nextPageUrl).toBeUndefined();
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
    expect(getDiscoverRankChannels(caps!).map(({ entry, isRanked }) => [entry.title, isRanked])).toEqual([
      ['日榜', true],
      ['周榜', true],
      ['人气排行', true],
      ['首页精选', false],
    ]);
    const winner = await raceFastestDiscoverSource(discoverableComics);
    expect(winner?.entry.title).toBe('日榜');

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

  it('fetches dynamic Venera categories via part.loader() and preserves optionList showWhen/notShowWhen', async () => {
    clearDiscoverFeedCache();
    const dynamicScript = `
      class DynamicCatSource extends ComicSource {
        name = "动态分类漫画";
        key = "dynamic_cat_demo";
        version = "1.0.0";
        url = "https://dyn.example.com";
        category = {
          title: "分类",
          parts: [
            {
              name: "地区",
              type: "fixed",
              categories: ["国漫", "日漫"],
              itemType: "category",
              categoryParams: ["cn", "jp"]
            },
            {
              name: "热门题材",
              type: "dynamic",
              itemType: "category",
              loader: async () => [
                { label: "机甲科幻", param: "mecha" },
                { label: "美食日常", param: "food" }
              ]
            }
          ]
        };
        categoryComics = {
          load: async (category, param, options, page) => ({
            comics: [{ id: "1", title: category + ":" + param, subTitle: "作者" }],
            maxPage: 1
          }),
          optionList: [
            { options: ["all-全部", "done-完结"], showWhen: ["国漫", "机甲科幻"] }
          ]
        };
      }
    `;
    const record = buildVeneraBookSourceRecord(dynamicScript, {
      groupName: 'Venera 测试',
      sourceUrl: 'https://dyn.example.com/demo.js',
    });
    const caps = inspectVeneraDiscoverCapabilities(record);
    expect(caps).not.toBeNull();
    expect(caps!.hasDynamicCategories).toBe(true);
    expect(caps!.categoryGroups).toHaveLength(1);
    expect(caps!.categoryOptions[0].showWhen).toEqual(['国漫', '机甲科幻']);

    const mergedGroups = await loadSourceCategoryGroups(record, caps!);
    expect(mergedGroups).toHaveLength(2);
    expect(mergedGroups[0].title).toBe('地区');
    expect(mergedGroups[1].title).toBe('热门题材');
    expect(mergedGroups[1].entries.map((e) => `${e.title}:${e.veneraParam}`)).toEqual([
      '机甲科幻:mecha',
      '美食日常:food',
    ]);
  });
});
