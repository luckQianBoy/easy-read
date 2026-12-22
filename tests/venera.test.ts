import { describe, expect, it } from 'vitest';

import {
  parseComicImageHeaders,
  parseComicImages,
  serializeComicImages,
} from '@/engine/sourceRunner';
import {
  BUILTIN_SUBSCRIPTION_PRESETS,
  createSubscriptionFromPreset,
  formatRelativeSyncTime,
  isSubscriptionDue,
  mergeRefreshedGroupSources,
} from '@/engine/sourceSubscription';
import { createUuid, VeneraConvert } from '@/engine/veneraCrypto';
import { VeneraHtmlDocument } from '@/engine/veneraDom';
import {
  buildVeneraBookSourceRecord,
  buildVeneraFetchCandidates,
  fetchVeneraBookInfoAndToc,
  fetchVeneraChapterImages,
  inspectVeneraSourceCapabilities,
  isVeneraJsSourceCode,
  isVeneraSourceRecord,
  loginVeneraSource,
  logoutVeneraSource,
  normalizeVeneraRequestUrl,
  parseVeneraIndexJson,
  searchWithVeneraSource,
  updateVeneraSourceSettings,
} from '@/engine/veneraRuntime';

describe('VeneraConvert crypto & encoding', () => {
  it('matches standard RFC/NIST vectors for MD5, SHA1, SHA256, SHA512, and HMAC-SHA256', () => {
    const abc = VeneraConvert.encodeUtf8('abc');
    expect(VeneraConvert.decodeUtf8(abc)).toBe('abc');
    expect(VeneraConvert.hexEncode(VeneraConvert.md5(abc))).toBe(
      '900150983cd24fb0d6963f7d28e17f72'
    );
    expect(VeneraConvert.hexEncode(VeneraConvert.sha1(abc))).toBe(
      'a9993e364706816aba3e25717850c26c9cd0d89d'
    );
    expect(VeneraConvert.hexEncode(VeneraConvert.sha256(abc))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    );
    expect(VeneraConvert.hexEncode(VeneraConvert.sha512(abc))).toBe(
      'ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f'
    );
    // RFC 4231 Test Case 2 (key = "Jefe", data = "what do ya want for nothing?")
    expect(
      VeneraConvert.hmacString(
        VeneraConvert.encodeUtf8('Jefe'),
        VeneraConvert.encodeUtf8('what do ya want for nothing?'),
        'sha256'
      )
    ).toBe('5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843');
  });

  it('roundtrips Base64, AES-CBC, AES-ECB, and UTF-8 Chinese text', () => {
    const chinese = '易读漫画 · 哔咔与拷贝漫画测试 1234567890';
    const b64 = VeneraConvert.encodeBase64(VeneraConvert.encodeUtf8(chinese));
    expect(VeneraConvert.decodeUtf8(VeneraConvert.decodeBase64(b64))).toBe(chinese);

    const key = VeneraConvert.encodeUtf8('0123456789abcdef');
    const iv = VeneraConvert.encodeUtf8('abcdef0123456789');

    const cbcEnc = VeneraConvert.encryptAesCbc(VeneraConvert.encodeUtf8(chinese), key, iv);
    const cbcDec = VeneraConvert.decryptAesCbc(cbcEnc, key, iv);
    expect(VeneraConvert.decodeUtf8(cbcDec)).toBe(chinese);

    const ecbEnc = VeneraConvert.encryptAesEcb(VeneraConvert.encodeUtf8(chinese), key);
    const ecbDec = VeneraConvert.decryptAesEcb(ecbEnc, key);
    expect(VeneraConvert.decodeUtf8(ecbDec)).toBe(chinese);

    expect(createUuid()).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
    );
  });
});

describe('VeneraHtmlDocument DOM shim', () => {
  it('supports querySelector, scoped > selectors, attributes, siblings, and text', () => {
    const html = `
      <div id="root" class="list main">
        <div class="comics-card"><a href="/comic/one-piece"><span>海贼王</span></a><img src="https://img.test/op.jpg" /></div>
        <div class="comics-card"><a href="/comic/naruto"><span>火影忍者</span></a></div>
      </div>
    `;
    const doc = new VeneraHtmlDocument(html);
    const root = doc.getElementById('root');
    expect(root?.classNames).toEqual(['list', 'main']);
    const cards = doc.querySelectorAll('div.comics-card');
    expect(cards).toHaveLength(2);
    expect(cards[0].querySelector('> a')?.attributes.href).toBe('/comic/one-piece');
    expect(cards[0].querySelector('span')?.text).toBe('海贼王');
    expect(cards[0].nextElementSibling?.querySelector('span')?.text).toBe('火影忍者');
    expect(cards[1].previousElementSibling?.querySelector('img')?.attributes.src).toBe(
      'https://img.test/op.jpg'
    );
    doc.dispose();
  });
});

