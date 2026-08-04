import { describe, expect, it } from 'vitest';
import type { DetectedOffer } from '@arena-brain/shared';
import { CONTEXT_RULES, type EngineContext } from '../../src/engine/rules.js';
import { scoreOffer } from '../../src/engine/scoring.js';
import { makeCatalogs, makeIntel, makeItem, makePlayer } from './fixtures.js';

function makeCtx(overrides: Partial<EngineContext> = {}): EngineContext {
  return {
    intel: null,
    priors: null,
    catalogs: makeCatalogs(),
    round: 5,
    ...overrides,
  };
}

function singleAugmentOffer(id: number, name: string): DetectedOffer {
  return {
    kind: 'augment',
    frames: 3,
    firstSeenAt: 0,
    slots: [{ slot: 0, rawText: name, matchedId: id, matchedName: name, confidence: 0.95 }],
  };
}

describe('rule hygiene', () => {
  it('every rule carries a priority in 0..4 and at least one effect', () => {
    for (const rule of CONTEXT_RULES) {
      expect([0, 1, 2, 3, 4]).toContain(rule.priority);
      const boosts = Object.keys(rule.tagBoosts ?? {}).length;
      const penalties = Object.keys(rule.tagPenalties ?? {}).length;
      expect(boosts + penalties).toBeGreaterThan(0);
    }
  });

  it('rule ids are unique', () => {
    const ids = CONTEXT_RULES.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('signed context (penalties)', () => {
  it('an anti-heal pick in a no-healing lobby scores BELOW neutral', () => {
    // HealHater (id 101, tags [antiheal]) into a lobby with healing ~0.
    const ctx = makeCtx({ intel: makeIntel({ healing: 0.05 }) });
    const options = scoreOffer(singleAugmentOffer(101, 'Heal Hater'), ctx);
    expect(options[0]?.score).toBeLessThan(50);
    expect(options[0]?.reasons[0]).toMatch(/wasted/i);
  });

  it('a neutral pick in the same lobby stays exactly at 50', () => {
    const ctx = makeCtx({ intel: makeIntel({ healing: 0.05 }) });
    const options = scoreOffer(singleAugmentOffer(102, 'Plain Buff'), ctx);
    expect(options[0]?.score).toBe(50);
  });

  it('a penalty stays visible even when boosts saturate', () => {
    // MR augment: ap-threat boosts mr(15)+... — and give the augment an ad tag
    // clash via an AP build. Construct: NullOrb has [mr]; add SpellDamage
    // build so ap-build-avoid-ad penalizes... NullOrb has no ad tag. Use a
    // custom catalog: an augment tagged mr+spellshield+tenacity+ad.
    const catalogs = makeCatalogs();
    catalogs.augments.push({
      id: 300,
      apiName: 'EverythingOrb',
      name: 'Everything Orb',
      searchName: 'everything orb',
      rarity: 'gold',
      tags: ['mr', 'spellshield', 'tenacity', 'ad'],
    });
    const me = makePlayer({
      championName: 'Ahri',
      championId: 103,
      team: 'ORDER',
      isSelf: true,
      items: [makeItem(1001, 0), makeItem(1001, 1)], // 2x SpellDamage
    });
    const withPenalty = scoreOffer(
      singleAugmentOffer(300, 'Everything Orb'),
      makeCtx({ catalogs, me, intel: makeIntel({ apShare: 0.8, cc: 0.9 }) }),
    );
    // Same context minus the AP build → no penalty.
    const without = scoreOffer(
      singleAugmentOffer(300, 'Everything Orb'),
      makeCtx({ catalogs, intel: makeIntel({ apShare: 0.8, cc: 0.9 }) }),
    );
    // Boosts: mr 15 + spellshield 12 + tenacity 4 (ap-threat) + tenacity 12 +
    // spellshield 10 (heavy-cc) = 53, saturated either way. The ad-clash
    // penalty (6) must still lower the final score.
    expect(withPenalty[0]!.score).toBeLessThan(without[0]!.score);
  });

  it('neutral stays exactly 50.0 when nothing fires (formula invariant)', () => {
    const options = scoreOffer(singleAugmentOffer(102, 'Plain Buff'), makeCtx());
    expect(options[0]?.score).toBe(50);
  });
});

describe('reason priority (reasons[0] is the rendered line)', () => {
  it('a real context reason beats the missing-stats caveat at index 0', () => {
    // No priors anywhere => the old code pushed 'No stats...' FIRST.
    const ctx = makeCtx({ intel: makeIntel({ healing: 0.8 }) });
    const options = scoreOffer(singleAugmentOffer(101, 'Heal Hater'), ctx);
    expect(options[0]?.reasons[0]).toMatch(/anti-heal/i);
    expect(options[0]?.reasons).toContain('No stats for this option');
    expect(options[0]?.reasons[options[0].reasons.length - 1]).toBe('No stats for this option');
  });

  it('tempo reasons rank below lobby-aggregate reasons', () => {
    const ctx = makeCtx({ intel: makeIntel({ healing: 0.8 }), round: 2 });
    const catalogs = makeCatalogs();
    catalogs.augments.push({
      id: 301,
      apiName: 'EarlyLeech',
      name: 'Early Leech',
      searchName: 'early leech',
      rarity: 'silver',
      tags: ['antiheal', 'earlygame'],
    });
    const options = scoreOffer(
      singleAugmentOffer(301, 'Early Leech'),
      { ...ctx, catalogs },
    );
    expect(options[0]?.reasons[0]).toMatch(/anti-heal/i);
    expect(options[0]?.reasons.join(' ')).toMatch(/tempo/i);
  });
});
