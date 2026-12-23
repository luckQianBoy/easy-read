import { describe, expect, it } from 'vitest';

import { findMatchingChapterIndex } from '../src/engine/chapterMatcher';
import { buildLegadoRequest, parseSourceHeaders, resolveUrl } from '../src/engine/httpClient';
import {
  inferImportGroupName,
  parseLegadoSourceJson,
} from '../src/engine/legadoImporter';
import {
  createEvalContext,
  evaluateListRule,
  evaluateStringRule,
  htmlToReadableText,
} from '../src/engine/ruleParser';
import { checkBookSources } from '../src/engine/sourceChecker';
import {
  debugBookSource,
  extractComicImageUrls,
  fetchBookInfoAndToc,
  fetchChapterContent,
  parseComicImages,
  type RequestFetcher,
  scoreSearchRelevance,
  searchAllSources,
} from '../src/engine/sourceRunner';
import {
  extractChapterOrderNumber,
  normalizeTocChapters,
} from '../src/engine/tocNormalizer';

describe('Legado HTTP request builder', () => {
  it('parses POST searchUrl with JSON options and interpolates key/page', () => {
    const req = buildLegadoRequest(
      'https://novel.example.com',
      '/search.php,{"method":"POST","body":"q={{key}}&p={{page}}"}',
      '{"Referer":"https://novel.example.com/"}',
      { key: '诡秘', page: 2 }
    );
    expect(req.url).toBe('https://novel.example.com/search.php');
    expect(req.method).toBe('POST');
    expect(req.body).toBe(`q=${encodeURIComponent('诡秘')}&p=2`);
    expect(req.headers.Referer).toBe('https://novel.example.com/');
  });

  it('resolves protocol-relative and relative URLs cleanly', () => {
    expect(resolveUrl('https://a.com/book/1/', 'ch1.html')).toBe('https://a.com/book/1/ch1.html');
    expect(resolveUrl('https://a.com/book/1', '//cdn.a.com/cover.jpg')).toBe(
      'https://cdn.a.com/cover.jpg'
    );
  });
});

describe('Legado 3.0 rule parser', () => {
  it('evaluates Legado class./id./tag. shorthand, index exclusion, fallback ||, and ##regex##', () => {
    const html = `
      <div class="result-list">
        <div class="item"><h3><a href="/b/1">《诡秘之主》</a></h3><span class="author">作者：乌贼</span></div>
        <div class="item"><h3><a href="/b/2">宿命之环</a></h3><span class="author">乌贼</span></div>
      </div>
    `;
    const ctx = createEvalContext(html, 'https://novel.example.com');
    const items = evaluateListRule(ctx, 'class.result-list@class.item');
    expect(items).toHaveLength(2);
    expect(evaluateStringRule(items[0], 'tag.a.0@text##[《》]##')).toBe('诡秘之主');
    expect(evaluateStringRule(items[0], 'class.missing@text||class.author@text##作者：##')).toBe(
      '乌贼'
    );

    const excludingFirst = evaluateListRule(ctx, 'class.result-list@class.item!0');
    expect(excludingFirst).toHaveLength(1);
    expect(evaluateStringRule(excludingFirst[0], 'a@href')).toBe('/b/2');
  });

  it('evaluates JSONPath rules and {{$.field}} templates', () => {
    const json = JSON.stringify({
      data: {
        books: [
          { id: 101, name: '剑来', author: '烽火戏诸侯' },
          { id: 202, name: '雪中悍刀行', author: '烽火戏诸侯' },
        ],
      },
    });
    const ctx = createEvalContext(json, 'https://api.example.com');
    const items = evaluateListRule(ctx, '$.data.books[*]');
    expect(items).toHaveLength(2);
    expect(evaluateStringRule(items[0], '$.name')).toBe('剑来');
    expect(evaluateStringRule(items[0], '/api/book/{{$.id}}/toc')).toBe('/api/book/101/toc');
  });

  it('converts chapter HTML into clean readable paragraphs', () => {
    const html = '<p>第一段&nbsp;内容<script>alert(1)</script></p><br/><p>第二段内容</p>';
    expect(htmlToReadableText(html)).toBe('第一段 内容\n\n第二段内容');
  });
});

