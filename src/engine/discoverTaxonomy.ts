import type { DiscoverableSourceItem } from '@/engine/discoverService';
import type { DiscoverEntry } from '@/engine/discoverTypes';
import type { BookSourceRecord } from '@/types/models';

export interface UnifiedGenreDef {
  id: string;
  label: string;
  keywords: RegExp;
}

export const UNIFIED_NOVEL_GENRES: UnifiedGenreDef[] = [
  { id: 'xuanhuan', label: '玄幻', keywords: /玄幻|奇幻|异界|异世|魔法|魔幻|东方玄幻|西方奇幻/i },
  { id: 'xianxia', label: '仙侠', keywords: /仙侠|修真|修仙|武侠|洪荒|剑侠|古典仙侠/i },
  { id: 'dushi', label: '都市', keywords: /都市|现实|职场|商战|异能|娱乐|生活|豪门/i },
  { id: 'lishi', label: '历史', keywords: /历史|军事|架空|穿越|古代|三国|战争|明朝|秦汉/i },
  { id: 'kehuan', label: '科幻', keywords: /科幻|未来|末世|星际|赛博|机甲|时空|进化|无限/i },
  { id: 'xuanyi', label: '悬疑', keywords: /悬疑|灵异|推理|侦探|恐怖|惊悚|诡异|探险|盗墓/i },
  { id: 'qingxiaoshuo', label: '轻小说', keywords: /轻小说|二次元|同人|动漫|衍生|日轻|宅文/i },
  {
    id: 'yanqing',
    label: '言情',
    keywords: /言情|现言|古言|甜宠|纯爱|耽美|女频|女生|校园|青春|宫斗|宅斗|种田|快穿|浪漫/i,
  },
  { id: 'youxi', label: '游戏', keywords: /游戏|网游|电竞|竞技|体育|系统|诸天|虚拟/i },
  { id: 'wanben', label: '完本', keywords: /完本|完结|全本/i },
];

export const UNIFIED_COMIC_GENRES: UnifiedGenreDef[] = [
  { id: 'qihuan', label: '奇幻', keywords: /奇幻|魔法|魔幻|玄幻|仙侠|冒险|神鬼|妖怪|异能/i },
  { id: 'rexue', label: '热血', keywords: /热血|少年|格斗|动作|武侠|战斗|机战/i },
  { id: 'lianai', label: '恋爱', keywords: /恋爱|爱情|纯爱|少女|言情|甜宠|后宫|百合|耽美|BL|GL/i },
  { id: 'xiaoyuan', label: '校园', keywords: /校园|青春|学园|社团/i },
  { id: 'richang', label: '日常', keywords: /日常|生活|治愈|搞笑|喜剧|欢乐|萌系|美食|职场/i },
  { id: 'yishijie', label: '异世界', keywords: /异世界|穿越|重生|转生|系统|轻改|同人/i },
  { id: 'xuanyi', label: '悬疑', keywords: /悬疑|推理|侦探|恐怖|惊悚|灵异|猎奇|黑暗|犯罪/i },
  { id: 'kehuan', label: '科幻', keywords: /科幻|机甲|未来|末世|赛博|星际/i },
  { id: 'gufeng', label: '古风', keywords: /古风|古装|历史|战争|宫廷|架空|武林/i },
  { id: 'jingji', label: '竞技', keywords: /竞技|体育|运动|游戏|电竞|音乐/i },
  { id: 'wanjie', label: '完结', keywords: /完结|全本|已完结/i },
];

export function getUnifiedGenres(bookType: 'novel' | 'comic'): UnifiedGenreDef[] {
  return bookType === 'comic' ? UNIFIED_COMIC_GENRES : UNIFIED_NOVEL_GENRES;
}

/**
 * Matches a raw source category/explore title (e.g. "玄幻小说", "历史军事", "校园恋爱")
 * to its best unified genre ID, or returns `null` for non-genre noise (such as book titles
 * like "太荒吞天诀" or "盖世神医" stuffed into a Legado `exploreUrl`).
 */
export function matchTitleToUnifiedGenre(
  rawTitle: string,
  bookType: 'novel' | 'comic'
): string | null {
  const clean = rawTitle.replace(/[【】\[\]🔥✨★☆•·—\-_()\s]+/g, '').trim();
  if (!clean || clean.length > 14) return null;

  const genres = getUnifiedGenres(bookType);
  // First pass: exact label match (highest precision)
  for (const g of genres) {
    if (clean === g.label || clean === `${g.label}小说` || clean === `${g.label}漫画`) {
      return g.id;
    }
  }
  // Second pass: keyword match
  for (const g of genres) {
    if (g.keywords.test(clean)) {
      return g.id;
    }
  }
  return null;
}

export interface UnifiedGenreCandidate {
  sourceItem: DiscoverableSourceItem;
  source: BookSourceRecord;
  entry: DiscoverEntry;
}

/**
 * Collects all `(source, entry)` pairs across `pool` that correspond to `genreId`,
 * prioritizing `preferredSourceId` first (if it supports that genre), followed by
 * the already health-and-latency-ranked order of `pool`.
 */
export function resolveCandidatesForUnifiedGenre(
  pool: DiscoverableSourceItem[],
  bookType: 'novel' | 'comic',
  genreId: string,
  preferredSourceId?: string | null
): UnifiedGenreCandidate[] {
  const matched: UnifiedGenreCandidate[] = [];

  for (const sourceItem of pool) {
    const caps = sourceItem.capabilities;
    const allEntries: DiscoverEntry[] = [
      ...caps.categoryGroups.flatMap((g) => g.entries),
      ...caps.rankEntries,
      ...caps.featuredEntries,
    ];
    const seenIds = new Set<string>();
    let bestEntry: DiscoverEntry | null = null;
    let bestScore = -1;

    const genreDef = getUnifiedGenres(bookType).find((g) => g.id === genreId);
    for (const entry of allEntries) {
      if (seenIds.has(entry.id)) continue;
      seenIds.add(entry.id);
      if (matchTitleToUnifiedGenre(entry.title, bookType) !== genreId) continue;

      let score = 10;
      const clean = entry.title.trim();
      if (genreDef && (clean === genreDef.label || clean === `${genreDef.label}小说` || clean === `${genreDef.label}漫画`)) {
        score += 20;
      }
      if (entry.kind === 'venera_category' || entry.kind === 'legado_url') {
        score += 5;
      }
      if (score > bestScore) {
        bestScore = score;
        bestEntry = entry;
      }
    }

    if (bestEntry) {
      matched.push({
        sourceItem,
        source: sourceItem.source,
        entry: bestEntry,
      });
    }
  }

  if (preferredSourceId) {
    matched.sort((a, b) => {
      const aPref = a.source.id === preferredSourceId ? 1 : 0;
      const bPref = b.source.id === preferredSourceId ? 1 : 0;
      return bPref - aPref;
    });
  }

  return matched;
}

export interface UnifiedGenreTabSummary {
  genre: UnifiedGenreDef;
  matchCount: number;
}

/**
 * Returns unified standard genres for `bookType`, annotated with how many enabled
 * discoverable sources support each genre.
 */
export function buildUnifiedGenreSummaries(
  pool: DiscoverableSourceItem[],
  bookType: 'novel' | 'comic'
): UnifiedGenreTabSummary[] {
  return getUnifiedGenres(bookType).map((genre) => ({
    genre,
    matchCount: resolveCandidatesForUnifiedGenre(pool, bookType, genre.id).length,
  }));
}
