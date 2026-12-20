import type { BookSourceRecord, BookType } from '@/types/models';

export interface LegadoRawSource {
  bookSourceName?: string;
  bookSourceUrl?: string;
  bookSourceGroup?: string;
  bookSourceType?: number;
  enabled?: boolean;
  searchUrl?: string;
  ruleSearch?: Record<string, unknown>;
  ruleBookInfo?: Record<string, unknown>;
  ruleToc?: Record<string, unknown>;
  ruleContent?: Record<string, unknown>;
  [key: string]: unknown;
}

const COMIC_NAME_HINT = /(?:漫画|韩漫|日漫|国漫|漫蛙|拷贝|哔咔|禁漫|comic|manga)/i;
const COMIC_CONTENT_HINT = /(?:<img|img[^|]*@(?:src|data-src|data-original))/i;

function mapLegadoBookType(raw: LegadoRawSource): BookType {
  if (raw.bookSourceType === 2) return 'comic';
  if (raw.bookSourceType === 1) return 'audio';

  const meta = `${raw.bookSourceName ?? ''} ${raw.bookSourceGroup ?? ''}`;
  if (COMIC_NAME_HINT.test(meta)) return 'comic';

  const contentRule =
    raw.ruleContent && typeof raw.ruleContent.content === 'string'
      ? raw.ruleContent.content
      : '';
  const imageStyle =
    raw.ruleContent && typeof raw.ruleContent.imageStyle === 'string'
      ? raw.ruleContent.imageStyle
      : '';
  if (imageStyle.toUpperCase() === 'FULL' || COMIC_CONTENT_HINT.test(contentRule)) {
    return 'comic';
  }

  return 'novel';
}

function detectRuleSummary(raw: LegadoRawSource): string {
  const serialized = JSON.stringify({
    s: raw.ruleSearch,
    t: raw.ruleToc,
    c: raw.ruleContent,
  });
  const tags: string[] = [];
  if (serialized.includes('@js:') || serialized.includes('<js>')) tags.push('JS');
  if (serialized.includes('$.') || serialized.includes('@json:')) tags.push('JSONPath');
  if (serialized.includes('//') || serialized.includes('@xpath:')) tags.push('XPath');
  if (serialized.includes('##')) tags.push('Regex');
  if (tags.length === 0) tags.push('CSS');
  return tags.slice(0, 3).join(' + ');
}

function stableSourceId(url: string, name: string): string {
  const base = `${url.trim()}::${name.trim()}`;
  let hash = 2166136261;
  for (let i = 0; i < base.length; i++) {
    hash ^= base.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `src_${(hash >>> 0).toString(16)}`;
}

export function inferImportGroupName(options: {
  customName?: string;
  url?: string;
  fileName?: string;
}): string {
  const custom = options.customName?.trim();
  if (custom) return custom;

  if (options.fileName?.trim()) {
    return options.fileName.trim().replace(/\.(json|txt)$/i, '');
  }

  if (options.url?.trim()) {
    try {
      const u = new URL(options.url.trim());
      const lastSeg = u.pathname.split('/').filter(Boolean).pop();
      if (lastSeg) {
        return `${u.hostname} · ${decodeURIComponent(lastSeg).replace(/\.json$/i, '')}`;
      }
      return u.hostname;
    } catch {
      return '网络订阅导入';
    }
  }

  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `导入分组 ${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

/**
 * Parses a Legado 3.0 JSON string (either a single book source object or an array)
 * into normalized BookSourceRecord entries for SQLite storage.
 * When `overrideGroupName` is provided, all sources in this import share that group.
 */
export function parseLegadoSourceJson(
  jsonText: string,
  overrideGroupName?: string
): BookSourceRecord[] {
  const parsed: unknown = JSON.parse(jsonText);
  const list: LegadoRawSource[] = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object'
      ? [parsed as LegadoRawSource]
      : [];

  const now = Date.now();
  const records: BookSourceRecord[] = [];
  const fixedGroup = overrideGroupName?.trim();

  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const name = typeof item.bookSourceName === 'string' ? item.bookSourceName.trim() : '';
    const url = typeof item.bookSourceUrl === 'string' ? item.bookSourceUrl.trim() : '';
    if (!name || !url) continue;

    records.push({
      id: stableSourceId(url, name),
      name,
      url,
      groupName:
        fixedGroup ||
        (typeof item.bookSourceGroup === 'string' && item.bookSourceGroup.trim()
          ? item.bookSourceGroup.trim()
          : '默认分组'),
      bookType: mapLegadoBookType(item),
      enabled: item.enabled !== false,
      latencyMs: null,
      ruleSummary: detectRuleSummary(item),
      rawJson: JSON.stringify(item),
      updatedAt: now,
    });
  }

  return records;
}
