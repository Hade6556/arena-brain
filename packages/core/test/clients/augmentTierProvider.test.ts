import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { normalizeSearchName } from '@arena-brain/shared';
import {
  AugmentTierProvider,
  parseBlitzTiers,
} from '../../src/clients/augmentTierProvider.js';

const fixtureHtml = readFileSync(
  fileURLToPath(new URL('./fixtures/blitz-tiers-sample.html', import.meta.url)),
  'utf8',
);

/** Map the names present in the fixture to synthetic ids. */
function dictFromFixture(): Map<string, number> {
  const names = [...fixtureHtml.matchAll(/<h4[^>]*>([^<]+)<\/h4>/g)].map((m) => m[1]!.trim());
  const map = new Map<string, number>();
  names.forEach((n, i) => map.set(normalizeSearchName(n), 1000 + i));
  return map;
}

describe('parseBlitzTiers', () => {
  it('parses tier letters from the real SSR sample (40 cards)', () => {
    const tiers = parseBlitzTiers(fixtureHtml, dictFromFixture());
    expect(tiers).not.toBeNull();
    expect(Object.keys(tiers!).length).toBeGreaterThanOrEqual(30);
    for (const t of Object.values(tiers!)) {
      expect(['S', 'A', 'B', 'C']).toContain(t);
    }
  });

  it('folds Blitz D-tier into C', () => {
    const dict = new Map([[normalizeSearchName('Bottom Feeder'), 7]]);
    const html = `tier-d.svg" alt="Tier 5"/> <h4 class="name t">Bottom Feeder</h4>`;
    // Under the 20-match floor -> null overall, so test the letter via a padded page.
    const padded = Array.from({ length: 25 }, (_, i) =>
      `tier-d.svg"/> <h4 class="name t">Aug ${i}</h4>`,
    ).join('\n');
    const dict2 = new Map<string, number>();
    for (let i = 0; i < 25; i++) dict2.set(normalizeSearchName(`Aug ${i}`), i);
    const tiers = parseBlitzTiers(padded, dict2);
    expect(tiers).not.toBeNull();
    expect(new Set(Object.values(tiers!))).toEqual(new Set(['C']));
    // Sanity: the single-card page alone is treated as a broken scrape.
    expect(parseBlitzTiers(html, dict)).toBeNull();
  });

  it('a Cloudflare interstitial (no cards) yields null, never garbage', () => {
    expect(parseBlitzTiers('<html><title>Just a moment...</title></html>', new Map())).toBeNull();
  });
});

describe('AugmentTierProvider', () => {
  let dir: string;
  const clock = { t: 1_000_000, now(): number { return this.t; } };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'tiers-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('fetches, caches to disk, and serves from memory within TTL', async () => {
    let fetches = 0;
    const provider = new AugmentTierProvider({
      cacheDir: dir,
      clock,
      fetchImpl: async () => {
        fetches += 1;
        return fixtureHtml;
      },
    });
    const dict = dictFromFixture();
    const first = await provider.getTiers(dict);
    expect(first).not.toBeNull();
    expect(fetches).toBe(1);
    const second = await provider.getTiers(dict);
    expect(second).toEqual(first);
    expect(fetches).toBe(1);
    // A fresh provider hits the DISK cache, not the network.
    const rebooted = new AugmentTierProvider({
      cacheDir: dir,
      clock,
      fetchImpl: async () => {
        fetches += 1;
        return fixtureHtml;
      },
    });
    expect(await rebooted.getTiers(dict)).toEqual(first);
    expect(fetches).toBe(1);
  });

  it('falls back to the bundled snapshot when the fetch breaks', async () => {
    writeFileSync(join(dir, 'augment-tiers.json'), JSON.stringify({ 55: 'S', 56: 'B' }));
    const provider = new AugmentTierProvider({
      cacheDir: join(dir, 'cache'),
      snapshotDir: dir,
      clock,
      fetchImpl: async () => null,
    });
    expect(await provider.getTiers(new Map())).toEqual({ 55: 'S', 56: 'B' });
  });

  it('returns null when everything fails — and never throws', async () => {
    const provider = new AugmentTierProvider({
      cacheDir: join(dir, 'cache'),
      clock,
      fetchImpl: async () => {
        throw new Error('network exploded');
      },
    });
    expect(await provider.getTiers(new Map())).toBeNull();
  });
});
