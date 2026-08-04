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

/**
 * Champion ids for per-champion snapshots: top-n by play count, or every
 * champion for 'all' (still play-sorted, for deterministic output ordering —
 * a release build MUST use 'all' or ~230 champions ship without priors).
 */
export function pickTopChampionIds(all: OpggAllResponse, n: number | 'all'): number[] {
  if (n !== 'all' && n <= 0) return [];
  const sorted = [...all.data]
    .sort((a, b) => (b.average_stats?.play ?? 0) - (a.average_stats?.play ?? 0))
    .map((c) => c.id);
  return n === 'all' ? sorted : sorted.slice(0, n);
}