describe('Venera URL normalization, index parser, and ComicSource execution', () => {
  it('normalizes GitHub repo URLs and parses Venera index.json with mirrors', () => {
    const cand = buildVeneraFetchCandidates('https://github.com/venera-app/venera-configs');
    expect(cand.isLikelyIndex).toBe(true);
    expect(cand.urls[0]).toBe('https://cdn.jsdelivr.net/gh/venera-app/venera-configs@main/index.json');
    expect(cand.urls[1]).toBe('https://raw.githubusercontent.com/venera-app/venera-configs/main/index.json');

    const indexJson = JSON.stringify([
      { name: 'Picacg', fileName: 'picacg.js', key: 'picacg', version: '1.0.6' },
      { name: '包子漫画', fileName: 'baozi.js', key: 'baozi', version: '1.1.6' },
    ]);
    const entries = parseVeneraIndexJson(indexJson, cand.urls[0]);
    expect(entries).toHaveLength(2);
    expect(entries?.[0].downloadUrls[0]).toBe(
      'https://cdn.jsdelivr.net/gh/venera-app/venera-configs@main/picacg.js'
    );
    expect(entries?.[0].downloadUrls[1]).toBe(
      'https://raw.githubusercontent.com/venera-app/venera-configs/main/picacg.js'
    );

    expect(normalizeVeneraRequestUrl('https://bzmgcn.com/search?q=海贼王 1')).toBe(
      'https://bzmgcn.com/search?q=%E6%B5%B7%E8%B4%BC%E7%8E%8B%201'
    );
    expect(normalizeVeneraRequestUrl('https://api.test/search?q=%E6%B5%B7%E8%B4%BC%E7%8E%8B')).toBe(
      'https://api.test/search?q=%E6%B5%B7%E8%B4%BC%E7%8E%8B'
    );
    expect(normalizeVeneraRequestUrl('undefined/comics')).toBe('');
  });

  it('executes a full ComicSource lifecycle (settings, login, search, info, chapters, images)', async () => {
    const sampleScript = `
      class DemoComic extends ComicSource {
        name = "演示漫画"
        key = "demo_comic"
        version = "1.2.3"
        url = "https://cdn.jsdelivr.net/gh/demo/demo@main/demo.js"
        settings = {
          quality: {
            title: "画质",
            type: "select",
            options: [{ value: "hd", text: "高清" }, { value: "raw", text: "原图" }],
            default: "hd"
          }
        }
        account = {
          login: async (acc, pwd) => {
            if (pwd !== "secret") throw new Error("密码错误");
            this.saveData("token", "tok_" + acc);
            return "ok";
          },
          logout: () => {
            this.deleteData("token");
          }
        }
        search = {
          optionList: [{ options: ["dd-最新", "da-最旧"] }],
          load: async (keyword, options, page) => {
            return {
              comics: [
                new Comic({
                  id: "c_100",
                  title: keyword + " (" + options[0] + ")",
                  subTitle: "尾田荣一郎",
                  cover: "https://cdn.test/cover.jpg",
                  tags: ["热血", "冒险"]
                })
              ],
              maxPage: 1
            };
          }
        }
        comic = {
          loadInfo: async (id) => {
            const g1 = new Map([["ep1", "第1话"], ["ep2", "第2话"]]);
            const g2 = new Map([["sp1", "番外篇"]]);
            return new ComicDetails({
              title: "海贼王",
              cover: "https://cdn.test/cover_hd.jpg",
              description: "成为海贼王的男人",
              chapters: new Map([["连载", g1], ["番外", g2]])
            });
          },
          loadEp: async (comicId, epId) => {
            const q = this.loadSetting("quality");
            const tok = this.loadData("token") || "guest";
            return {
              images: [
                "https://img.test/" + comicId + "/" + epId + "/" + q + "/" + tok + "/1.jpg",
                "https://img.test/" + comicId + "/" + epId + "/" + q + "/" + tok + "/2.jpg"
              ]
            };
          },
          onImageLoad: async (url) => ({
            url,
            headers: { Referer: "https://demo.test/", "User-Agent": "DemoAgent/1.0" }
          })
        }
      }
    `;

    expect(isVeneraJsSourceCode(sampleScript)).toBe(true);
    let rec = buildVeneraBookSourceRecord(sampleScript, { groupName: 'Venera 测试' });
    expect(isVeneraSourceRecord(rec)).toBe(true);
    expect(rec.name).toBe('演示漫画');
    expect(rec.bookType).toBe('comic');

    // Inspect capabilities
    const caps = inspectVeneraSourceCapabilities(rec);
    expect(caps?.hasLogin).toBe(true);
    expect(caps?.isLogged).toBe(false);
    expect(caps?.settings[0].value).toBe('hd');

    // Update settings + login
    rec = { ...rec, rawJson: updateVeneraSourceSettings(rec, { quality: 'raw' }) };
    rec = { ...rec, rawJson: await loginVeneraSource(rec, 'luffy', 'secret') };
    const capsAfter = inspectVeneraSourceCapabilities(rec);
    expect(capsAfter?.isLogged).toBe(true);
    expect(capsAfter?.username).toBe('luffy');
    expect(capsAfter?.settings[0].value).toBe('raw');

    // Search
    const searchRes = await searchWithVeneraSource(rec, '海贼王');
    expect(searchRes.items).toHaveLength(1);
    expect(searchRes.items[0].title).toBe('海贼王 (dd)');
    expect(searchRes.items[0].author).toBe('尾田荣一郎');

    // Info & multi-group chapters
    const info = await fetchVeneraBookInfoAndToc(rec, searchRes.items[0].bookUrl);
    expect(info.chapters).toHaveLength(3);
    expect(info.chapters[0].title).toBe('[连载] 第1话');
    expect(info.chapters[2].title).toBe('[番外] 番外篇');

    // Chapter images + headers serialization
    const ep = await fetchVeneraChapterImages(rec, info.chapters[0].url);
    expect(ep.images).toEqual([
      'https://img.test/c_100/ep1/raw/tok_luffy/1.jpg',
      'https://img.test/c_100/ep1/raw/tok_luffy/2.jpg',
    ]);
    expect(ep.headers).toEqual({
      Referer: 'https://demo.test/',
      'User-Agent': 'DemoAgent/1.0',
    });

    const serialized = serializeComicImages(ep.images, ep.headers);
    expect(parseComicImages(serialized)).toEqual(ep.images);
    expect(parseComicImageHeaders(serialized)).toEqual(ep.headers);

    // Logout
    rec = { ...rec, rawJson: await logoutVeneraSource(rec) };
    expect(inspectVeneraSourceCapabilities(rec)?.isLogged).toBe(false);
  });
});

