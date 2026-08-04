import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { ChampionStatPriors, ItemPrior } from '@arena-brain/shared';
import { CachedStatsProvider, transformToPriors } from '../../src/clients/opggClient.js';

const rawDir = fileURLToPath(new URL('../../../../data/raw/', import.meta.url));

function readFixture(name: string): unknown {
  return JSON.parse(readFileSync(join(rawDir, name), 'utf8'));
}

const PATCH = '16.15';
const NOW = 1_750_000_000_000;

function allPriorRows(p: ChampionStatPriors): Array<{ avgPlace: number; winInternal?: number }> {
  return [...p.augments, ...p.prismItems, ...p.coreItems, ...p.boots, ...p.starterItems];
}

describe('transformToPriors', () => {
  it('transforms the real opgg-arena-86 fixture', () => {
    const raw = readFixture('opgg-arena-86.json');
    const priors = transformToPriors(raw, 86, PATCH, NOW);
    expect(priors).not.toBeNull();
    const p = priors as ChampionStatPriors;

    expect(p.championId).toBe(86);
    expect(p.patch).toBe(PATCH);
    expect(p.fetchedAt).toBe(NOW);
    expect(p.source).toBe('opgg');
    expect(p.augments.length).toBeGreaterThan(20);
    expect(p.prismItems.length).toBeGreaterThan(0);
    expect(p.coreItems.length).toBeGreaterThan(0);
    expect(p.boots.length).toBeGreaterThan(0);
    expect(p.synergies.length).toBeGreaterThan(0);

    for (const row of allPriorRows(p)) {
      expect(Number.isFinite(row.avgPlace)).toBe(true);
      expect(row.avgPlace).toBeGreaterThan(1);
      expect(row.avgPlace).toBeLessThan(8);
      expect(row.winInternal).toBeGreaterThan(0);
      expect(row.winInternal).toBeLessThan(1);
    }
    for (const s of p.synergies) {
      expect(s.avgPlace).toBeGreaterThan(1);
      expect(s.avgPlace).toBeLessThan(8);
      expect(s.plays).toBeGreaterThan(0);
    }
  });

  it('accepts the bare data object without the {data,meta} wrapper', () => {
    const raw = readFixture('opgg-arena-86.json') as { data: unknown };
    const wrapped = transformToPriors(raw, 86, PATCH, NOW);
    const bare = transformToPriors(raw.data, 86, PATCH, NOW);
    expect(bare).toEqual(wrapped);
  });

  it('aggregates core item combos per distinct item id', () => {
    const raw = {
      data: {
        core_items: [
          { ids: [10, 20, 30], win: 50, play: 100, total_place: 300, first_place: 20, pick_rate: 0.4 },
          { ids: [10, 40, 10], win: 30, play: 100, total_place: 500, first_place: 10, pick_rate: 0.8 },
        ],
      },
    };
    const priors = transformToPriors(raw, 1, PATCH, NOW);
    expect(priors).not.toBeNull();
    const byId = new Map<number, ItemPrior>((priors as ChampionStatPriors).coreItems.map((i) => [i.id, i]));
    expect([...byId.keys()].sort((a, b) => a - b)).toEqual([10, 20, 30, 40]);

    const item10 = byId.get(10) as ItemPrior;
    expect(item10.plays).toBe(200);
    expect(item10.avgPlace).toBeCloseTo(800 / 200, 10);
    expect(item10.top1Rate).toBeCloseTo(30 / 200, 10);
    expect(item10.winInternal).toBeCloseTo(80 / 200, 10);
    expect(item10.pickRate).toBe(1); // 0.4 + 0.8 capped at 1

    const item20 = byId.get(20) as ItemPrior;
    expect(item20.plays).toBe(100);
    expect(item20.avgPlace).toBeCloseTo(3, 10);
    expect(item20.pickRate).toBeCloseTo(0.4, 10);
  });

  it('skips zero-play rows instead of dividing by zero', () => {
    const raw = {
      data: {
        augment_group: [{ rarity: 0, augments: [{ id: 7, win: 0, play: 0, total_place: 0, first_place: 0, pick_rate: 0 }] }],
        prism_items: [{ ids: [443069], win: 0, play: 0, total_place: 0, first_place: 0, pick_rate: 0 }],
      },
    };
    const priors = transformToPriors(raw, 1, PATCH, NOW) as ChampionStatPriors;
    expect(priors.augments).toHaveLength(0);
    expect(priors.prismItems).toHaveLength(0);
  });

  it('returns null on unrecognized shapes', () => {
    expect(transformToPriors(null, 86, PATCH, NOW)).toBeNull();
    expect(transformToPriors(undefined, 86, PATCH, NOW)).toBeNull();
    expect(transformToPriors('nope', 86, PATCH, NOW)).toBeNull();
    expect(transformToPriors({}, 86, PATCH, NOW)).toBeNull();
    expect(transformToPriors({ data: { unrelated: true } }, 86, PATCH, NOW)).toBeNull();
  });
});

