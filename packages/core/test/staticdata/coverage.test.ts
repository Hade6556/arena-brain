import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { TAG_VOCABULARY_SET } from '@arena-brain/shared';

/*
 * Data-coverage firewall: the recommendation engine is only as good as the
 * snapshots it ships with. These tests pin the coverage levels achieved by the
 * 2026-08-04 research pass so a future refresh cannot silently regress them.
 */

const SNAPSHOTS = fileURLToPath(new URL('../../../../data/snapshots', import.meta.url));

function load<T>(file: string): T {
  return JSON.parse(readFileSync(`${SNAPSHOTS}/${file}`, 'utf8')) as T;
}

interface AugmentRow {
  apiName: string;
  tags: string[];
  /** present only on entries from the rich arena bundle — the curatable set */
  description?: string;
}

/*
 * Augments verified NEUTRAL by the tag audit — each was checked against its
 * effect text and genuinely fits no vocabulary tag (system/crafting rows,
 * pure ability-haste effects, easter eggs, enemy-debuffs, health-SACRIFICE
 * event rows whose derived tags were inverted). Anything new that shows up
 * untagged fails the test until it is either tagged or consciously added here.
 */
const NEUTRAL_OK = new Set([
  'BigDragonEnergy', // champion-locked Shyvana ability buff
  'CalculatedRisk', // augment-economy: reroll trade
  'ChainLightning', // chained true damage, no vocabulary tag
  'HextechSoul', // grants a Dragon Soul; wiki text states no mechanic
  'ARAM_ScopedWeapons', // attack range only — no tag exists
  'ARAM_ScopierWeapons', // attack range only — no tag exists
  'TrashToTreasure', // draft economy: prismatic selection on removal
  'ARAM_WeightedPopoffs', // basic-ability cooldown progression only
  'WildFire', // periodic free magic damage, no scaling stated
  'AcceleratingSorcery', // stacking haste, resets each round — no haste tag exists
  'ApexInventor', // item-ability cooldown reduction only
  'Augment404', // easter egg (hats)
  'Augment405', // easter egg (hat-count damage)
  'AugmentedPower', // identity-agnostic item/augment damage amp
  'BreadAndButter', // Q ability haste only
  'BreadAndCheese', // E ability haste only
  'BreadAndJam', // W ability haste only
  'CraftingAugmentSlot', // system row: unlock augment slot
  'CraftingSellAugment', // system row: sell augment
  'GoHCompulsionForRisk', // sacrifices health for an augment — health tag would invert it
  'GoHCravingForRisk', // sacrifices health for an augment
  'GoHRemnantOfTheWatchers', // debuffs ENEMY attack speed
  'GoHSacrificeForGold', // event health-sacrifice row
  'GoHSacrificeForPrismatic', // event health-sacrifice row
  'GoHSacrificeForSilver', // event health-sacrifice row
  'GoHVoteAllyDemon', // event vote row
  'ItsKillingTime', // no stable vocabulary fit
  'Minionmancer', // buffs summons only; no summon tag in vocabulary
  'NullAugment', // placeholder
  'OkBoomerang', // generic autocast proc, no identity scaling in description
  'Recursion', // flat ability haste
  'ReplaceAugment', // system row
  'Restart', // no stable vocabulary fit
  'SkilledSniper', // no stable vocabulary fit
  'SpinToWin', // haste + generic spin-damage amp
  'Unshackled', // no vocabulary fit; derived summoner tag unsupported
  'UltimateRevolution', // once-per-round ultimate refresh (cooldown utility)
]);

describe('augment tag coverage', () => {
  const all = load<AugmentRow[]>('augments.json');
  /*
   * The catalog is TWO TIERS. Entries from cdragon/arena/en_us.json carry
   * effect text and are curatable. Entries merged from cherry-augments.json
   * exist so the OCR matcher can RECOGNIZE cards the arena subset omits
   * (Glass Cannon, Mercy, Pinball...) — they ship name + rarity only, so
   * there is nothing to tag from and coverage must not be measured over them.
   */
  const augments = all.filter((a) => a.description !== undefined);
  const recognitionOnly = all.filter((a) => a.description === undefined);

  it('every augment WITH effect text is tagged or consciously neutral', () => {
    const untagged = augments
      .filter((a) => a.tags.length === 0 && !NEUTRAL_OK.has(a.apiName))
      .map((a) => a.apiName);
    expect(untagged, 'tag these in data/tags/augments.yaml or add to NEUTRAL_OK').toEqual([]);
  });

  it('recognition-only entries carry no tags — nothing to curate from', () => {
    const bogus = recognitionOnly.filter((a) => a.tags.length > 0).map((a) => a.apiName);
    expect(bogus, 'tagged an augment that has no effect text').toEqual([]);
  });

  it('the rich arena bundle still supplies the curatable set', () => {
    // guards the merge from masking a collapse of the primary source
    expect(augments.length).toBeGreaterThanOrEqual(225);
  });

  it('the neutral allowlist carries no stale names', () => {
    const known = new Set(all.map((a) => a.apiName));
    const stale = [...NEUTRAL_OK].filter((n) => !known.has(n));
    expect(stale).toEqual([]);
  });

  it('every tag is in the vocabulary', () => {
    for (const a of all) {
      for (const t of a.tags) {
        expect(TAG_VOCABULARY_SET.has(t), `${a.apiName}: unknown tag "${t}"`).toBe(true);
      }
    }
  });

  it('tag coverage stays at research-pass levels (>=85%)', () => {
    const tagged = augments.filter((a) => a.tags.length > 0).length;
    expect(tagged / augments.length).toBeGreaterThanOrEqual(0.85);
  });
});