describe('Source runner end-to-end (HTML + JSON + pagination + debug)', () => {
  const htmlSourceJson = JSON.stringify({
    bookSourceName: '测试书源A',
    bookSourceUrl: 'https://a.example.com',
    searchUrl: '/search?q={{key}}',
    ruleSearch: {
      bookList: '.book-row',
      name: '.title@text',
      author: '.author@text',
      bookUrl: '.title@href',
      lastChapter: '.latest@text',
    },
    ruleBookInfo: {
      intro: '#intro@text',
      tocUrl: '#toc-link@href',
    },
    ruleToc: {
      chapterList: '#chapters li a',
      chapterName: '@text',
      chapterUrl: '@href',
    },
    ruleContent: {
      content: '#content@html##本章广告##',
      nextContentUrl: 'a.next-subpage@href',
    },
  });

  const jsonSourceJson = JSON.stringify({
    bookSourceName: '测试JSON源B',
    bookSourceUrl: 'https://b.example.com',
    searchUrl: '/api/search?k={{key}}',
    ruleSearch: {
      bookList: '$.list[*]',
      name: '$.title',
      author: '$.writer',
      bookUrl: '/api/book/{{$.id}}',
      lastChapter: '$.last',
    },
  });

  const mockFetcher: RequestFetcher = async (req) => {
    const routes: Record<string, string> = {
      [`https://a.example.com/search?q=${encodeURIComponent('诡秘')}`]: `
        <div class="book-row">
          <a class="title" href="/book/999">热门推荐无关小说</a>
          <span class="author">路人甲</span>
          <span class="latest">第999章</span>
        </div>
        <div class="book-row">
          <a class="title" href="/book/1">诡秘之主</a>
          <span class="author">爱潜水的乌贼</span>
          <span class="latest">第2章 情况</span>
        </div>`,
      [`https://b.example.com/api/search?k=${encodeURIComponent('诡秘')}`]: JSON.stringify({
        list: [{ id: 88, title: '诡秘之主', writer: '爱潜水的乌贼', last: '第1432章' }],
      }),
      'https://a.example.com/book/1': `
        <div id="intro">蒸汽与机械的浪潮中</div>
        <a id="toc-link" href="/book/1/toc">完整目录</a>`,
      'https://a.example.com/book/1/toc': `
        <ul id="chapters">
          <li><a href="/book/1/ch1">第一章 绯红</a></li>
          <li><a href="/book/1/ch2">第二章 情况</a></li>
        </ul>`,
      'https://a.example.com/book/1/ch1': `
        <div id="content"><p>痛！好痛！本章广告</p></div>
        <a class="next-subpage" href="/book/1/ch1_2">下一页</a>`,
      'https://a.example.com/book/1/ch1_2': `
        <div id="content"><p>一缕绯红月光洒入房间。</p></div>`,
    };

    const body = routes[req.url];
    return {
      url: req.url,
      status: body ? 200 : 404,
      text: body ?? '',
      latencyMs: 12,
      contentType: body?.startsWith('{') ? 'application/json' : 'text/html; charset=utf-8',
    };
  };

  it('aggregates search results across HTML and JSON sources', async () => {
    const sources = [
      ...parseLegadoSourceJson(htmlSourceJson),
      ...parseLegadoSourceJson(jsonSourceJson),
    ];

    const aggregated = await searchAllSources(sources, '诡秘', { fetcher: mockFetcher });
    expect(aggregated).toHaveLength(1);
    expect(aggregated[0].title).toBe('诡秘之主');
    expect(aggregated[0].candidates).toHaveLength(2);
  });

  it('fetches separate TOC, stitches multi-page chapter content, and logs debug trace', async () => {
    const [sourceA] = parseLegadoSourceJson(htmlSourceJson);
    const tocRes = await fetchBookInfoAndToc(sourceA, 'https://a.example.com/book/1', mockFetcher);
    expect(tocRes.intro).toBe('蒸汽与机械的浪潮中');
    expect(tocRes.chapters).toHaveLength(2);

    const content = await fetchChapterContent(sourceA, tocRes.chapters[0].url, mockFetcher);
    expect(content).toBe('痛！好痛！\n\n一缕绯红月光洒入房间。');

    const logs = await debugBookSource(sourceA, '诡秘', mockFetcher);
    expect(logs.some((l) => l.level === 'ok' && l.message.includes('正文解析成功'))).toBe(true);
  });

  it('opens a novel from its first chapter when the source returns its catalog newest first', async () => {
    const [source] = parseLegadoSourceJson(htmlSourceJson);
    const bookUrl = 'https://a.example.com/book/2';
    const fetcher: RequestFetcher = async ({ url }) => ({
      url,
      status: 200,
      text: `
        <ul id="chapters">
          <li><a href="/book/2/end">尾声 归途</a></li>
          <li><a href="/book/2/middle">赴约</a></li>
          <li><a href="/book/2/start">楔子 初遇</a></li>
        </ul>`,
      latencyMs: 12,
      contentType: 'text/html',
    });

    const toc = await fetchBookInfoAndToc(source, bookUrl, fetcher, '尾声 归途');
    expect(toc.chapters.map(({ title }) => title)).toEqual(['楔子 初遇', '赴约', '尾声 归途']);
    expect(toc.chapters[0].url).toBe('https://a.example.com/book/2/start');
    expect(toc.latestChapter).toBe('尾声 归途');
  });
});