describe('Source subscriptions & group refresh merge', () => {
  it('provides 1 built-in novel (extended full) and 2 built-in comic periodic subscriptions', () => {
    const novels = BUILTIN_SUBSCRIPTION_PRESETS.filter((p) => p.bookType === 'novel');
    const comics = BUILTIN_SUBSCRIPTION_PRESETS.filter((p) => p.bookType === 'comic');
    expect(novels).toHaveLength(1);
    expect(novels[0].id).toBe('sub_builtin_tickmao_ext');
    expect(comics).toHaveLength(2);
  });

  it('evaluates subscription due schedule and relative sync times accurately', () => {
    const now = 1_750_000_000_000;
    const sub = createSubscriptionFromPreset(BUILTIN_SUBSCRIPTION_PRESETS[0], now);
    expect(isSubscriptionDue(sub, now)).toBe(true);
    expect(isSubscriptionDue({ ...sub, lastSyncedAt: now - 23 * 3600_000 }, now)).toBe(false);
    expect(isSubscriptionDue({ ...sub, lastSyncedAt: now - 25 * 3600_000 }, now)).toBe(true);
    expect(isSubscriptionDue({ ...sub, intervalHours: 0 }, now)).toBe(false);
    expect(isSubscriptionDue({ ...sub, autoUpdate: false }, now)).toBe(false);

    expect(formatRelativeSyncTime(0, now)).toBe('尚未同步');
    expect(formatRelativeSyncTime(now - 30_000, now)).toBe('刚刚更新');
    expect(formatRelativeSyncTime(now - 5 * 60_000, now)).toBe('5 分钟前');
    expect(formatRelativeSyncTime(now - 3 * 3600_000, now)).toBe('3 小时前');
    expect(formatRelativeSyncTime(now - 2 * 86400_000, now)).toBe('2 天前');
  });

  it('merges refreshed group sources while re-enabling fixed dead rules and pruning retired ones', () => {
    const existing = [
      {
        id: 's1',
        name: '源1',
        url: 'https://a.test',
        groupName: 'G1',
        bookType: 'novel' as const,
        enabled: false,
        latencyMs: -1,
        ruleSummary: 'CSS',
        rawJson: '{"v":1}',
        updatedAt: 1,
      },
      {
        id: 's2',
        name: '源2（用户手动关）',
        url: 'https://b.test',
        groupName: 'G1',
        bookType: 'novel' as const,
        enabled: false,
        latencyMs: 120,
        ruleSummary: 'CSS',
        rawJson: '{"v":1}',
        updatedAt: 1,
      },
      {
        id: 's_old',
        name: '已下架旧源',
        url: 'https://old.test',
        groupName: 'G1',
        bookType: 'novel' as const,
        enabled: true,
        latencyMs: 200,
        ruleSummary: 'CSS',
        rawJson: '{"v":1}',
        updatedAt: 1,
      },
      {
        id: 'other_group',
        name: '其他组源',
        url: 'https://other.test',
        groupName: 'G2',
        bookType: 'novel' as const,
        enabled: true,
        latencyMs: 100,
        ruleSummary: 'CSS',
        rawJson: '{"v":1}',
        updatedAt: 1,
      },
    ];

    const incoming = [
      { ...existing[0], enabled: true, latencyMs: null, rawJson: '{"v":2}' },
      { ...existing[1], enabled: true, latencyMs: null, rawJson: '{"v":1}' },
      {
        id: 's_new',
        name: '新增源',
        url: 'https://new.test',
        groupName: 'G1',
        bookType: 'novel' as const,
        enabled: true,
        latencyMs: null,
        ruleSummary: 'CSS',
        rawJson: '{"v":1}',
        updatedAt: 2,
      },
    ];

    const diff = mergeRefreshedGroupSources(existing, incoming, 'G1');
    expect(diff.toRemoveIds).toEqual(['s_old']);
    expect(diff.skippedDuplicateCount).toBe(0);
    const s1 = diff.toUpsert.find((x) => x.id === 's1');
    const s2 = diff.toUpsert.find((x) => x.id === 's2');
    const sNew = diff.toUpsert.find((x) => x.id === 's_new');
    expect(s1?.enabled).toBe(true); // upstream updated a previously unreachable source -> auto re-enabled!
    expect(s1?.latencyMs).toBeNull();
    expect(s2?.enabled).toBe(false); // user manually disabled a working source -> preserved!
    expect(s2?.latencyMs).toBe(120);
    expect(sNew?.enabled).toBe(true);
  });

  it('skips overwriting sources owned by protected higher-priority groups (e.g. CN-direct Venera)', () => {
    const existing = [
      {
        id: 'venera_copy_manga',
        name: '拷贝漫画（直连修复）',
        url: 'https://cn.example/copy_manga.js',
        groupName: 'Venera 中文漫画源（直连修复）',
        bookType: 'comic' as const,
        enabled: true,
        latencyMs: 90,
        ruleSummary: 'Venera JS · v1.4.3',
        rawJson: '{"ver":"cn"}',
        updatedAt: 10,
      },
    ];
    const incomingOfficial = [
      {
        ...existing[0],
        name: '拷贝漫画（官方）',
        url: 'https://official.example/copy_manga.js',
        groupName: 'Venera 官方漫画源',
        rawJson: '{"ver":"official"}',
        updatedAt: 20,
      },
      {
        id: 'venera_jm',
        name: '禁漫天堂',
        url: 'https://official.example/jm.js',
        groupName: 'Venera 官方漫画源',
        bookType: 'comic' as const,
        enabled: true,
        latencyMs: null,
        ruleSummary: 'Venera JS · v1.4.0',
        rawJson: '{"ver":"jm"}',
        updatedAt: 20,
      },
    ];

    const diff = mergeRefreshedGroupSources(existing, incomingOfficial, 'Venera 官方漫画源', {
      skipIfOwnedByGroups: new Set(['Venera 中文漫画源（直连修复）']),
    });
    expect(diff.skippedDuplicateCount).toBe(1);
    expect(diff.toUpsert.map((x) => x.id)).toEqual(['venera_jm']);
    expect(diff.toRemoveIds).toEqual([]);
  });
});