describe('CachedStatsProvider', () => {
  const dirs: string[] = [];

  function tmpDir(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    dirs.push(dir);
    return dir;
  }

  afterEach(() => {
    while (dirs.length > 0) rmSync(dirs.pop() as string, { recursive: true, force: true });
  });

  it('fetches, transforms, and writes the disk cache', async () => {
    const cacheDir = join(tmpDir('arena-cache-'), 'nested');
    const raw = readFixture('opgg-arena-86.json');
    let fetches = 0;
    const provider = new CachedStatsProvider({
      cacheDir,
      clock: { now: () => NOW },
      fetchImpl: async () => {
        fetches += 1;
        return raw;
      },
    });

    const priors = await provider.getPriors(86, PATCH);
    expect(priors).not.toBeNull();
    expect(priors?.source).toBe('opgg');
    expect(fetches).toBe(1);
    expect(existsSync(join(cacheDir, `${PATCH}-86.json`))).toBe(true);

    // memory hit: no second fetch
    await provider.getPriors(86, PATCH);
    expect(fetches).toBe(1);
  });

  it('serves a fresh disk cache without fetching', async () => {
    const cacheDir = tmpDir('arena-cache-');
    const raw = readFixture('opgg-arena-86.json');
    const writer = new CachedStatsProvider({
      cacheDir,
      clock: { now: () => NOW },
      fetchImpl: async () => raw,
    });
    await writer.getPriors(86, PATCH);

    const reader = new CachedStatsProvider({
      cacheDir,
      clock: { now: () => NOW + 60_000 },
      fetchImpl: async () => {
        throw new Error('must not fetch');
      },
    });
    const priors = await reader.getPriors(86, PATCH);
    expect(priors).not.toBeNull();
    expect(priors?.source).toBe('opgg');
  });

  it('ignores an expired disk cache', async () => {
    const cacheDir = tmpDir('arena-cache-');
    const raw = readFixture('opgg-arena-86.json');
    const writer = new CachedStatsProvider({
      cacheDir,
      clock: { now: () => NOW },
      fetchImpl: async () => raw,
    });
    await writer.getPriors(86, PATCH);

    const later = new CachedStatsProvider({
      cacheDir,
      clock: { now: () => NOW + 25 * 60 * 60 * 1000 },
      fetchEnabled: false,
    });
    expect(await later.getPriors(86, PATCH)).toBeNull();
  });

  it('falls back to the per-champion snapshot with source=snapshot', async () => {
    const cacheDir = tmpDir('arena-cache-');
    const snapshotDir = tmpDir('arena-snap-');
    mkdirSync(join(snapshotDir, 'opgg'), { recursive: true });
    writeFileSync(join(snapshotDir, 'opgg', '86.json'), readFileSync(join(rawDir, 'opgg-arena-86.json')));

    const provider = new CachedStatsProvider({
      cacheDir,
      snapshotDir,
      clock: { now: () => NOW },
      fetchEnabled: false,
    });
    const priors = await provider.getPriors(86, PATCH);
    expect(priors).not.toBeNull();
    expect(priors?.source).toBe('snapshot');
    expect(priors?.augments.length).toBeGreaterThan(20);
  });

  it('never throws: rejecting fetch with no cache or snapshot yields null', async () => {
    const provider = new CachedStatsProvider({
      cacheDir: tmpDir('arena-cache-'),
      clock: { now: () => NOW },
      fetchImpl: async () => {
        throw new Error('network down');
      },
    });
    expect(await provider.getPriors(86, PATCH)).toBeNull();
  });
});
