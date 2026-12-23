const CN_DIGIT_MAP: Record<string, number> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

const CN_UNIT_MAP: Record<string, number> = {
  十: 10,
  百: 100,
  千: 1000,
  万: 10000,
};

const VOLUME_MARKER = /第\s*([0-9零〇一二两三四五六七八九十百千万]+)\s*卷/;

function parseChineseInt(raw: string): number | null {
  const s = raw.trim();
  if (!s) return null;
  if (/^\d+$/.test(s)) return Number(s);

  // Positional digits like 一八七
  if (Array.from(s).every((c) => c in CN_DIGIT_MAP)) {
    let n = 0;
    for (const c of s) n = n * 10 + CN_DIGIT_MAP[c];
    return n;
  }

  let total = 0;
  let section = 0;
  let current = 0;
  let sawAny = false;

  for (const ch of s) {
    if (ch in CN_DIGIT_MAP) {
      current = CN_DIGIT_MAP[ch];
      sawAny = true;
    } else if (ch in CN_UNIT_MAP) {
      const unit = CN_UNIT_MAP[ch];
      sawAny = true;
      if (unit === 10000) {
        section = (section + current) * unit;
        total += section;
        section = 0;
        current = 0;
      } else {
        if (current === 0 && unit === 10 && section === 0) {
          current = 1;
        }
        section += current * unit;
        current = 0;
      }
    } else {
      return null;
    }
  }

  return sawAny ? total + section + current : null;
}

/**
 * Extracts a numeric chapter index from common Chinese/English chapter titles:
 * e.g. `178 第 178 章`, `第1章 起点`, `第一百零二回`, `Chapter 12`, `003. 标题`.
 */
export function extractChapterOrderNumber(title: string): number | null {
  const clean = title.normalize('NFKC').trim();
  if (!clean) return null;

  // Prefer explicit `第X章/回/话/节/集` marker
  const explicitMatch = /第\s*([0-9零〇一二两三四五六七八九十百千万]+)\s*[章回话話节節集]/.exec(clean)
    ?? /第\s*([0-9零〇一二两三四五六七八九十百千万]+)\s*[卷篇]/.exec(clean);
  if (explicitMatch) {
    const n = parseChineseInt(explicitMatch[1]);
    if (n != null && n >= 0) return n;
  }

  // English `Chapter 12` / `Ch.12` / `Ep 12`
  const engMatch = /\b(?:chapter|chap|ch|ep|episode)\.?\s*(\d+)\b/i.exec(clean);
  if (engMatch) {
    return Number(engMatch[1]);
  }

  // Leading integer like `178 第 178 章` or `12. 标题` or `001 序幕`
  const leadingMatch = /^(\d{1,6})(?:[\s.:：、\-_第]|$)/.exec(clean);
  if (leadingMatch) {
    return Number(leadingMatch[1]);
  }

  return null;
}

