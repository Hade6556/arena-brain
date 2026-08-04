import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { normalizeSearchName } from '@arena-brain/shared';
import type { Clock } from '@arena-brain/shared';
import type { AugmentTier } from './augmentTierProvider.js';

/*
 * PER-CHAMPION tier letters from Blitz's champion arena pages —
 * https://blitz.gg/lol/champions/{ddragonId}/arena (the slug is the DDragon
 * champion id: MonkeyKing works, Wukong 404s; verified 2026-08-04).
 *
 * Unlike the global arena-augments page these are champion-specific and cover
 * ITEMS as well as augments. Card structure (verified on Jinx/Garen/Ahri/
 * MonkeyKing, 100% capture): the name sits in the card image's alt attribute,
 * class distinguishes augment-img vs item-img, and the tier-<letter>.svg icon
 * follows within ~255 chars. Item cards additionally carry the numeric item id
 * in the img src (/lol/item/<id>.webp) — exact snapshot ids, so items resolve
 * by id and never depend on name matching.
 *
 * The champion's own tier badge appears twice per page as tier-<x>.svg but
 * always BEFORE the first card and never inside a name→tier window — the
 * name-anchored regex cannot mis-attribute it.
 *
 * Same contract as AugmentTierProvider: letters only (never win rates —
 * pickrate spans sit outside the regex window by construction), degrade to
 * null on any surprise, memory → TTL'd disk → network, never throws.
 */

export interface ChampTiers {
  /** augment id -> tier letter */
  augments: Record<number, AugmentTier>;
  /** item id -> tier letter */
  items: Record<number, AugmentTier>;
}

interface ChampTiersCacheEntry {
  fetchedAt: number;
  championId: number;
  tiers: ChampTiers;
}

const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
const USER_AGENT = 'arena-brain/0.1 (personal project)';
/** Real pages carry 33-54 augments and 29-43 items; below this = broken scrape. */
const MIN_AUGMENTS = 20;
const MIN_ITEMS = 10;

/** Blitz uses S/A/B/C/D; our scale is 4 letters, so D folds into C. */
const LETTER_MAP: Record<string, AugmentTier> = {
  s: 'S',
  a: 'A',
  b: 'B',
  c: 'C',
  d: 'C',
};

