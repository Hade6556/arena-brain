import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { normalizeSearchName } from '@arena-brain/shared';
import {
  ChampTierProvider,
  parseBlitzChampTiers,
} from '../../src/clients/champTierProvider.js';

const fixtureHtml = readFileSync(
  fileURLToPath(new URL('./fixtures/blitz-champ-sample.html', import.meta.url)),
  'utf8',
);

/*
 * The fixture carries 9 augment + 7 item REAL card fragments — deliberately
 * under the 20/10 sanity floors so the floor itself is testable. Repeating the
 * page clears the floors without inventing synthetic markup.
 */
const page = fixtureHtml.repeat(3);

function augmentDict(): Map<string, number> {
  const names = [...fixtureHtml.matchAll(/alt="([^"]+)" class="augment-img/g)]
    .map((m) => m[1]!.trim())
    .filter((n) => n !== 'NAME');
  const map = new Map<string, number>();
  names.forEach((n, i) => map.set(normalizeSearchName(n), 2000 + i));
  return map;
}

describe('parseBlitzChampTiers', () => {
  it('parses augment names and numeric item ids with tier letters', () => {
    const tiers = parseBlitzChampTiers(page, augmentDict());
    expect(tiers).not.toBeNull();
    // 8 resolvable augment names (apostrophes, colons, escAPADe casing) + 7 item ids
    expect(Object.keys(tiers!.augments).length).toBeGreaterThanOrEqual(8);
    expect(Object.keys(tiers!.items).length).toBeGreaterThanOrEqual(7);
    for (const t of [...Object.values(tiers!.augments), ...Object.values(tiers!.items)]) {
      expect(['S', 'A', 'B', 'C']).toContain(t);
    }
  });

  it('item ids come from the img src, not name matching', () => {
    const tiers = parseBlitzChampTiers(page, new Map());
    // empty augment dict resolves no augment NAMES, but item ids still resolve...
    expect(tiers).not.toBeNull();
    expect(Object.keys(tiers!.items).length).toBeGreaterThanOrEqual(7);
    for (const id of Object.keys(tiers!.items)) {
      expect(Number(id)).toBeGreaterThan(0);
    }
  });

  it('a page under the sanity floors yields null (broken scrape)', () => {
    expect(parseBlitzChampTiers(fixtureHtml, augmentDict())).toBeNull();
  });

  it('a 404/interstitial page yields null, never garbage', () => {
    expect(parseBlitzChampTiers('<html><title>Not found</title></html>', new Map())).toBeNull();
  });
});

describe('ChampTierProvider', () => {
  let dir: string;
  const clock = {
    t: 1_000_000,
    now(): number {
      return this.t;
    },
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'champ-tiers-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('fetches per champion, caches to disk, serves from memory within TTL', async () => {
    let fetches = 0;
    const make = () =>
      new ChampTierProvider({
        cacheDir: dir,
        clock,
        fetchImpl: async () => {
          fetches += 1;
          return page;
        },
      });
    const provider = make();
    const dict = augmentDict();
    const first = await provider.getTiers(86, 'Garen', dict);
    expect(first).not.toBeNull();
    expect(fetches).toBe(1);
    expect(await provider.getTiers(86, 'Garen', dict)).toEqual(first);
    expect(fetches).toBe(1);
    // A fresh provider hits the DISK cache, not the network.
    expect(await make().getTiers(86, 'Garen', dict)).toEqual(first);
    expect(fetches).toBe(1);
    // A different champion is a different page — new fetch, separate cache.
    expect(await provider.getTiers(103, 'Ahri', dict)).not.toBeNull();
    expect(fetches).toBe(2);
  });

  it('returns null when the fetch throws — and never throws itself', async () => {
    const provider = new ChampTierProvider({
      cacheDir: join(dir, 'cache'),
      clock,
      fetchImpl: async () => {
        throw new Error('network exploded');
      },
    });
    expect(await provider.getTiers(86, 'Garen', new Map())).toBeNull();
  });
});
