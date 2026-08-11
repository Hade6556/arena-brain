import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { beforeAll, describe, expect, it } from 'vitest';
// Canonical vocabulary — this test used to carry its own drifting copy.
import { ITEM_TAG_VOCABULARY_SET, TAG_VOCABULARY_SET } from '@arena-brain/shared';

const root = (rel: string): string => fileURLToPath(new URL(`../../../${rel}`, import.meta.url));

const VOCABULARY = TAG_VOCABULARY_SET;
const ITEM_VOCABULARY = ITEM_TAG_VOCABULARY_SET;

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
  /*
   * augments.yaml legitimately spans TWO effect-text sources now. CDragon's
   * arena file is a subset that lags the live game, so augments it omits get
   * their text from the League wiki (data/raw/wiki-augments.json, keyed by
   * display name) and are curated exactly the same way. The catalog build
   * resolves those names to apiNames via cherry-augments.json.
   */
  try {
    const wiki = JSON.parse(await readFile(root('data/raw/wiki-augments.json'), 'utf8')) as Array<{ name: string }>;
    const cherry = JSON.parse(await readFile(root('data/raw/cdragon-cherry-augments.json'), 'utf8')) as Array<{ augmentNameId?: string; nameTRA?: string }>;
    const norm = (x: string) => x.toLowerCase().replace(/[^a-z0-9]+/g, '');
    // One display name can map to SEVERAL apiNames (GlassCannon and
     // Special_GlassCannon both render as "Glass Cannon"), so collect every
     // match rather than letting a last-wins map drop one.
    const idsByName = new Map<string, string[]>();
    for (const c of cherry) {
      if (typeof c.nameTRA !== 'string' || typeof c.augmentNameId !== 'string') continue;
      const key = norm(c.nameTRA);
      const list = idsByName.get(key);
      if (list === undefined) idsByName.set(key, [c.augmentNameId]);
      else list.push(c.augmentNameId);
    }
    for (const w of wiki) {
      for (const id of idsByName.get(norm(w.name)) ?? []) cdragonApiNames.add(id);
    }
  } catch {
    // no wiki fallback in this checkout — CDragon alone remains the contract
  }
  const ddragon = JSON.parse(await readFile(root('data/raw/ddragon-item.json'), 'utf8')) as {
    data: Record<string, unknown>;
  };
  ddragonItemIds = new Set(Object.keys(ddragon.data));
});

describe('data/tags/augments.yaml', () => {
  it('tags at least 100 augments', () => {
    expect(Object.keys(augmentTags).length).toBeGreaterThanOrEqual(100);
  });

  it('every apiName exists in a known effect-text source (CDragon or wiki)', () => {
    const unknown = Object.keys(augmentTags).filter((name) => !cdragonApiNames.has(name));
    expect(unknown).toEqual([]);
  });

  it('every tag is in the vocabulary, no duplicates (empty = explicit neutral override)', () => {
    // An explicit `apiName: []` entry deliberately SUPPRESSES wrong derived
    // tags (curated wins over derived in buildCatalogs) — e.g. the event rows
    // that SACRIFICE health and were machine-tagged `health`. The core
    // coverage test guards that such entries stay consciously allowlisted.
    for (const [apiName, tags] of Object.entries(augmentTags)) {
      expect(Array.isArray(tags), `${apiName} must map to an array`).toBe(true);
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
