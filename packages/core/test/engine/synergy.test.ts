import { describe, expect, it } from 'vitest';
import type { ChampionStatPriors } from '@arena-brain/shared';
import { duoFit01 } from '../../src/engine/synergy.js';
import { makePlayer } from './fixtures.js';

function priorsWithSynergies(
  synergies: Array<{ championId: number; plays: number; avgPlace: number }>,
): ChampionStatPriors {
  return {
    championId: 103,
    patch: '26.9',
    fetchedAt: 0,
    source: 'opgg',
    augments: [],
    prismItems: [],
    coreItems: [],
    boots: [],
    starterItems: [],
    synergies,
  };
}

const duo = (championId: number) =>
  [makePlayer({ championName: 'Partner', championId, team: 'ORDER' })];

describe('duoFit01', () => {
  it('returns exactly 0.5 with no teammates / no priors / no synergies (legacy pin)', () => {
    expect(duoFit01([], priorsWithSynergies([{ championId: 1, plays: 500, avgPlace: 3.5 }]))).toBe(0.5);
    expect(duoFit01(duo(16), null)).toBe(0.5);
    expect(duoFit01(duo(16), priorsWithSynergies([]))).toBe(0.5);
    // Teammate not present in the synergy table.
    expect(duoFit01(duo(999), priorsWithSynergies([{ championId: 1, plays: 500, avgPlace: 3.5 }]))).toBe(0.5);
  });

  it('a better-than-group partner scores above 0.5, a worse one below', () => {
    const priors = priorsWithSynergies([
      { championId: 16, plays: 1000, avgPlace: 3.2 }, // good partner
      { championId: 122, plays: 1000, avgPlace: 3.9 }, // bad partner
      { championId: 86, plays: 1000, avgPlace: 3.55 }, // ~mean
    ]);
    const good = duoFit01(duo(16), priors);
    const bad = duoFit01(duo(122), priors);
    const mid = duoFit01(duo(86), priors);
    expect(good).toBeGreaterThan(0.5);
    expect(bad).toBeLessThan(0.5);
    expect(Math.abs(mid - 0.5)).toBeLessThan(0.03);
  });

  it('shrinks low-play synergy entries toward neutral', () => {
    const strongSignal = priorsWithSynergies([
      { championId: 16, plays: 1000, avgPlace: 3.0 },
      { championId: 122, plays: 1000, avgPlace: 4.0 },
    ]);
    const weakSignal = priorsWithSynergies([
      { championId: 16, plays: 20, avgPlace: 3.0 },
      { championId: 122, plays: 1000, avgPlace: 4.0 },
    ]);
    const strong = duoFit01(duo(16), strongSignal);
    const weak = duoFit01(duo(16), weakSignal);
    expect(strong).toBeGreaterThan(weak);
    expect(weak).toBeGreaterThan(0.5); // still positive, just damped
  });

  it('teammate without a championId contributes nothing (0.5)', () => {
    const teammates = [makePlayer({ championName: 'Mystery', team: 'ORDER' })];
    const priors = priorsWithSynergies([{ championId: 16, plays: 500, avgPlace: 3.0 }]);
    expect(duoFit01(teammates, priors)).toBe(0.5);
  });
});

describe('duoCandidateFit01', () => {
  const base = 0.5;
  const profile = (extra: Partial<import('@arena-brain/shared').ChampionBaseline>) =>
    ({
      championId: 1,
      ddragonId: 'P',
      name: 'P',
      searchName: 'p',
      ap: 0.3,
      ad: 0.3,
      tank: 0.3,
      heal: 0.2,
      cc: 0.2,
      ...extra,
    }) as import('@arena-brain/shared').ChampionBaseline;

  it('no partner profile keeps the base untouched', async () => {
    const { duoCandidateFit01 } = await import('../../src/engine/synergy.js');
    expect(duoCandidateFit01(base, undefined, new Set(['ad']))).toEqual({ value: base, role: null });
  });

  it('frontline partner lifts damage candidates, not defensive ones', async () => {
    const { duoCandidateFit01 } = await import('../../src/engine/synergy.js');
    const leona = profile({ engage: 'tank-frontline', tank: 0.8 });
    expect(duoCandidateFit01(base, leona, new Set(['crit'])).role).toBe('frontline');
    expect(duoCandidateFit01(base, leona, new Set(['crit'])).value).toBeCloseTo(0.56);
    expect(duoCandidateFit01(base, leona, new Set(['armor'])).role).toBeNull();
  });

  it('squishy carry partner lifts peel/defensive candidates', async () => {
    const { duoCandidateFit01 } = await import('../../src/engine/synergy.js');
    const jinx = profile({ classes: ['Marksman'], ad: 0.9, tank: 0.1 });
    expect(duoCandidateFit01(base, jinx, new Set(['cc'])).role).toBe('carry');
    expect(duoCandidateFit01(base, jinx, new Set(['ap'])).role).toBeNull();
  });

  it('enchanter partner lifts sustained-output candidates', async () => {
    const { duoCandidateFit01 } = await import('../../src/engine/synergy.js');
    const lulu = profile({ engage: 'enchanter', classes: ['Support'] });
    expect(duoCandidateFit01(base, lulu, new Set(['onhit'])).role).toBe('enchanter');
    expect(duoCandidateFit01(base, lulu, new Set(['movement'])).role).toBeNull();
  });
});