function normalizeTitleForDedup(title: string): string {
  return title.normalize('NFKC').replace(/[\s\u3000·:：\-_.,，。！？!?'"]+/g, '').toLowerCase();
}

/**
 * Normalizes raw parsed TOC chapters so books always start from Chapter 1 in ascending order:
 * 1. Deduplicates URLs keeping the LAST occurrence (eliminates the common top "最新章节"
 *    reverse preview block found on Chinese novel sites while preserving the full chronological body).
 * 2. Deduplicates top-preview items whose title duplicates a chapter near the end of the TOC
 *    (even if the preview block used a slightly different URL).
 * 3. Moves any remaining short descending high-number prefix (e.g. `178, 177, 176, 1, 2, 3...`)
 *    to the end in ascending order.
 * 4. Reverses an entire TOC when it is unambiguously listed newest-first (`187, 186, ..., 1`).
 */
export function normalizeTocChapters<T extends { title: string; url: string | null }>(
  rawList: T[],
  latestChapter?: string
): T[] {
  if (rawList.length <= 1) return [...rawList];

  // Step 1: Keep-last URL deduplication (skip if many chapters share one fallback base URL)
  const urlCounts = new Map<string, number>();
  for (const item of rawList) {
    if (item.url) {
      urlCounts.set(item.url, (urlCounts.get(item.url) ?? 0) + 1);
    }
  }
  const lastIndexByUrl = new Map<string, number>();
  for (let i = 0; i < rawList.length; i++) {
    const u = rawList[i].url;
    if (u && (urlCounts.get(u) ?? 0) <= 4) {
      lastIndexByUrl.set(u, i);
    }
  }

  let list = rawList.filter((item, idx) => {
    const u = item.url;
    if (!u || !lastIndexByUrl.has(u)) return true;
    return lastIndexByUrl.get(u) === idx;
  });

  if (list.length <= 1) return list;

  // Step 2: Drop top-preview duplicates whose normalized title reappears in the main body tail
  const topWindow = list.length > 2 ? Math.min(25, Math.floor(list.length / 2)) : 0;
  const tailStart = Math.max(topWindow, list.length - 40);
  const tailTitles = new Set<string>();
  for (let i = tailStart; i < list.length; i++) {
    const key = normalizeTitleForDedup(list[i].title);
    if (key) tailTitles.add(key);
  }
  let topCut = 0;
  while (topCut < topWindow) {
    const key = normalizeTitleForDedup(list[topCut].title);
    if (key && tailTitles.has(key)) {
      topCut++;
    } else {
      break;
    }
  }
  if (topCut > 0) {
    list = list.slice(topCut);
  }

  // Step 3: Detect an un-duplicated high-number descending "最新章节" prefix before Chapter 1..N
  // Example: [178, 177, 176, 1, 2, 3, ..., 175] -> [1, 2, 3, ..., 175, 176, 177, 178]
  const nums = list.map((c) => extractChapterOrderNumber(c.title));
  const maxPrefix = Math.min(25, list.length - 4);
  for (let split = 1; split <= maxPrefix; split++) {
    const startNum = nums[split];
    const nextNum = nums[split + 1];
    const thirdNum = nums[split + 2];
    const bodyStartsLowAndAscends =
      startNum != null &&
      startNum >= 0 &&
      startNum <= 5 &&
      nextNum != null &&
      nextNum > startNum &&
      (thirdNum == null || thirdNum >= nextNum);
    if (!bodyStartsLowAndAscends) continue;

    const prefixNums = nums.slice(0, split).filter((n): n is number => n != null);
    if (prefixNums.length === 0) continue;

    const minHighThreshold = Math.max(10, Math.floor(list.length * 0.5));
    const allPrefixHigh = prefixNums.every((n) => n >= minHighThreshold);
    let prefixNonIncreasing = true;
    for (let i = 1; i < prefixNums.length; i++) {
      if (prefixNums[i] > prefixNums[i - 1]) {
        prefixNonIncreasing = false;
        break;
      }
    }

    if (allPrefixHigh && prefixNonIncreasing) {
      const prefix = list.slice(0, split);
      const body = list.slice(split);
      // Reverse descending prefix (`178, 177, 176` -> `176, 177, 178`) and append to body
      const restored = prefix.length > 1 ? [...prefix].reverse() : prefix;
      list = [...body, ...restored];
      break;
    }
  }

  // Step 4: Detect an entirely reversed TOC (e.g. `第187章, 第186章, ..., 第2章, 第1章`)
  const finalNums = list
    .map((c) => extractChapterOrderNumber(c.title))
    .filter((n): n is number => n != null);

  let ascPairs = 0;
  let descPairs = 0;
  for (let i = 1; i < finalNums.length; i++) {
    if (finalNums[i] > finalNums[i - 1]) ascPairs++;
    else if (finalNums[i] < finalNums[i - 1]) descPairs++;
  }

  const latestTitle = latestChapter?.replace(/^\s*最新(?:章节|更新)\s*[:：]\s*/, '') ?? '';
  const latestKey = normalizeTitleForDedup(latestTitle);
  if (
    latestKey && ascPairs === 0 &&
    normalizeTitleForDedup(list[0].title) === latestKey &&
    !list.slice(1).some(({ title }) => normalizeTitleForDedup(title) === latestKey)
  ) {
    return list.reverse();
  }

  const firstNum = finalNums[0];
  const lastNum = finalNums[finalNums.length - 1];
  const regularlyDescending = ascPairs === 0 && descPairs > 0 &&
    (finalNums.length === list.length || descPairs >= 3);
  const descendingWithExceptions = firstNum > lastNum && firstNum >= 5 && lastNum <= 5 &&
    descPairs >= 3 && descPairs >= ascPairs * 3;
  if (regularlyDescending || descendingWithExceptions) {
    // A drop across explicitly labeled volumes can be a restart of chapter numbering.
    const volumes = new Set(list.flatMap(({ title }) => {
      const volume = VOLUME_MARKER.exec(title.normalize('NFKC'));
      return volume ? [parseChineseInt(volume[1])] : [];
    }));
    if (volumes.size <= 1) return list.reverse();
  }
  return list;
}
