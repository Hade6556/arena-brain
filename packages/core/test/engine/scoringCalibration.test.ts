import { describe, expect, it } from 'vitest';
import type { ChampionBaseline, DetectedOffer } from '@arena-brain/shared';
import { scoreOffer, tierFromScore } from '../../src/engine/scoring.js';
import type { EngineContext } from '../../src/engine/rules.js';
import weights from '../../src/engine/weights.json';
import { makeCatalogs, makeIntel } from './fixtures.js';

const catalogs = makeCatalogs();

/** Plain Buff (id 102) carries no tags at all — the neutral probe. */
function offerOf(...ids: number[]): DetectedOffer {
  return {
    kind: 'augment',
    slots: ids.map((id, i) => ({
      slot: i,
      rawText: `card-${id}`,
      matchedId: id,
      matchedName: `card-${id}`,
      confidence: 1,
    })),
    frames: 3,
    firstSeenAt: 0,
  };
}

function ctx(overrides: Partial<EngineContext> = {}): EngineContext {
  return { intel: null, priors: null, catalogs, round: 5, ...overrides };
}

const ahri = catalogs.champions.find((c) => c.name === 'Ahri') as ChampionBaseline;

describe('scoring calibration invariants', () => {
  /*
   * The invariant the whole four-component design rests on, and which nothing
   * previously guarded. If these stop summing to 1, "neutral scores 50"
   * silently becomes false and every tierFromScore cutoff shifts.
   */
  it('the four weights sum to exactly 1', () => {
    expect(weights.prior + weights.context + weights.champion + weights.synergy).toBeCloseTo(1, 10);
  });

  it('a card where nothing fires scores exactly 50, with no champion', () => {
    expect(scoreOffer(offerOf(102), ctx())[0]!.score).toBe(50);
  });

  it('a card where nothing fires scores exactly 50, WITH a champion', () => {
    // Ahri is AP, but Plain Buff carries no tags, so no fit rule can hit.
    expect(scoreOffer(offerOf(102), ctx({ champProfile: ahri }))[0]!.score).toBe(50);
  });

  it('tier cutoffs are unchanged', () => {
    expect(tierFromScore(80)).toBe('S');
    expect(tierFromScore(79.9)).toBe('A');
    expect(tierFromScore(65)).toBe('A');
    expect(tierFromScore(64.9)).toBe('B');
    expect(tierFromScore(50)).toBe('B');
    expect(tierFromScore(49.9)).toBe('C');
  });

  /*
   * THE saturation regression. Before champion fit became its own component
   * this assertion failed: a card whose CONTEXT boosts already saturated
   * absorbed its champion penalty invisibly, because the penalty was being
   * added into the same clamped sum. A separate component cannot be swallowed
   * by another component's clamp.
   *
   * Blunt Edge (id 117, tag 'ad') in a saturating AP+CC lobby, on an AP
   * champion who should be penalised for taking an AD card.
   */
  it('an off-kit penalty still bites when the context term is saturated', () => {
    const saturating = makeIntel({ apShare: 0.9, cc: 0.9, tankiness: 0.9, healing: 0.9 });
    const withoutChamp = scoreOffer(offerOf(117), ctx({ intel: saturating }))[0]!.score;
    const withChamp = scoreOffer(
      offerOf(117),
      ctx({ intel: saturating, champProfile: ahri }),
    )[0]!.score;
    expect(withChamp).toBeLessThan(withoutChamp);
  });

  it('the champion component is strictly monotone in penalty', () => {
    // Same card, champions with progressively worse fit for an AD/crit card.
    const adCard = offerOf(111); // Deadly Precision, tag 'crit'
    const neutral = scoreOffer(adCard, ctx())[0]!.score;
    const apChamp = scoreOffer(adCard, ctx({ champProfile: ahri }))[0]!.score;
    expect(apChamp).toBeLessThan(neutral);
  });

  it('a strongly on-kit card gains, and by a bounded amount', () => {
    const apCard = offerOf(108); // Firebrand, tags burn + ap
    const neutral = scoreOffer(apCard, ctx())[0]!.score;
    const onKit = scoreOffer(apCard, ctx({ champProfile: ahri }))[0]!.score;
    expect(onKit).toBeGreaterThan(neutral);
    // Weight 0.14 over a 0.5..1.0 component range caps the gain at 7 points.
    expect(onKit - neutral).toBeLessThanOrEqual(7.01);
  });
});