describe('priors coverage', () => {
  interface Priors {
    augments: unknown[];
    coreCombos?: unknown[];
  }
  const priors = load<Record<string, Priors>>('priors.json');
  const champions = load<Array<{ championId: number }>>('champions.json');

  it('covers every champion in the catalog', () => {
    const missing = champions.filter((c) => priors[String(c.championId)] === undefined);
    expect(missing).toEqual([]);
  });

  it('most champions carry meaningful augment priors and full core combos', () => {
    // Measured at the 2026-08-04 research pass: 173/233 champions have rich
    // OP.GG arena data (>=15 augment rows AND full core combos); the rest are
    // rarely-played and legitimately thin. Floors sit just under the measured
    // level so a broken fetch fails loudly without flaking on meta drift.
    const ids = Object.keys(priors);
    const withAugments = ids.filter((id) => priors[id]!.augments.length >= 15).length;
    const withCombos = ids.filter((id) => (priors[id]!.coreCombos?.length ?? 0) > 0).length;
    expect(withAugments).toBeGreaterThanOrEqual(160);
    expect(withCombos).toBeGreaterThanOrEqual(150);
  });
});

describe('tier snapshot coverage', () => {
  it('bundled augment tiers cover a meaningful share of the catalog', () => {
    const tiers = load<Record<string, string>>('augment-tiers.json');
    const entries = Object.entries(tiers);
    expect(entries.length).toBeGreaterThanOrEqual(150);
    for (const [, letter] of entries) {
      expect(['S', 'A', 'B', 'C']).toContain(letter);
    }
  });
});

/*
 * The cherry-augments merge exists because the curated arena bundle omitted
 * ~290 live augments — they OCR'd perfectly and matched nothing. These pin the
 * two guards that keep the merge from BREAKING recognition it meant to fix.
 */
describe('cherry-augments merge safety', () => {
  const augments = load<Array<{ id: number; name: string; searchName: string }>>('augments.json');

  it('no duplicate searchName — a tie would make the margin rule reject BOTH', () => {
    const seen = new Map<string, string>();
    const dupes: string[] = [];
    for (const a of augments) {
      const prev = seen.get(a.searchName);
      if (prev !== undefined) dupes.push(`${prev} == ${a.name}`);
      else seen.set(a.searchName, a.name);
    }
    expect(dupes, 'duplicate names break the matcher margin rule').toEqual([]);
  });

  it('no duplicate ids — tags/capabilities are keyed by id', () => {
    const ids = augments.map((a) => a.id);
    expect(ids.length - new Set(ids).size).toBe(0);
  });

  it('recognizes the augments the arena subset was missing', () => {
    const names = new Set(augments.map((a) => a.name));
    for (const n of ['Glass Cannon', 'Mercy', 'Pinball', 'Kill Secured', 'Final Form']) {
      expect(names.has(n), `${n} must be recognizable`).toBe(true);
    }
  });
});

/*
 * cherry-augments.json is a SHARED table — it also carries Swarm ("Strawberry")
 * champion weapons, Swarm Stat_ upgrade cards and Endgame_ fillers. None can be
 * rolled in Arena, and every one of them is another candidate the OCR matcher's
 * margin rule can be split between, so they must never enter the dictionary.
 */
describe('non-Arena content stays out of the dictionary', () => {
  const augments = load<Array<{ apiName: string; name: string }>>('augments.json');

  it('no Swarm/PvE entries', () => {
    const junk = augments
      .filter((a) => /^(Strawberry_|Stat_|Endgame_)/.test(a.apiName))
      .map((a) => a.apiName);
    expect(junk, 'Swarm content pollutes the Arena matcher').toEqual([]);
  });
});
