import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { normalizeSearchName } from '@arena-brain/shared';
import type { Clock } from '@arena-brain/shared';

/**
 * Live augment tier letters — the champ-select "top-up" the user opted into.
 *
 * Source: Blitz's arena augments page, which is genuinely server-rendered
 * (verified: 2.1MB of SSR HTML with `tier-<letter>.svg` icons adjacent to
 * augment names). METAsrc was the planned primary but sits behind Cloudflare
 * bot protection ("Just a moment..." challenge) — unusable without a browser.
 *
 * Scraping WILL break eventually. Everything degrades to null and callers must
 * not care: the engine treats missing tiers as "no nudge". Policy note: only
 * tier LETTERS are extracted; no win-rate-shaped number ever leaves the parser.
 *
 * Cache layout mirrors CachedStatsProvider: memory -> TTL'd disk (atomic
 * temp+rename) -> network -> bundled snapshot -> null. Never throws.
 */

export type AugmentTier = 'S' | 'A' | 'B' | 'C';

export interface AugmentTierMap {
  fetchedAt: number;
  /** augment id -> tier letter */
  tiers: Record<number, AugmentTier>;
}

const BLITZ_URL = 'https://blitz.gg/lol/arena-augments';
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
const USER_AGENT = 'arena-brain/0.1 (personal project)';

/** Blitz uses S/A/B/C/D; our scale is 4 letters, so D folds into C. */
const LETTER_MAP: Record<string, AugmentTier> = {
  s: 'S',
  a: 'A',
  b: 'B',
  c: 'C',
  d: 'C',
};

/**
 * Parse tier-icon/name pairs out of the SSR HTML. Deliberately tolerant: any
 * shape surprise yields fewer entries, never a throw. A result with under 20
 * matched augments is treated as a broken scrape (null) — the real page
 * carries ~230.
 */
export function parseBlitzTiers(
  html: string,
  augmentsBySearchName: ReadonlyMap<string, number>,
): Record<number, AugmentTier> | null {
  const out: Record<number, AugmentTier> = {};
  const pattern = /tier-([sabcd])\.svg[\s\S]{0,400}?<h4[^>]*class="name[^"]*"[^>]*>([^<]+)<\/h4>/g;
  let match: RegExpExecArray | null;
  let matched = 0;
  while ((match = pattern.exec(html)) !== null) {
    const letter = LETTER_MAP[match[1] ?? ''];
    const name = match[2]?.trim();
    if (letter === undefined || name === undefined || name === '') continue;
    const id = augmentsBySearchName.get(normalizeSearchName(name));
    if (id === undefined) continue;
    out[id] = letter;
    matched += 1;
  }
  return matched >= 20 ? out : null;
}

export async function fetchBlitzTierPage(): Promise<string | null> {
  try {
    const res = await fetch(BLITZ_URL, {
      headers: { 'user-agent': USER_AGENT },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  }
}

export interface AugmentTierProviderOptions {
  cacheDir: string;
  /** data/snapshots dir holding the bundled augment-tiers.json fallback. */
  snapshotDir?: string;
  clock: Clock;
  ttlMs?: number;
  fetchEnabled?: boolean;
  fetchImpl?: () => Promise<string | null>;
}

export class AugmentTierProvider {
  private readonly cacheDir: string;
  private readonly snapshotDir: string | undefined;
  private readonly clock: Clock;
  private readonly ttlMs: number;
  private readonly fetchEnabled: boolean;
  private readonly fetchImpl: () => Promise<string | null>;
  private memory: AugmentTierMap | null = null;

  constructor(opts: AugmentTierProviderOptions) {
    this.cacheDir = opts.cacheDir;
    this.snapshotDir = opts.snapshotDir;
    this.clock = opts.clock;
    this.ttlMs = opts.ttlMs ?? DEFAULT_TTL_MS;
    this.fetchEnabled = opts.fetchEnabled ?? true;
    this.fetchImpl = opts.fetchImpl ?? fetchBlitzTierPage;
  }

  async getTiers(
    augmentsBySearchName: ReadonlyMap<string, number>,
  ): Promise<Record<number, AugmentTier> | null> {
    try {
      return await this.resolve(augmentsBySearchName);
    } catch {
      return null;
    }
  }

  private async resolve(
    augmentsBySearchName: ReadonlyMap<string, number>,
  ): Promise<Record<number, AugmentTier> | null> {
    const now = this.clock.now();
    if (this.memory !== null && now - this.memory.fetchedAt < this.ttlMs) {
      return this.memory.tiers;
    }

    const cached = this.readDiskCache(now);
    if (cached !== null) {
      this.memory = cached;
      return cached.tiers;
    }

    if (this.fetchEnabled) {
      const html = await this.fetchImpl();
      const tiers = html !== null ? parseBlitzTiers(html, augmentsBySearchName) : null;
      if (tiers !== null) {
        const map: AugmentTierMap = { fetchedAt: now, tiers };
        this.writeDiskCache(map);
        this.memory = map;
        return tiers;
      }
    }

    const bundled = this.readBundled();
    if (bundled !== null) {
      this.memory = { fetchedAt: now, tiers: bundled };
      return bundled;
    }
    return null;
  }

  private cacheFile(): string {
    return join(this.cacheDir, 'augment-tiers.json');
  }

  private readDiskCache(now: number): AugmentTierMap | null {
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.cacheFile(), 'utf8'));
      if (!looksLikeTierMap(parsed)) return null;
      if (now - parsed.fetchedAt >= this.ttlMs) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  private writeDiskCache(map: AugmentTierMap): void {
    const file = this.cacheFile();
    const tmp = `${file}.${process.pid}.${Math.floor(Math.random() * 1e9)}.tmp`;
    try {
      mkdirSync(this.cacheDir, { recursive: true });
      writeFileSync(tmp, JSON.stringify(map));
      renameSync(tmp, file);
    } catch {
      try {
        unlinkSync(tmp);
      } catch {
        /* best effort */
      }
    }
  }

  /** Bundled fallback computed by fetch-static from OP.GG placement quantiles. */
  private readBundled(): Record<number, AugmentTier> | null {
    if (this.snapshotDir === undefined) return null;
    try {
      const parsed: unknown = JSON.parse(
        readFileSync(join(this.snapshotDir, 'augment-tiers.json'), 'utf8'),
      );
      if (!looksLikeTierRecord(parsed)) return null;
      return parsed;
    } catch {
      return null;
    }
  }
}

function looksLikeTierRecord(x: unknown): x is Record<number, AugmentTier> {
  if (typeof x !== 'object' || x === null || Array.isArray(x)) return false;
  for (const value of Object.values(x)) {
    if (value !== 'S' && value !== 'A' && value !== 'B' && value !== 'C') return false;
  }
  return true;
}

function looksLikeTierMap(x: unknown): x is AugmentTierMap {
  return (
    typeof x === 'object' &&
    x !== null &&
    typeof (x as AugmentTierMap).fetchedAt === 'number' &&
    looksLikeTierRecord((x as AugmentTierMap).tiers)
  );
}
