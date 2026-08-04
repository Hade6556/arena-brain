import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { AugmentRarity, Catalogs } from '@arena-brain/shared';
import { buildCatalogs, catalogIndexes } from '../../src/staticdata/buildCatalogs.js';

const rawDir = fileURLToPath(new URL('../../../../data/raw/', import.meta.url));

function readFixture(name: string): unknown {
  return JSON.parse(readFileSync(join(rawDir, name), 'utf8'));
}

const patch = readFileSync(join(rawDir, 'PATCH'), 'utf8').trim();

function buildReal(extra?: { augmentTagsYaml?: string; itemTagsYaml?: string }): Catalogs {
  return buildCatalogs({
    patch,
    ddragonItems: readFixture('ddragon-item.json'),
    ddragonChampions: readFixture('ddragon-champion.json'),
    cdragonArena: readFixture('cdragon-arena.json'),
    ...extra,
  });
}

describe('buildCatalogs on real raw data', () => {
  const catalogs = buildReal();

  it('builds 225 augments with the expected rarity histogram', () => {
    expect(catalogs.augments).toHaveLength(225);
    const histogram: Record<AugmentRarity, number> = { silver: 0, gold: 0, prismatic: 0, event: 0 };
    for (const a of catalogs.augments) histogram[a.rarity] += 1;
    expect(histogram).toEqual({ silver: 68, gold: 75, prismatic: 57, event: 25 });
  });

  it('strips XML-ish markup from descriptions but keeps @vars@', () => {
    for (const a of catalogs.augments) {
      if (a.description !== undefined) {
        expect(a.description).not.toMatch(/<[^>]*>/);
      }
    }
    const warmup = catalogs.augments.find((a) => a.apiName === 'WarmupRoutine');
    expect(warmup?.description).toContain('@MaxStacks@');
  });

  it('builds 232 arena items with 47 prismatic and 12 anvils', () => {
    expect(catalogs.items).toHaveLength(232);
    expect(catalogs.items.filter((i) => i.kind === 'prismatic')).toHaveLength(47);
    expect(catalogs.items.filter((i) => i.kind === 'anvil')).toHaveLength(12);
  });

  it('builds champion baselines for the full roster', () => {
    expect(catalogs.champions.length).toBeGreaterThan(160);
    for (const c of catalogs.champions) {
      expect(Number.isFinite(c.championId)).toBe(true);
      for (const v of [c.ap, c.ad, c.tank, c.heal, c.cc]) {
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(1);
      }
    }
  });

  it('keeps only the first line of markup-wrapped item names', () => {
    // Three Arena exclusives ship a whole CDragon tooltip as their DDragon
    // name; the subtitle line must not leak into name/searchName.
    const built = buildCatalogs({
      patch,
      ddragonItems: {
        data: {
          '447122': {
            name: '<rarityLegendary>Fire at Will</rarityLegendary><br><subtitleLeft><silver>500 Silver Serpents</silver></subtitleLeft>',
            maps: { '30': true },
            gold: { total: 0 },
            tags: [],
          },
        },
      },
      ddragonChampions: { data: {} },
      cdragonArena: { augments: [] },
    });
    const item = built.items.find((i) => i.id === 447122);
    expect(item?.name).toBe('Fire at Will');
    expect(item?.searchName).toBe('fire at will');
    // and no real item may carry markup or a second line in its name
    for (const i of catalogs.items) {
      expect(i.name).not.toMatch(/<[^>]*>|\n/);
    }
  });

  it('normalizes every searchName (no uppercase or punctuation)', () => {
    const names = [
      ...catalogs.augments.map((a) => a.searchName),
      ...catalogs.items.map((i) => i.searchName),
      ...catalogs.champions.map((c) => c.searchName),
    ];
    for (const n of names) {
      expect(n).toMatch(/^[a-z0-9 ]*$/);
      expect(n).toBe(n.trim());
    }
  });

  it('applies YAML tag overlays by augment apiName and item id/name (flat legacy shape)', () => {
    const tagged = buildReal({
      augmentTagsYaml: 'WarmupRoutine:\n  - damage\n  - rampup\n',
      itemTagsYaml: '223006: [mobility]\n"Penetrating Bullets": [onhit-extra]\n',
    });
    const warmup = tagged.augments.find((a) => a.apiName === 'WarmupRoutine');
    expect(warmup?.tags).toEqual(['damage', 'rampup']);
    expect(warmup?.tagSource).toBe('curated');
    // Non-curated augments may now carry DERIVED tags — but never curated ones.
    const other = tagged.augments.find((a) => a.apiName !== 'WarmupRoutine' && a.tags.length > 0);
    expect(other?.tagSource).toBe('derived');

    const boots = tagged.items.find((i) => i.id === 223006);
    expect(boots?.tags).toContain('mobility');
    const bullets = tagged.items.find((i) => i.name === 'Penetrating Bullets');
    expect(bullets?.tags).toContain('onhit-extra');
  });

  /**
   * THE regression test for the v0.2.1 tag-pipeline outage: the real files are
   * nested under `augments:`/`items:` and the old parser only accepted flat
   * maps, so the shipped snapshot had 225 augments with zero tags. This runs
   * the actual repo files end-to-end through buildCatalogs.
   */
  it('applies the REAL nested data/tags YAML files (v0.2.1 regression)', () => {
    const tagsDir = fileURLToPath(new URL('../../../../data/tags/', import.meta.url));
    const tagged = buildReal({
      augmentTagsYaml: readFileSync(join(tagsDir, 'augments.yaml'), 'utf8'),
      itemTagsYaml: readFileSync(join(tagsDir, 'items.yaml'), 'utf8'),
    });
    const curated = tagged.augments.filter((a) => a.tagSource === 'curated');
    expect(curated.length).toBeGreaterThanOrEqual(150);
    const aim = tagged.augments.find((a) => a.apiName === 'AimForTheHead');
    expect(aim?.tags).toContain('crit');
    expect(aim?.tagSource).toBe('curated');
    // Curated + derived together must give broad coverage.
    const anyTags = tagged.augments.filter((a) => a.tags.length > 0);
    expect(anyTags.length).toBeGreaterThanOrEqual(180);
    // Items: Thornmail's curated antiheal must survive the pipeline.
    const thornmail = tagged.items.find((i) => i.id === 223075);
    expect(thornmail?.tags).toContain('antiheal');
  });

  it('derives conservative tags from CDragon markup for uncurated augments', () => {
    const catalogsNoYaml = buildReal();
    // With no YAML at all, everything tagged must be derived and in-vocabulary.
    const tagged = catalogsNoYaml.augments.filter((a) => a.tags.length > 0);
    expect(tagged.length).toBeGreaterThanOrEqual(150);
    for (const a of tagged) {
      expect(a.tagSource).toBe('derived');
    }
  });

  it('omits kit/meta fields when championFull/opggAll inputs are absent', () => {
    for (const c of catalogs.champions) {
      expect(c.hasHardCc).toBeUndefined();
      expect(c.meta).toBeUndefined();
    }
  });

  it('mines kit booleans and meta when championFull/opggAll are provided', () => {
    const championFull = {
      data: {
        Aatrox: {
          passive: { description: 'His next basic attack deals bonus <physicalDamage>physical damage</physicalDamage>.' },
          spells: [
            { description: 'Aatrox slams his greatsword, knocking up enemies briefly.' },
            { description: 'Aatrox dashes forward.' },
          ],
          stats: { attackrange: 175 },
        },
      },
    };
    const opggAll = {
      data: [
        {
          id: 266,
          average_stats: {
            win: 1000, // must be ignored — policy
            play: 2000,
            total_place: 8000,
            first_place: 300,
            pick_rate: 0.12,
            ban_rate: 0.02,
            tier: 2,
            rank: 30,
          },
        },
      ],
    };
    const built = buildCatalogs({
      patch,
      ddragonItems: readFixture('ddragon-item.json'),
      ddragonChampions: readFixture('ddragon-champion.json'),
      cdragonArena: readFixture('cdragon-arena.json'),
      ddragonChampionFull: championFull,
      opggAll,
    });
    const aatrox = built.champions.find((c) => c.championId === 266);
    expect(aatrox?.hasHardCc).toBe(true);
    expect(aatrox?.hasDash).toBe(true);
    expect(aatrox?.hasHeal).toBe(false);
    expect(aatrox?.meta?.avgPlace).toBe(4);
    expect(aatrox?.meta?.top1Rate).toBe(0.15);
    expect(aatrox?.meta?.plays).toBe(2000);
    // The win field must never surface anywhere in the catalog.
    expect(JSON.stringify(aatrox)).not.toMatch(/"win/i);
  });
});

describe('catalogIndexes', () => {
  const catalogs = buildReal();
  const idx = catalogIndexes(catalogs);

  it('indexes by id and searchName', () => {
    expect(idx.augmentById.size).toBe(225);
    expect(idx.itemById.size).toBe(232);
    expect(idx.championById.size).toBe(catalogs.champions.length);

    const someAugment = catalogs.augments[0];
    expect(someAugment).toBeDefined();
    if (someAugment !== undefined) {
      expect(idx.augmentById.get(someAugment.id)).toBe(someAugment);
      expect(idx.augmentBySearchName.get(someAugment.searchName)?.searchName).toBe(someAugment.searchName);
    }

    const aatrox = idx.championBySearchName.get('aatrox');
    expect(aatrox?.ddragonId).toBe('Aatrox');
    expect(idx.championById.get(266)?.ddragonId).toBe('Aatrox');
  });
});
