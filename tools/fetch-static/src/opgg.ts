/** Pure shaping of OP.GG arena responses (no I/O). */

export interface OpggAverageStats {
  play?: number;
  pick_rate?: number;
  [key: string]: unknown;
}

export interface OpggChampionSummary {
  id: number;
  average_stats?: OpggAverageStats | null;
  [key: string]: unknown;
}

export interface OpggAllResponse {
  data: OpggChampionSummary[];
  meta?: { version?: string; cached_at?: string; [key: string]: unknown };
  [key: string]: unknown;
}

/**
 * Validates the minimal shape we rely on and passes the payload through
 * untouched — the raw response is what gets snapshotted to disk.
 */
export function shapeOpggAll(raw: unknown): OpggAllResponse {
  if (typeof raw !== 'object' || raw === null || !('data' in raw)) {
    throw new Error('opgg all-champions: expected an object with a data array');
  }
  const data = (raw as { data: unknown }).data;
  if (!Array.isArray(data)) {
    throw new Error('opgg all-champions: data is not an array');
  }
  for (const entry of data) {
    if (typeof entry !== 'object' || entry === null || typeof (entry as { id?: unknown }).id !== 'number') {
      throw new Error('opgg all-champions: entry without numeric id');
    }
  }
  return raw as OpggAllResponse;
}

/** Top-n champion ids by play count (descending), for per-champion snapshots. */
export function pickTopChampionIds(all: OpggAllResponse, n: number): number[] {
  if (n <= 0) return [];
  return [...all.data]
    .sort((a, b) => (b.average_stats?.play ?? 0) - (a.average_stats?.play ?? 0))
    .slice(0, n)
    .map((c) => c.id);
}