const AUGMENT_CARD =
  /alt="([^"]+)" class="augment-img[^"]*"[\s\S]{0,400}?tier-([sabcd])\.svg/g;
const ITEM_CARD =
  /\/lol\/item\/(\d+)\.webp"[^>]*alt="[^"]*" class="item-img[^"]*"[\s\S]{0,400}?tier-([sabcd])\.svg/g;

export function parseBlitzChampTiers(
  html: string,
  augmentsBySearchName: ReadonlyMap<string, number>,
): ChampTiers | null {
  const augments: Record<number, AugmentTier> = {};
  const items: Record<number, AugmentTier> = {};

  let match: RegExpExecArray | null;
  let augmentCards = 0;
  const augmentPattern = new RegExp(AUGMENT_CARD.source, 'g');
  while ((match = augmentPattern.exec(html)) !== null) {
    augmentCards += 1;
    const letter = LETTER_MAP[match[2] ?? ''];
    const name = match[1]?.trim();
    if (letter === undefined || name === undefined || name === '') continue;
    // continue-on-miss: Blitz tracks the live patch and may list augments the
    // CDragon-built snapshot does not carry yet
    const id = augmentsBySearchName.get(normalizeSearchName(name));
    if (id === undefined) continue;
    augments[id] = letter;
  }

  let itemCards = 0;
  const itemPattern = new RegExp(ITEM_CARD.source, 'g');
  while ((match = itemPattern.exec(html)) !== null) {
    itemCards += 1;
    const letter = LETTER_MAP[match[2] ?? ''];
    const id = Number(match[1]);
    if (letter === undefined || !Number.isFinite(id)) continue;
    items[id] = letter;
  }

  return augmentCards >= MIN_AUGMENTS && itemCards >= MIN_ITEMS ? { augments, items } : null;
}

export async function fetchBlitzChampPage(ddragonId: string): Promise<string | null> {
  try {
    const res = await fetch(`https://blitz.gg/lol/champions/${encodeURIComponent(ddragonId)}/arena`, {
      headers: { 'user-agent': USER_AGENT },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  }
}

export interface ChampTierProviderOptions {
  cacheDir: string;
  clock: Clock;
  ttlMs?: number;
  fetchEnabled?: boolean;
  fetchImpl?: (ddragonId: string) => Promise<string | null>;
}

export class ChampTierProvider {
  private readonly cacheDir: string;
  private readonly clock: Clock;
  private readonly ttlMs: number;
  private readonly fetchEnabled: boolean;
  private readonly fetchImpl: (ddragonId: string) => Promise<string | null>;
  private memory: ChampTiersCacheEntry | null = null;

  constructor(opts: ChampTierProviderOptions) {
    this.cacheDir = opts.cacheDir;
    this.clock = opts.clock;
    this.ttlMs = opts.ttlMs ?? DEFAULT_TTL_MS;
    this.fetchEnabled = opts.fetchEnabled ?? true;
    this.fetchImpl = opts.fetchImpl ?? fetchBlitzChampPage;
  }

  async getTiers(
    championId: number,
    ddragonId: string,
    augmentsBySearchName: ReadonlyMap<string, number>,
  ): Promise<ChampTiers | null> {
    try {
      return await this.resolve(championId, ddragonId, augmentsBySearchName);
    } catch {
      return null;
    }
  }

  private async resolve(
    championId: number,
    ddragonId: string,
    augmentsBySearchName: ReadonlyMap<string, number>,
  ): Promise<ChampTiers | null> {
    const now = this.clock.now();
    if (
      this.memory !== null &&
      this.memory.championId === championId &&
      now - this.memory.fetchedAt < this.ttlMs
    ) {
      return this.memory.tiers;
    }

    const cached = this.readDiskCache(championId, now);
    if (cached !== null) {
      this.memory = cached;
      return cached.tiers;
    }

    if (this.fetchEnabled) {
      const html = await this.fetchImpl(ddragonId);
      const tiers = html !== null ? parseBlitzChampTiers(html, augmentsBySearchName) : null;
      if (tiers !== null) {
        const entry: ChampTiersCacheEntry = { fetchedAt: now, championId, tiers };
        this.writeDiskCache(entry);
        this.memory = entry;
        return tiers;
      }
    }
    return null;
  }

  private cacheFile(championId: number): string {
    return join(this.cacheDir, `champ-tiers-${championId}.json`);
  }

  private readDiskCache(championId: number, now: number): ChampTiersCacheEntry | null {
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.cacheFile(championId), 'utf8'));
      if (!looksLikeEntry(parsed)) return null;
      if (parsed.championId !== championId) return null;
      if (now - parsed.fetchedAt >= this.ttlMs) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  private writeDiskCache(entry: ChampTiersCacheEntry): void {
    const file = this.cacheFile(entry.championId);
    const tmp = `${file}.${process.pid}.${Math.floor(Math.random() * 1e9)}.tmp`;
    try {
      mkdirSync(this.cacheDir, { recursive: true });
      writeFileSync(tmp, JSON.stringify(entry));
      renameSync(tmp, file);
    } catch {
      try {
        unlinkSync(tmp);
      } catch {
        /* best effort */
      }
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

function looksLikeEntry(x: unknown): x is ChampTiersCacheEntry {
  if (typeof x !== 'object' || x === null) return false;
  const e = x as ChampTiersCacheEntry;
  return (
    typeof e.fetchedAt === 'number' &&
    typeof e.championId === 'number' &&
    typeof e.tiers === 'object' &&
    e.tiers !== null &&
    looksLikeTierRecord(e.tiers.augments) &&
    looksLikeTierRecord(e.tiers.items)
  );
}
