import { describe, expect, it } from 'vitest';
import { RankedOptionSchema, type DetectedOffer } from '@arena-brain/shared';
import { scoreOffer, tierFromScore } from '../../src/engine/scoring.js';
import type { EngineContext } from '../../src/engine/rules.js';
import { makeCatalogs, makeIntel, makePriors } from './fixtures.js';

const catalogs = makeCatalogs();

function makeCtx(overrides: Partial<EngineContext> = {}): EngineContext {
  return {
    intel: null,
    priors: null,
    catalogs,
    round: 5,
    ...overrides,
  };
}

function augmentOffer(slots: Array<{ slot: number; id?: number; raw?: string }>): DetectedOffer {
  return {
    kind: 'augment',
    rarity: 'gold',
    slots: slots.map((s) => ({
      slot: s.slot,
      rawText: s.raw ?? `raw-${s.slot}`,
      ...(s.id !== undefined ? { matchedId: s.id } : {}),
      confidence: 0.9,
    })),
    frames: 2,
    firstSeenAt: 0,
  };
}

describe('tierFromScore', () => {
  it('maps thresholds', () => {
    expect(tierFromScore(80)).toBe('S');
    expect(tierFromScore(79.9)).toBe('A');
    expect(tierFromScore(65)).toBe('A');
    expect(tierFromScore(64.9)).toBe('B');
    expect(tierFromScore(50)).toBe('B');
    expect(tierFromScore(49.9)).toBe('C');
  });
});

describe('scoreOffer', () => {
  const antihealPriors = makePriors({
    augments: [
      { id: 101, plays: 300, pickRate: 0.2, avgPlace: 3.0, top1Rate: 0.2 },
      { id: 102, plays: 300, pickRate: 0.25, avgPlace: 2.8, top1Rate: 0.24 },
    ],
  });
  const offer = augmentOffer([
    { slot: 0, id: 101 },
    { slot: 1, id: 102 },
  ]);

  it('antiheal augment outranks neutral one iff enemy healing > 0.5', () => {
    const lowHeal = scoreOffer(offer, makeCtx({
      priors: antihealPriors,
      intel: makeIntel({ healing: 0.3 }),
    }));
    expect(lowHeal[0]!.name).toBe('Plain Buff');

    const highHeal = scoreOffer(offer, makeCtx({
      priors: antihealPriors,
      intel: makeIntel({ healing: 0.6 }),
    }));
    expect(highHeal[0]!.name).toBe('Heal Hater');
    expect(highHeal[0]!.badges).toContain('Anti-heal');
    expect(highHeal[0]!.reasons.join(' ')).toMatch(/healing/i);
  });

  it('shrinks low-sample outliers below solid high-sample candidates', () => {
    const priors = makePriors({
      augments: [
        { id: 101, plays: 10, pickRate: 0.01, avgPlace: 2.0, top1Rate: 1.0 },
        { id: 102, plays: 400, pickRate: 0.2, avgPlace: 2.4, top1Rate: 0.35 },
        { id: 103, plays: 1000, pickRate: 0.3, avgPlace: 3.8, top1Rate: 0.1 },
        { id: 104, plays: 800, pickRate: 0.25, avgPlace: 3.6, top1Rate: 0.12 },
      ],
    });
    const ranked = scoreOffer(offer, makeCtx({ priors }));
    const flashy = ranked.find((o) => o.name === 'Heal Hater')!;
    const solid = ranked.find((o) => o.name === 'Plain Buff')!;
    expect(solid.score).toBeGreaterThan(flashy.score);
  });

  it('validates every option and never leaks win-rate fields', () => {
    const priors = makePriors({
      augments: [
        { id: 101, plays: 300, pickRate: 0.2, avgPlace: 3.0, top1Rate: 0.2, winInternal: 0.61 },
        { id: 102, plays: 300, pickRate: 0.25, avgPlace: 2.8, top1Rate: 0.24, winInternal: 0.48 },
      ],
    });
    const withUnknown = augmentOffer([
      { slot: 0, id: 101 },
      { slot: 1, id: 102 },
      { slot: 2, raw: 'Blurry Text' },
    ]);
    const ranked = scoreOffer(withUnknown, makeCtx({
      priors,
      intel: makeIntel({ healing: 0.6 }),
    }));
    expect(ranked).toHaveLength(3);
    for (const option of ranked) {
      expect(() => RankedOptionSchema.parse(option)).not.toThrow();
    }
    const json = JSON.stringify(ranked);
    expect(json).not.toContain('winInternal');
    expect(json).not.toContain('win_rate');
    expect(json).not.toContain('winRate');
  });

  it('treats unmatched slots as unrecognized C-tier options', () => {
    const ranked = scoreOffer(augmentOffer([{ slot: 2, raw: 'Garbled' }]), makeCtx());
    expect(ranked[0]).toMatchObject({
      slot: 2,
      name: 'Garbled',
      tier: 'C',
      score: 0,
      reasons: ['Unrecognized — trust your gut'],
    });
  });

  it('uses prior 0.5 with a reason when stats are missing', () => {
    const ranked = scoreOffer(offer, makeCtx());
    for (const option of ranked) {
      expect(option.reasons).toContain('No stats for this option');
      expect(option.badges).toContain('No data');
      expect(option.avgPlacement).toBeUndefined();
      expect(option.pickRatePct).toBeUndefined();
    }
  });

  it('exposes avgPlacement and pickRatePct from priors, rounded to 1dp', () => {
    const ranked = scoreOffer(offer, makeCtx({ priors: antihealPriors }));
    const healHater = ranked.find((o) => o.name === 'Heal Hater')!;
    expect(healHater.avgPlacement).toBe(3);
    expect(healHater.pickRatePct).toBe(20);
  });

  it('scores anvil items via coreItems then prismItems and badges counters', () => {
    const priors = makePriors({
      coreItems: [
        { id: 1004, plays: 500, pickRate: 0.12, avgPlace: 2.9, top1Rate: 0.2 },
        { id: 1006, plays: 500, pickRate: 0.15, avgPlace: 3.1, top1Rate: 0.18 },
      ],
      prismItems: [{ id: 1005, plays: 200, pickRate: 0.05, avgPlace: 3.0, top1Rate: 0.15 }],
    });
    const anvil: DetectedOffer = {
      kind: 'legendary-anvil',
      slots: [
        { slot: 0, rawText: 'Thornmail', matchedId: 1004, confidence: 0.9 },
        { slot: 1, rawText: 'Spirit Visage', matchedId: 1005, confidence: 0.9 },
      ],
      frames: 2,
      firstSeenAt: 0,
    };
    const ranked = scoreOffer(anvil, makeCtx({
      priors,
      intel: makeIntel({ adShare: 0.6, apShare: 0.2 }),
    }));
    const thornmail = ranked.find((o) => o.name === 'Thornmail')!;
    const visage = ranked.find((o) => o.name === 'Spirit Visage')!;
    expect(thornmail.badges).toContain('Counters AD');
    expect(thornmail.avgPlacement).toBe(2.9);
    expect(visage.avgPlacement).toBe(3);
    expect(visage.badges).not.toContain('Counters AD');
  });

  it('preserves slot indices and sorts by descending score', () => {
    const ranked = scoreOffer(offer, makeCtx({
      priors: antihealPriors,
      intel: makeIntel({ healing: 0.6 }),
    }));
    expect(ranked.map((o) => o.slot).sort()).toEqual([0, 1]);
    expect(ranked[0]!.score).toBeGreaterThanOrEqual(ranked[1]!.score);
  });
});