describe('Chapter matcher for source switching', () => {
  it('matches exact title or chapter number cleanly', () => {
    const toc = [
      { title: '第1章 启程', url: '/1' },
      { title: '12. 新世界', url: '/12' },
      { title: '第13章 归来', url: '/13' },
    ];
    expect(findMatchingChapterIndex(toc, '第 13 章：归来', 0)).toBe(2);
    expect(findMatchingChapterIndex(toc, '第12章 异变', 0)).toBe(1);
    expect(findMatchingChapterIndex(toc, '完全不同标题', 99)).toBe(2);
  });

  it('filters unrelated homepage noise and prioritizes exact title matches', () => {
    expect(scoreSearchRelevance('热门推荐无关小说', '路人甲', '诡秘之主')).toBe(0);
    expect(scoreSearchRelevance('诡秘之主', '乌贼', '诡秘之主')).toBeGreaterThan(
      scoreSearchRelevance('诡秘之主同人', '其他作者', '诡秘之主')
    );
  });

  it('assigns shared import batch group and checks source reachability concurrently', async () => {
    const grp = inferImportGroupName({ url: 'https://raw.example.com/list/my-pack.json' });
    expect(grp).toBe('raw.example.com · my-pack');

    const batch = parseLegadoSourceJson(
      JSON.stringify([
        {
          bookSourceName: '正常源',
          bookSourceUrl: 'https://ok.example.com',
          searchUrl: '/s?q={{key}}',
        },
        {
          bookSourceName: '挂掉源',
          bookSourceUrl: 'https://dead.example.com',
          searchUrl: '/s?q={{key}}',
        },
      ]),
      grp
    );
    expect(batch.every((s) => s.groupName === grp)).toBe(true);

    const checkResults = await checkBookSources(batch, {
      fetcher: async (req) => {
        if (req.url.includes('ok.example.com')) {
          return { url: req.url, status: 200, text: 'ok', latencyMs: 55, contentType: 'text/html' };
        }
        throw new Error('ECONNREFUSED');
      },
    });
    const okRes = checkResults.find((r) => r.sourceId === batch[0].id);
    const deadRes = checkResults.find((r) => r.sourceId === batch[1].id);
    expect(okRes?.reachable).toBe(true);
    expect(okRes?.latencyMs).toBe(55);
    expect(deadRes?.reachable).toBe(false);
    expect(deadRes?.latencyMs).toBe(-1);
  });

  it('auto-detects mislabeled comic sources from name or image content rules', () => {
    const parsed = parseLegadoSourceJson(
      JSON.stringify([
        {
          bookSourceName: '拷贝漫画高速源',
          bookSourceUrl: 'https://copy.example.com',
          bookSourceType: 0,
        },
        {
          bookSourceName: '神秘图站',
          bookSourceUrl: 'https://img.example.com',
          bookSourceType: 0,
          ruleContent: { content: '.comic-page img@data-original' },
        },
      ])
    );
    expect(parsed[0].bookType).toBe('comic');
    expect(parsed[1].bookType).toBe('comic');
  });

  it('supports bare text/href TOC rules, ruleBookInfo.init, <js> stripping, bracket index, and #comments', async () => {
    // 1. Bare text / href on <a> + #comment in bookSourceUrl + <js> block + bracket [-1]
    const bareSource = parseLegadoSourceJson(
      JSON.stringify({
        bookSourceName: '真实规则兼容源',
        bookSourceUrl: 'https://real.example.com/##@作者备注',
        searchUrl: 'https://real.example.com/<,page/{{page}}/>?s={{key}}',
        ruleSearch: {
          bookList: '<js>result=result</js>\n.book-item',
          name: 'a@text',
          bookUrl: 'a@href##$##,{\x27webView\x27: true}',
        },
        ruleToc: {
          chapterList: '.chapters_frame[-1]@a',
          chapterName: 'text',
          chapterUrl: 'href',
        },
        ruleContent: {
          content: 'id.chaptercontent@p!0:-1@html',
        },
      })
    )[0];

    const reqPage1 = buildLegadoRequest(
      'https://real.example.com/##@作者备注',
      'https://real.example.com/<,page/{{page}}/>?s={{key}}',
      undefined,
      { key: '剑来', page: 1 }
    );
    expect(reqPage1.url).toBe(`https://real.example.com/?s=${encodeURIComponent('剑来')}`);

    const fetcher: RequestFetcher = async (req) => {
      if (req.url === 'https://real.example.com/book/42') {
        return {
          url: req.url,
          status: 200,
          latencyMs: 10,
          contentType: 'text/html',
          text: `
            <div class="chapters_frame"><a href="/old">旧卷</a></div>
            <div class="chapters_frame">
              <a href="/c/1">第一章 启程</a>
              <a href="/c/2">第二章 破境</a>
            </div>`,
        };
      }
      if (req.url === 'https://real.example.com/c/1') {
        return {
          url: req.url,
          status: 200,
          latencyMs: 10,
          contentType: 'text/html',
          text: '<div id="chaptercontent"><p>顶部广告</p><p>正文第一段</p><p>正文第二段</p><p>底部广告</p></div>',
        };
      }
      return { url: req.url, status: 404, latencyMs: 5, contentType: 'text/html', text: '' };
    };

    const tocRes = await fetchBookInfoAndToc(bareSource, 'https://real.example.com/book/42', fetcher);
    expect(tocRes.chapters).toHaveLength(2);
    expect(tocRes.chapters[0]).toEqual({
      title: '第一章 启程',
      url: 'https://real.example.com/c/1',
    });

    const body = await fetchChapterContent(bareSource, tocRes.chapters[0].url, fetcher);
    expect(body).toBe('正文第一段\n\n正文第二段');

    // 2. JSON source with ruleBookInfo.init + bare JSON keys
    const jsonSource = parseLegadoSourceJson(
      JSON.stringify({
        bookSourceName: 'JSON嵌套详情源',
        bookSourceUrl: 'https://json.example.com',
        ruleBookInfo: {
          init: 'data',
          intro: 'summary',
          tocUrl: '/api/toc?id={{$.bookId}}',
        },
        ruleToc: {
          chapterList: 'data.list[*]',
          chapterName: 'title',
          chapterUrl: '/api/ch/{{$.cid}}',
        },
        ruleContent: {
          content: 'data.content##广告##',
        },
      })
    )[0];

    const jsonFetcher: RequestFetcher = async (req) => {
      if (req.url === 'https://json.example.com/api/book/7') {
        return {
          url: req.url,
          status: 200,
          latencyMs: 8,
          contentType: 'application/json',
          text: JSON.stringify({ data: { bookId: 7, summary: '简介文本' } }),
        };
      }
      if (req.url === 'https://json.example.com/api/toc?id=7') {
        return {
          url: req.url,
          status: 200,
          latencyMs: 8,
          contentType: 'application/json',
          text: JSON.stringify({ data: { list: [{ cid: 11, title: '第1章' }] } }),
        };
      }
      if (req.url === 'https://json.example.com/api/ch/11') {
        return {
          url: req.url,
          status: 200,
          latencyMs: 8,
          contentType: 'application/json',
          text: JSON.stringify({ data: { content: '纯净内容广告' } }),
        };
      }
      return { url: req.url, status: 404, latencyMs: 5, contentType: 'application/json', text: '' };
    };

    const jsonToc = await fetchBookInfoAndToc(jsonSource, 'https://json.example.com/api/book/7', jsonFetcher);
    expect(jsonToc.intro).toBe('简介文本');
    expect(jsonToc.chapters).toEqual([{ title: '第1章', url: 'https://json.example.com/api/ch/11' }]);
    const jsonContent = await fetchChapterContent(jsonSource, jsonToc.chapters[0].url, jsonFetcher);
    expect(jsonContent).toBe('纯净内容');
  });

  it('parses comic sources with $.. JSONPath, reversed TOC (-), img outerHTML, and lazy data-original', async () => {
    const comicJsonSource = parseLegadoSourceJson(
      JSON.stringify({
        bookSourceName: '测试漫画JSON源',
        bookSourceUrl: 'https://comic.example.com',
        bookSourceType: 2,
        searchUrl: '/search?q={{key}}',
        ruleSearch: {
          bookList: '$..list[*]',
          name: '$.title',
          bookUrl: '/info?id={$.comic_id}',
        },
        ruleBookInfo: {
          tocUrl: '/chapters?comic_id={{$..comic_id}}',
        },
        ruleToc: {
          chapterList: '-$.data[*]',
          chapterName: '$.name',
          chapterUrl: '/chapter/{$.cid}',
        },
        ruleContent: {
          content: '$.data[*].image\n@js:result.split("\\n").map(x=>"<img src=\\""+x+"\\">").join("\\n")',
        },
      })
    )[0];

    const comicFetcher: RequestFetcher = async (req) => {
      if (req.url === 'https://comic.example.com/info?id=99') {
        return {
          url: req.url,
          status: 200,
          latencyMs: 10,
          contentType: 'application/json',
          text: JSON.stringify({ payload: { comic_id: 99 } }),
        };
      }
      if (req.url === 'https://comic.example.com/chapters?comic_id=99') {
        return {
          url: req.url,
          status: 200,
          latencyMs: 10,
          contentType: 'application/json',
          text: JSON.stringify({
            data: [
              { cid: 2, name: '第2话' },
              { cid: 1, name: '第1话' },
            ],
          }),
        };
      }
      if (req.url === 'https://comic.example.com/chapter/1') {
        return {
          url: req.url,
          status: 200,
          latencyMs: 10,
          contentType: 'application/json',
          text: JSON.stringify({
            data: [
              { image: 'https://cdn.example.com/p1.webp' },
              { image: 'https://cdn.example.com/p2.webp' },
            ],
          }),
        };
      }
      return { url: req.url, status: 404, latencyMs: 5, contentType: 'text/html', text: '' };
    };

    const toc = await fetchBookInfoAndToc(comicJsonSource, 'https://comic.example.com/info?id=99', comicFetcher);
    // Leading `-` reverses descending chapter list so 第1话 comes first
    expect(toc.chapters.map((c) => c.title)).toEqual(['第1话', '第2话']);

    const content = await fetchChapterContent(comicJsonSource, toc.chapters[0].url, comicFetcher);
    expect(parseComicImages(content)).toEqual([
      'https://cdn.example.com/p1.webp',
      'https://cdn.example.com/p2.webp',
    ]);

    // HTML img lazy-load extraction prefers data-original over placeholder src
    const extracted = extractComicImageUrls(
      '<img src="/loading.gif" data-original="//img.example.com/1.jpg" /><img data-src="https://img.example.com/2.png" />',
      'https://comic.example.com/read/1'
    );
    expect(extracted).toEqual([
      'https://img.example.com/1.jpg',
      'https://img.example.com/2.png',
    ]);
  });

  it('executes @put/@get vars and pure-JS Legado tocUrl transforms (mangacopy / mkz / g-mh patterns)', async () => {
    // Pattern 1: 武芊漫画 @put:{comic_id:$..comic_id} + @get:{comic_id}
    const mkzSource = parseLegadoSourceJson(
      JSON.stringify({
        bookSourceName: '武芊漫画测试',
        bookSourceUrl: 'https://comic.mkzcdn.com',
        bookSourceType: 2,
        ruleBookInfo: {
          name: '@put:{comic_id:$..comic_id}',
          tocUrl: 'https://comic.mkzcdn.com/chapter/v1/?comic_id={{$..comic_id}}',
        },
        ruleToc: {
          chapterList: '$.data',
          chapterName: '$.title',
          chapterUrl:
            'https://comic.mkzcdn.com/chapter/content/?chapter_id={{$.chapter_id}}&comic_id=@get:{comic_id}',
        },
        ruleContent: {
          content: '$.data[*].image',
        },
      })
    )[0];

    const mkzFetcher: RequestFetcher = async (req) => {
      if (req.url.includes('/comic/info')) {
        return {
          url: req.url,
          status: 200,
          latencyMs: 5,
          contentType: 'application/json',
          text: JSON.stringify({ data: { comic_id: 12345, title: '测试漫' } }),
        };
      }
      if (req.url === 'https://comic.mkzcdn.com/chapter/v1/?comic_id=12345') {
        return {
          url: req.url,
          status: 200,
          latencyMs: 5,
          contentType: 'application/json',
          text: JSON.stringify({ data: [{ chapter_id: 77, title: '第1话' }] }),
        };
      }
      return { url: req.url, status: 404, latencyMs: 5, contentType: 'text/html', text: '' };
    };

    const mkzToc = await fetchBookInfoAndToc(
      mkzSource,
      'https://comic.mkzcdn.com/comic/info/?comic_id=12345',
      mkzFetcher
    );
    expect(mkzToc.chapters).toEqual([
      {
        title: '第1话',
        url: 'https://comic.mkzcdn.com/chapter/content/?chapter_id=77&comic_id=12345',
      },
    ]);

    // Pattern 2: 拷贝漫画 trailing <js> with undeclared variable `a = result.replace(...)`
    const copySource = parseLegadoSourceJson(
      JSON.stringify({
        bookSourceName: '拷贝漫画测试',
        bookSourceUrl: 'https://www.mangacopy.com/',
        bookSourceType: 2,
        ruleBookInfo: {
          init: '<js>java.t2s(result)</js>\n$..comic',
          tocUrl:
            "https://api.mangacopy.com/api/v3/comic/{{$..path_word}}\n<js>\na=result.replace(/\\s.*/g,'').replace(/$/,'/group/default/chapters?limit=100&offset=0')\na\n</js>",
        },
        ruleToc: {
          chapterList: '$..list[*]',
          chapterName: 'name',
          chapterUrl:
            'https://api.mangacopy.com/api/v3/comic/{{$.comic_path_word}}/chapter2/{{$.uuid}}',
        },
        ruleContent: { content: '$..url' },
      })
    )[0];

    const copyFetcher: RequestFetcher = async (req) => {
      if (req.url.includes('/comic2/testbook')) {
        return {
          url: req.url,
          status: 200,
          latencyMs: 5,
          contentType: 'application/json',
          text: JSON.stringify({ results: { comic: { path_word: 'testbook' } } }),
        };
      }
      if (
        req.url ===
        'https://api.mangacopy.com/api/v3/comic/testbook/group/default/chapters?limit=100&offset=0'
      ) {
        return {
          url: req.url,
          status: 200,
          latencyMs: 5,
          contentType: 'application/json',
          text: JSON.stringify({
            results: { list: [{ name: '第一话', comic_path_word: 'testbook', uuid: 'u1' }] },
          }),
        };
      }
      return { url: req.url, status: 404, latencyMs: 5, contentType: 'text/html', text: '' };
    };

    const copyToc = await fetchBookInfoAndToc(
      copySource,
      'https://api.mangacopy.com/api/v3/comic2/testbook',
      copyFetcher
    );
    expect(copyToc.chapters).toEqual([
      {
        title: '第一话',
        url: 'https://api.mangacopy.com/api/v3/comic/testbook/chapter2/u1',
      },
    ]);
  });

  it('evaluates @js: comic headers (CopyManga 410 fix), single-quoted headers, and strips quote-broken image options', () => {
    // 1. CopyManga @js: multiline JSON.stringify({...}) header
    const copyHeader = `@js:\nJSON.stringify({\n"platform":"1",\n"version":"9.9.9",\n"Accept": "application/json",\n"referer":baseUrl\n})`;
    const parsedCopy = parseSourceHeaders(copyHeader, 'https://www.mangacopy.com/#tag');
    expect(parsedCopy).toEqual({
      platform: '1',
      version: '9.9.9',
      Accept: 'application/json',
      referer: 'https://www.mangacopy.com/',
    });

    const req = buildLegadoRequest(
      'https://www.mangacopy.com/',
      'https://api.mangacopy.com/api/v3/comic/test/chapter2/u1',
      copyHeader
    );
    expect(req.headers.platform).toBe('1');
    expect(req.headers.version).toBe('9.9.9');
    expect(req.headers.Accept).toBe('application/json');
    expect(req.headers.referer).toBe('https://www.mangacopy.com/');

    // 2. Single-quoted header object (吉站漫画 style) + case-insensitive merge
    const singleQuotedHeader = `{\n  'User-Agent': "CustomAgent/1.0",\n  'sec-ch-ua-platform': "\\"Android\\"",\n  'referer': "https://manhuafree.com/"\n}`;
    const parsedSingle = parseSourceHeaders(singleQuotedHeader, 'https://manhuafree.com/');
    expect(parsedSingle['User-Agent']).toBe('CustomAgent/1.0');
    expect(parsedSingle.referer).toBe('https://manhuafree.com/');

    // 3. java.getWebViewUA() inside @js: header
    const uaHeader = `@js:\nJSON.stringify({\n"User-Agent": java.getWebViewUA()\n})`;
    expect(parseSourceHeaders(uaHeader)['User-Agent']).toContain('AppleWebKit');

    // 4. Quote-broken `<img src="url,{"headers":{"Referer":"..."}}">` & `<amp-img>` extraction
    const htmlWithQuotedOptions = [
      '<img src="https://f40-1-4.g-mh.online/p1.jpg,{"headers":{"Referer":"https://manhuafree.com/"}}">',
      '<amp-img data-src="https://cdn.example.com/p2.webp"></amp-img>',
    ].join('\n');
    const extracted = extractComicImageUrls(htmlWithQuotedOptions, 'https://manhuafree.com/');
    expect(extracted).toEqual([
      'https://f40-1-4.g-mh.online/p1.jpg',
      'https://cdn.example.com/p2.webp',
    ]);
  });

  it('normalizes TOCs with top 最新章节 duplicates, descending prefixes, and fully reversed lists', () => {
    expect(extractChapterOrderNumber('178 第 178 章')).toBe(178);
    expect(extractChapterOrderNumber('1第1章')).toBe(1);
    expect(extractChapterOrderNumber('第一百零八章 大结局')).toBe(108);
    expect(extractChapterOrderNumber('Chapter 42')).toBe(42);

    // Case 1: Classic biquge top 最新章节 duplicate URLs (187..176 followed by 1..187)
    const biqugeRaw = [
      ...Array.from({ length: 12 }, (_, i) => ({
        title: `${187 - i} 第 ${187 - i} 章`,
        url: `https://biqu.test/c/${187 - i}`,
      })),
      ...Array.from({ length: 187 }, (_, i) => ({
        title: `${i + 1} 第 ${i + 1} 章`,
        url: `https://biqu.test/c/${i + 1}`,
      })),
    ];
    const fixed1 = normalizeTocChapters(biqugeRaw);
    expect(fixed1).toHaveLength(187);
    expect(fixed1[0].title).toBe('1 第 1 章');
    expect(fixed1[186].title).toBe('187 第 187 章');

    // Case 2: Non-duplicated descending latest prefix (`178, 177, 176, 1, 2, ..., 175`)
    const prefixOnly = [
      { title: '178 第 178 章', url: 'https://s.test/178' },
      { title: '177 第 177 章', url: 'https://s.test/177' },
      { title: '176 第 176 章', url: 'https://s.test/176' },
      ...Array.from({ length: 175 }, (_, i) => ({
        title: `${i + 1} 第 ${i + 1} 章`,
        url: `https://s.test/${i + 1}`,
      })),
    ];
    const fixed2 = normalizeTocChapters(prefixOnly);
    expect(fixed2).toHaveLength(178);
    expect(fixed2[0].title).toBe('1 第 1 章');
    expect(fixed2[175].title).toBe('176 第 176 章');
    expect(fixed2[177].title).toBe('178 第 178 章');

    // Case 3: Entire TOC listed newest-first (`第20章 .. 第1章`)
    const fullyReversed = Array.from({ length: 20 }, (_, i) => ({
      title: `第${20 - i}章`,
      url: `https://rev.test/${20 - i}`,
    }));
    const fixed3 = normalizeTocChapters(fullyReversed);
    expect(fixed3[0].title).toBe('第1章');
    expect(fixed3[19].title).toBe('第20章');

    // Case 4: Normal multi-volume TOC with prologue & extras must NOT be falsely altered
    const normalMultiVol = [
      { title: '楔子 序幕', url: 'https://n.test/0' },
      { title: '第1章 起航', url: 'https://n.test/1' },
      { title: '第2章 相遇', url: 'https://n.test/2' },
      { title: '第3章 试炼', url: 'https://n.test/3' },
      { title: '第4章 终局', url: 'https://n.test/4' },
      { title: '番外1 后记', url: 'https://n.test/ex1' },
    ];
    expect(normalizeTocChapters(normalMultiVol)).toEqual(normalMultiVol);
  });

  it('corrects short descending catalogs and leaves chapter numbering resets between volumes alone', () => {
    const shortCatalog = ['第２章 相逢', '第１章 启程'].map((title, index) => ({ title, url: `/short/${index}` }));
    const volumeCatalog = ['第一卷 第三章', '第二卷 第一章'].map((title, index) => ({ title, url: `/volume/${index}` }));
    const partialCatalog = [22, 21, 20, 19].map((number) => ({ title: `第${number}章`, url: `/partial/${number}` }));

    expect(normalizeTocChapters(shortCatalog)).toEqual([...shortCatalog].reverse());
    expect(normalizeTocChapters(volumeCatalog)).toEqual(volumeCatalog);
    expect(normalizeTocChapters(partialCatalog)).toEqual([...partialCatalog].reverse());
  });
});
