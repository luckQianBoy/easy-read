import { buildLegadoRequest, executeLegadoRequest } from '@/engine/httpClient';
import { parseRawLegadoSource, type RequestFetcher } from '@/engine/sourceRunner';
import { checkVeneraSourceConnectivity, isVeneraSourceRecord } from '@/engine/veneraRuntime';
import type { BookSourceRecord } from '@/types/models';

export interface SourceCheckResult {
  sourceId: string;
  reachable: boolean;
  latencyMs: number; // -1 when unreachable
  status: number;
}

export interface CheckSourcesProgress {
  done: number;
  total: number;
  okCount: number;
  failCount: number;
  latest?: SourceCheckResult;
}

/**
 * Checks whether a single book source's search endpoint (or base URL fallback)
 * is network-reachable (HTTP 2xx/3xx within timeout).
 */
export async function checkSingleSourceConnectivity(
  record: BookSourceRecord,
  timeoutMs = 7000,
  fetcher: RequestFetcher = executeLegadoRequest
): Promise<SourceCheckResult> {
  if (isVeneraSourceRecord(record)) {
    return checkVeneraSourceConnectivity(record, Math.max(timeoutMs, 8000));
  }

  const raw = parseRawLegadoSource(record);
  const baseUrl = raw?.bookSourceUrl || record.url;
  const keyword = raw?.ruleSearch?.checkKeyWord || '诡秘';
  const targetSpec = raw?.searchUrl || baseUrl;

  if (!baseUrl || !/^https?:\/\//i.test(baseUrl)) {
    return { sourceId: record.id, reachable: false, latencyMs: -1, status: 0 };
  }

  try {
    const req = buildLegadoRequest(baseUrl, targetSpec, raw?.header, { key: keyword, page: 1 });
    const res = await fetcher(req, timeoutMs);
    const reachable = res.status >= 200 && res.status < 400;
    return {
      sourceId: record.id,
      reachable,
      latencyMs: reachable ? Math.max(1, res.latencyMs) : -1,
      status: res.status,
    };
  } catch {
    return { sourceId: record.id, reachable: false, latencyMs: -1, status: 0 };
  }
}

/**
 * Concurrently probes a list of book sources and reports real-time reachability progress.
 * Supports AbortSignal so the user can cancel mid-check cleanly.
 */
export async function checkBookSources(
  sources: BookSourceRecord[],
  options: {
    concurrency?: number;
    timeoutMs?: number;
    signal?: AbortSignal;
    onProgress?: (progress: CheckSourcesProgress) => void;
    fetcher?: RequestFetcher;
  } = {}
): Promise<SourceCheckResult[]> {
  const total = sources.length;
  if (total === 0) return [];

  const concurrency = Math.max(1, Math.min(10, options.concurrency ?? 8));
  const timeoutMs = options.timeoutMs ?? 7000;
  const fetcher = options.fetcher ?? executeLegadoRequest;

  const results: SourceCheckResult[] = [];
  let cursor = 0;
  let done = 0;
  let okCount = 0;
  let failCount = 0;

  async function worker() {
    while (cursor < total) {
      if (options.signal?.aborted) break;
      const idx = cursor++;
      const src = sources[idx];
      const result = await checkSingleSourceConnectivity(src, timeoutMs, fetcher);
      if (options.signal?.aborted) break;

      results.push(result);
      done++;
      if (result.reachable) okCount++;
      else failCount++;

      options.onProgress?.({
        done,
        total,
        okCount,
        failCount,
        latest: result,
      });
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, total) }, () => worker());
  await Promise.all(workers);

  return results;
}
