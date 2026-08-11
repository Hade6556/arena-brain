import { describe, expect, it } from 'vitest';
import type { ChampionBaseline, Catalogs, DetectedOffer } from '@arena-brain/shared';
import { scoreOffer } from '../../src/engine/scoring.js';
import type { EngineContext } from '../../src/engine/rules.js';

/*
 * THE proof test for "we need to adjust to the actual champion I am playing,
 * which is always random".
 *
 * One identical five-card offer, five champions, round 1, with NO priors, no
 * intel, no roster, no picks and no items — the exact state in which the
 * engine used to be blind, because the prior term had nothing to say and the
 * context term's four kit rules were absorbed by its clamp.
 *
 * Champion baselines are copied VERBATIM from data/snapshots/champions.json
 * (including Jinx's false-positive hasSustainVamp, which is real production
 * data), plus attackRange, which the catalog builder now emits.
 */

const CHAMPIONS: ChampionBaseline[] = [
  {
    championId: 222,
    ddragonId: 'Jinx',
    name: 'Jinx',
    searchName: 'jinx',
    ap: 0.4,
    ad: 0.9,
    tank: 0.2,
    heal: 0.2,
    cc: 0.3,
    classes: ['Marksman'],
    hasHardCc: true,
    hasDash: false,
    hasShield: false,
    hasHeal: false,
    hasExecute: true,
    hasTrueDamage: false,
    hasSustainVamp: true,
    hasInvuln: false,
    damageType: 'AD',
    engage: 'skirmisher',
    attackRange: 525,
  },
  {
    championId: 45,
    ddragonId: 'Veigar',
    name: 'Veigar',
    searchName: 'veigar',
    ap: 1,
    ad: 0.2,
    tank: 0.2,
    heal: 0.2,
    cc: 0.3,
    classes: ['Mage'],
    hasHardCc: true,
    hasDash: false,
    hasShield: false,
    hasHeal: false,
    hasExecute: true,
    hasTrueDamage: false,
    hasSustainVamp: false,
    hasInvuln: false,
    damageType: 'AP',
    engage: 'poke',
    attackRange: 550,
  },
  {
    championId: 57,
    ddragonId: 'Maokai',
    name: 'Maokai',
    searchName: 'maokai',
    ap: 0.6,
    ad: 0.3,
    tank: 0.8,
    heal: 0.6,
    cc: 1,
    classes: ['Tank', 'Support'],
    hasHardCc: true,
    hasDash: true,
    hasShield: false,
    hasHeal: true,
    hasExecute: false,
    hasTrueDamage: false,
    hasSustainVamp: false,
    hasInvuln: true,
    damageType: 'mixed',
    engage: 'tank-frontline',
    attackRange: 125,
  },
  {
    championId: 16,
    ddragonId: 'Soraka',
    name: 'Soraka',
    searchName: 'soraka',
    ap: 0.7,
    ad: 0.2,
    tank: 0.5,
    heal: 0.6,
    cc: 0.65,
    classes: ['Support', 'Mage'],
    hasHardCc: true,
    hasDash: false,
    hasShield: false,
    hasHeal: true,
    hasExecute: false,
    hasTrueDamage: false,
    hasSustainVamp: false,
    hasInvuln: false,
    damageType: 'AP',
    engage: 'enchanter',
    attackRange: 550,
  },
  {
    championId: 266,
    ddragonId: 'Aatrox',
    name: 'Aatrox',
    searchName: 'aatrox',
    ap: 0.3,
    ad: 0.8,
    tank: 0.4,
    heal: 0.6,
    cc: 0.4,
    classes: ['Fighter'],
    hasHardCc: true,
    hasDash: true,
    hasShield: false,
    hasHeal: true,
    hasExecute: false,
    hasTrueDamage: false,
    hasSustainVamp: false,
    hasInvuln: false,
    damageType: 'AD',
    engage: 'diver',
    attackRange: 175,
  },
];

/** One card per build identity, tagged from the curated augment vocabulary. */
const CARDS = [
  { id: 9001, name: 'Precision Edge', tags: ['crit', 'ad', 'attackspeed'] },
  { id: 9002, name: 'Arcane Comet', tags: ['ap', 'magicpen'] },
  { id: 9003, name: 'Living Bulwark', tags: ['tank', 'armor', 'health'] },
  { id: 9004, name: 'Guardian Light', tags: ['heal', 'shield'] },
  { id: 9005, name: 'Blood Pact', tags: ['sustain', 'heal'] },
];

const catalogs: Catalogs = {
  patch: '26.9',
  augments: CARDS.map((c) => ({
    id: c.id,
    apiName: c.name.replace(/\s/g, ''),
    name: c.name,
    searchName: c.name.toLowerCase(),
    rarity: 'gold' as const,
    tags: c.tags,
  })),
  items: [],
  champions: CHAMPIONS,
};

const OFFER: DetectedOffer = {
  kind: 'augment',
  slots: CARDS.map((c, i) => ({
    slot: i,
    rawText: c.name,
    matchedId: c.id,
    matchedName: c.name,
    confidence: 1,
  })),
  frames: 3,
  firstSeenAt: 0,
};

function ctxFor(champProfile?: ChampionBaseline): EngineContext {
  return {
    intel: null,
    priors: null,
    catalogs,
    round: 1,
    ...(champProfile !== undefined ? { champProfile } : {}),
  };
}

const topPick = (champ?: ChampionBaseline): string => scoreOffer(OFFER, ctxFor(champ))[0]!.name;

describe('champion-conditioned ranking at round 1', () => {
  it.each([
    ['Jinx', 'Precision Edge'],
    ['Veigar', 'Arcane Comet'],
    ['Maokai', 'Living Bulwark'],
    ['Soraka', 'Guardian Light'],
    ['Aatrox', 'Blood Pact'],
  ])('%s ranks %s first on the identical offer', (name, expected) => {
    const champ = CHAMPIONS.find((c) => c.name === name)!;
    expect(topPick(champ)).toBe(expected);
  });

  /** The headline assertion: the same board produces five different answers. */
  it('five champions produce five different top picks', () => {
    const tops = CHAMPIONS.map((c) => topPick(c));
    expect(new Set(tops).size).toBe(5);
  });

  it('every top pick names its champion in the rendered reason', () => {
    for (const champ of CHAMPIONS) {
      const best = scoreOffer(OFFER, ctxFor(champ))[0]!;
      expect(best.reasons[0]).toContain(champ.name);
    }
  });

  /*
   * The regression guard for the whole design. Without a champion profile the
   * engine must behave exactly as it did: nothing fires, every component is
   * neutral at 0.5, and the four weights sum to 1.0, so every card scores
   * exactly 50.0. If this drifts, the calibration has been broken.
   */
  it('without a champion profile all five cards score exactly 50', () => {
    const ranked = scoreOffer(OFFER, ctxFor());
    expect(ranked.map((r) => r.score)).toEqual([50, 50, 50, 50, 50]);
  });

  it('an off-kit card scores strictly below a neutral one', () => {
    const veigar = CHAMPIONS.find((c) => c.name === 'Veigar')!;
    const ranked = scoreOffer(OFFER, ctxFor(veigar));
    const critCard = ranked.find((r) => r.name === 'Precision Edge')!;
    // kit-ap penalises ad(4) + crit(5); nothing on this card boosts Veigar.
    expect(critCard.score).toBeLessThan(50);
  });
});
