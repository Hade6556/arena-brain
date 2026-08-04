import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  AugmentPrior,
  ChampionStatPriors,
  Clock,
  CoreComboPrior,
  ItemPrior,
  StatsProvider,
  SynergyPrior,
} from '@arena-brain/shared';

const OPGG_ARENA_URL = 'https://lol-api-champion.op.gg/api/global/champions/arena';
const FETCH_TIMEOUT_MS = 5000;
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;

export async function fetchArenaStats(championId: number): Promise<unknown | null> {
  try {
    const res = await fetch(`${OPGG_ARENA_URL}/${championId}`, {
      headers: { 'User-Agent': 'arena-brain/0.1 (personal project)' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    return (await res.json()) as unknown;
  } catch {
    return null;
  }
}

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

function num(x: unknown): number | null {
  return typeof x === 'number' && Number.isFinite(x) ? x : null;
}

const DATA_KEYS = ['augment_group', 'core_items', 'prism_items', 'boots', 'starter_items', 'synergies'];

function resolveDataObject(raw: unknown): Record<string, unknown> | null {
  if (!isRecord(raw)) return null;
  const hasAnyKey = (obj: Record<string, unknown>): boolean =>
    DATA_KEYS.some((k) => Array.isArray(obj[k]));
  const inner = raw['data'];
  if (isRecord(inner) && hasAnyKey(inner)) return inner;
  if (hasAnyKey(raw)) return raw;
  return null;
}

function toItemPrior(row: unknown): ItemPrior | null {
  if (!isRecord(row)) return null;
  const ids = row['ids'];
  const play = num(row['play']);
  if (!Array.isArray(ids) || play === null || play <= 0) return null;
  const id = num(ids[0]);
  if (id === null) return null;
  return {
    id,
    plays: play,
    pickRate: num(row['pick_rate']) ?? 0,
    avgPlace: (num(row['total_place']) ?? 0) / play,
    top1Rate: (num(row['first_place']) ?? 0) / play,
    winInternal: (num(row['win']) ?? 0) / play,
  };
}

function simpleItemPriors(rows: unknown): ItemPrior[] {
  if (!Array.isArray(rows)) return [];
  const out: ItemPrior[] = [];
  for (const row of rows) {
    const prior = toItemPrior(row);
    if (prior !== null) out.push(prior);
  }
  return out;
}

/** core_items rows are 3-item combos: aggregate per distinct item id, plays-weighted. */
function aggregateCoreItems(rows: unknown): ItemPrior[] {
  if (!Array.isArray(rows)) return [];
  interface Acc {
    plays: number;
    placeSum: number;
    firstSum: number;
    winSum: number;
    pickSum: number;
  }
  const byId = new Map<number, Acc>();
  for (const row of rows) {
    if (!isRecord(row)) continue;
    const ids = row['ids'];
    const play = num(row['play']);
    if (!Array.isArray(ids) || play === null || play <= 0) continue;
    const distinct = new Set<number>();
    for (const id of ids) {
      const n = num(id);
      if (n !== null) distinct.add(n);
    }
    for (const id of distinct) {
      const acc = byId.get(id) ?? { plays: 0, placeSum: 0, firstSum: 0, winSum: 0, pickSum: 0 };
      acc.plays += play;
      acc.placeSum += num(row['total_place']) ?? 0;
      acc.firstSum += num(row['first_place']) ?? 0;
      acc.winSum += num(row['win']) ?? 0;
      acc.pickSum += num(row['pick_rate']) ?? 0;
      byId.set(id, acc);
    }
  }
  const out: ItemPrior[] = [];
  for (const [id, acc] of byId) {
    if (acc.plays <= 0) continue;
    out.push({
      id,
      plays: acc.plays,
      pickRate: Math.min(1, acc.pickSum),
      avgPlace: acc.placeSum / acc.plays,
      top1Rate: acc.firstSum / acc.plays,
      winInternal: acc.winSum / acc.plays,
    });
  }
  return out;
}

/** Keep the top full 3-item combos intact (plays-ranked) for build-completion scoring. */
function topCoreCombos(rows: unknown): CoreComboPrior[] {
  if (!Array.isArray(rows)) return [];
  const out: CoreComboPrior[] = [];
  for (const row of rows) {
    if (!isRecord(row)) continue;
    const idsRaw = row['ids'];
    const play = num(row['play']);
    if (!Array.isArray(idsRaw) || play === null || play <= 0) continue;
    const ids = idsRaw
      .map((id) => num(id))
      .filter((n): n is number => n !== null);
    if (ids.length < 2) continue;
    out.push({
      ids,
      plays: play,
      avgPlace: (num(row['total_place']) ?? 0) / play,
      top1Rate: (num(row['first_place']) ?? 0) / play,
    });
  }
  return out.sort((a, b) => b.plays - a.plays).slice(0, 8);
}

export function transformToPriors(
  raw: unknown,
  championId: number,
  patch: string,
  now: number,
): ChampionStatPriors | null {
  const data = resolveDataObject(raw);
  if (data === null) return null;

  const augments: AugmentPrior[] = [];
  const groups = data['augment_group'];
  if (Array.isArray(groups)) {
    for (const group of groups) {
      if (!isRecord(group)) continue;
      const rows = group['augments'];
      if (!Array.isArray(rows)) continue;
      for (const row of rows) {
        if (!isRecord(row)) continue;
        const id = num(row['id']);
        const play = num(row['play']);
        if (id === null || play === null || play <= 0) continue;
        augments.push({
          id,
          plays: play,
          pickRate: num(row['pick_rate']) ?? 0,
          avgPlace: (num(row['total_place']) ?? 0) / play,
          top1Rate: (num(row['first_place']) ?? 0) / play,
          winInternal: (num(row['win']) ?? 0) / play,
        });
      }
    }
  }

  const synergies: SynergyPrior[] = [];
  const synergyRows = data['synergies'];
  if (Array.isArray(synergyRows)) {
    for (const row of synergyRows) {
      if (!isRecord(row)) continue;
      const teammateId = num(row['champion_id']);
      const play = num(row['play']);
      if (teammateId === null || play === null || play <= 0) continue;
      synergies.push({
        championId: teammateId,
        plays: play,
        avgPlace: (num(row['total_place']) ?? 0) / play,
      });
    }
  }

  return {
    championId,
    patch,
    fetchedAt: now,
    source: 'opgg',
    augments,
    prismItems: simpleItemPriors(data['prism_items']),
    coreItems: aggregateCoreItems(data['core_items']),
    coreCombos: topCoreCombos(data['core_items']),
    boots: simpleItemPriors(data['boots']),
    starterItems: simpleItemPriors(data['starter_items']),
    synergies,
  };
}

export interface CachedStatsProviderOptions {
  cacheDir: string;
  snapshotDir?: string;
  clock: Clock;
  ttlMs?: number;
  fetchEnabled?: boolean;
  fetchImpl?: (championId: number) => Promise<unknown | null>;
}

function looksLikePriors(x: unknown): x is ChampionStatPriors {
  return (
    isRecord(x) &&
    typeof x['championId'] === 'number' &&
    typeof x['patch'] === 'string' &&
    typeof x['fetchedAt'] === 'number' &&
    Array.isArray(x['augments'])
  );
}

/**
 * memory -> fresh disk cache -> network fetch (cached atomically) -> per-champ
 * snapshot -> null. Never throws.
 */
export class CachedStatsProvider implements StatsProvider {
  private readonly cacheDir: string;
  private readonly snapshotDir: string | undefined;
  private readonly clock: Clock;
  private readonly ttlMs: number;
  private readonly fetchEnabled: boolean;
  private readonly fetchImpl: (championId: number) => Promise<unknown | null>;
  private readonly memory = new Map<string, { storedAt: number; priors: ChampionStatPriors }>();

  constructor(opts: CachedStatsProviderOptions) {
    this.cacheDir = opts.cacheDir;
    this.snapshotDir = opts.snapshotDir;
    this.clock = opts.clock;
    this.ttlMs = opts.ttlMs ?? DEFAULT_TTL_MS;
    this.fetchEnabled = opts.fetchEnabled ?? true;
    this.fetchImpl = opts.fetchImpl ?? fetchArenaStats;
  }

  async getPriors(championId: number, patch: string): Promise<ChampionStatPriors | null> {
    try {
      return await this.resolve(championId, patch);
    } catch {
      return null;
    }
  }

  private async resolve(championId: number, patch: string): Promise<ChampionStatPriors | null> {
    const key = `${patch}-${championId}`;
    const now = this.clock.now();

    const mem = this.memory.get(key);
    if (mem !== undefined && now - mem.storedAt < this.ttlMs) return mem.priors;

    const cached = this.readDiskCache(championId, patch, now);
    if (cached !== null) {
      this.memory.set(key, { storedAt: now, priors: cached });
      return cached;
    }

    if (this.fetchEnabled) {
      let raw: unknown | null = null;
      try {
        raw = await this.fetchImpl(championId);
      } catch {
        raw = null;
      }
      const priors = raw === null ? null : transformToPriors(raw, championId, patch, now);
      if (priors !== null) {
        this.writeDiskCache(championId, patch, priors);
        this.memory.set(key, { storedAt: now, priors });
        return priors;
      }
    }

    const snapshot = this.readSnapshot(championId, patch, now);
    if (snapshot !== null) {
      this.memory.set(key, { storedAt: now, priors: snapshot });
      return snapshot;
    }
    return null;
  }

  private cacheFile(championId: number, patch: string): string {
    return join(this.cacheDir, `${patch}-${championId}.json`);
  }

  private readDiskCache(championId: number, patch: string, now: number): ChampionStatPriors | null {
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.cacheFile(championId, patch), 'utf8'));
      if (!looksLikePriors(parsed)) return null;
      if (parsed.championId !== championId) return null;
      if (now - parsed.fetchedAt >= this.ttlMs) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  private writeDiskCache(championId: number, patch: string, priors: ChampionStatPriors): void {
    const file = this.cacheFile(championId, patch);
    const tmp = `${file}.${process.pid}.${Math.floor(Math.random() * 1e9)}.tmp`;
    try {
      mkdirSync(this.cacheDir, { recursive: true });
      writeFileSync(tmp, JSON.stringify(priors));
      renameSync(tmp, file);
    } catch {
      try {
        unlinkSync(tmp);
      } catch {
        /* best effort */
      }
    }
  }

  /** Lazily-parsed all-champion priors bundle (data/snapshots/priors.json). */
  private priorsBundle: Map<number, ChampionStatPriors> | null | undefined;

  private readSnapshot(championId: number, patch: string, now: number): ChampionStatPriors | null {
    if (this.snapshotDir === undefined) return null;

    // Preferred: the single all-champion priors.json written by fetch-static
    // --champs all. Parsed once, indexed thereafter — and present for a fresh
    // clone, unlike the gitignored per-champion opgg/<id>.json files that left
    // ~230 champions with source:'none' offline.
    if (this.priorsBundle === undefined) {
      this.priorsBundle = loadPriorsSnapshot(this.snapshotDir);
    }
    const bundled = this.priorsBundle?.get(championId);
    if (bundled !== undefined) return { ...bundled, source: 'snapshot' };

    // Legacy fallback: per-champion raw OP.GG payloads (kept for existing
    // tests and old snapshot dirs).
    try {
      const file = join(this.snapshotDir, 'opgg', `${championId}.json`);
      const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
      const transformed = transformToPriors(parsed, championId, patch, now);
      if (transformed !== null) return { ...transformed, source: 'snapshot' };
      if (looksLikePriors(parsed)) return { ...parsed, source: 'snapshot' };
      return null;
    } catch {
      return null;
    }
  }
}

/**
 * Load the all-champion priors bundle written by `fetch-static --champs all`.
 * Malformed entries are dropped individually rather than nulling the file.
 * Returns null when the file is absent/unreadable.
 */
export function loadPriorsSnapshot(dir: string): Map<number, ChampionStatPriors> | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(dir, 'priors.json'), 'utf8'));
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
    const out = new Map<number, ChampionStatPriors>();
    for (const [key, value] of Object.entries(parsed)) {
      const championId = Number(key);
      if (!Number.isFinite(championId)) continue;
      if (!looksLikePriors(value)) continue;
      if (value.championId !== championId) continue;
      out.set(championId, value);
    }
    return out.size > 0 ? out : null;
  } catch {
    return null;
  }
}
