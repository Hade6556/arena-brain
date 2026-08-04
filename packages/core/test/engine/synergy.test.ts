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
