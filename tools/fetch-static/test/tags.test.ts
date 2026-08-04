import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { beforeAll, describe, expect, it } from 'vitest';

const root = (rel: string): string => fileURLToPath(new URL(`../../../${rel}`, import.meta.url));

const VOCABULARY = new Set([
  'ap', 'ad', 'crit', 'onhit', 'attackspeed', 'tank', 'armor', 'mr', 'health', 'sustain',
  'heal', 'antiheal', 'shield', 'spellshield', 'cc', 'tenacity', 'cleanse', 'movement',
  'dash', 'execute', 'percentdmg', 'armorpen', 'magicpen', 'dot', 'burn', 'gold',
  'statanvil', 'earlygame', 'scaling', 'energized', 'summoner',
]);
const ITEM_VOCABULARY = new Set([...VOCABULARY, 'consumable']);

interface CdragonArena {
  augments: Array<{ apiName: string }>;
}

let augmentTags: Record<string, string[]>;
let itemTags: Record<number, string[]>;
let cdragonApiNames: Set<string>;
let ddragonItemIds: Set<string>;

beforeAll(async () => {
  const augmentsYaml = parse(await readFile(root('data/tags/augments.yaml'), 'utf8')) as {
    augments: Record<string, string[]>;
  };
  augmentTags = augmentsYaml.augments;
  const itemsYaml = parse(await readFile(root('data/tags/items.yaml'), 'utf8')) as {
    items: Record<number, string[]>;
  };
  itemTags = itemsYaml.items;
  const cdragon = JSON.parse(await readFile(root('data/raw/cdragon-arena.json'), 'utf8')) as CdragonArena;
  cdragonApiNames = new Set(cdragon.augments.map((a) => a.apiName));
  const ddragon = JSON.parse(await readFile(root('data/raw/ddragon-item.json'), 'utf8')) as {
    data: Record<string, unknown>;
  };
  ddragonItemIds = new Set(Object.keys(ddragon.data));
});

describe('data/tags/augments.yaml', () => {
  it('tags at least 100 augments', () => {
    expect(Object.keys(augmentTags).length).toBeGreaterThanOrEqual(100);
  });

  it('every apiName exists in the cdragon arena fixture', () => {
    const unknown = Object.keys(augmentTags).filter((name) => !cdragonApiNames.has(name));
    expect(unknown).toEqual([]);
  });

  it('every tag is in the vocabulary, non-empty, no duplicates', () => {
    for (const [apiName, tags] of Object.entries(augmentTags)) {
      expect(Array.isArray(tags), `${apiName} must map to an array`).toBe(true);
      expect(tags.length, `${apiName} has no tags`).toBeGreaterThan(0);
      expect(new Set(tags).size, `${apiName} has duplicate tags`).toBe(tags.length);
      for (const tag of tags) {
        expect(VOCABULARY.has(tag), `${apiName}: "${tag}" not in vocabulary`).toBe(true);
      }
    }
  });
});

describe('data/tags/items.yaml', () => {
  it('tags a notable set of Arena items (~30)', () => {
    expect(Object.keys(itemTags).length).toBeGreaterThanOrEqual(25);
  });

  it('every item id exists in the ddragon item fixture', () => {
    const unknown = Object.keys(itemTags).filter((id) => !ddragonItemIds.has(String(id)));
    expect(unknown).toEqual([]);
  });

  it('every tag is in the item vocabulary (base + consumable)', () => {
    for (const [id, tags] of Object.entries(itemTags)) {
      expect(tags.length, `item ${id} has no tags`).toBeGreaterThan(0);
      for (const tag of tags) {
        expect(ITEM_VOCABULARY.has(tag), `item ${id}: "${tag}" not in vocabulary`).toBe(true);
      }
    }
  });

  it('all Grievous Wounds items carry antiheal', () => {
    // Chemtech Putrifier, Mortal Reminder, Thornmail, Morellonomicon, Chempunk Chainsword
    for (const id of [223011, 223033, 223075, 223165, 226609]) {
      expect(itemTags[id], `item ${id} missing`).toContain('antiheal');
    }
  });
});
