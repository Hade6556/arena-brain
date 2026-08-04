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

  it('applies YAML tag overlays by augment apiName and item id/name', () => {
    const tagged = buildReal({
      augmentTagsYaml: 'WarmupRoutine:\n  - damage\n  - rampup\n',
      itemTagsYaml: '223006: [mobility]\n"Penetrating Bullets": [onhit-extra]\n',
    });
    const warmup = tagged.augments.find((a) => a.apiName === 'WarmupRoutine');
    expect(warmup?.tags).toEqual(['damage', 'rampup']);
    const untagged = tagged.augments.find((a) => a.apiName !== 'WarmupRoutine');
    expect(untagged?.tags).toEqual([]);

    const boots = tagged.items.find((i) => i.id === 223006);
    expect(boots?.tags).toContain('mobility');
    const bullets = tagged.items.find((i) => i.name === 'Penetrating Bullets');
    expect(bullets?.tags).toContain('onhit-extra');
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
