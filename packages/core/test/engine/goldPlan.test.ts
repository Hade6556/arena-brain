import { describe, expect, it } from 'vitest';
import { GoldPlanSchema } from '@arena-brain/shared';
import { buildGoldPlan } from '../../src/engine/goldPlan.js';
import type { EngineContext } from '../../src/engine/rules.js';
import { makeCatalogs, makeItem, makePlayer, makePriors } from './fixtures.js';

const catalogs = makeCatalogs();

const priors = makePriors({
  coreItems: [
    { id: 1001, plays: 900, pickRate: 0.3, avgPlace: 2.7, top1Rate: 0.3 },
    { id: 1004, plays: 700, pickRate: 0.2, avgPlace: 2.9, top1Rate: 0.2 },
  ],
  starterItems: [{ id: 1007, plays: 1200, pickRate: 0.5, avgPlace: 3.1, top1Rate: 0.22 }],
});

function makeCtx(overrides: Partial<EngineContext> = {}): EngineContext {
  return {
    intel: null,
    priors,
    catalogs,
    round: 5,
    gold: 0,
    ...overrides,
  };
}

describe('buildGoldPlan', () => {
  it('round 1: recommends the top starter item', () => {
    const plan = buildGoldPlan(makeCtx({ round: 1, gold: 500 }));
    expect(plan.primary.title).toMatch(/starter/i);
    expect(plan.primary.detail).toContain('Dorans Blade');
    expect(plan.primary.detail).toContain('500g');
  });

  it('round 8: crafting advisory with three options', () => {
    const plan = buildGoldPlan(makeCtx({ round: 8, gold: 1000 }));
    expect(plan.primary.title).toMatch(/5th augment/i);
    expect(plan.alternatives).toHaveLength(2);
    expect(plan.alternatives[0]!.title).toMatch(/remove/i);
    expect(plan.alternatives[1]!.title).toMatch(/prismatic stat anvil/i);
  });

  it('gold 2499 rolls a legendary anvil, gold 2500 buys direct', () => {
    const anvil = buildGoldPlan(makeCtx({ round: 4, gold: 2499 }));
    expect(anvil.primary.title).toMatch(/legendary anvil/i);
    expect(anvil.primary.reasons.join(' ')).toMatch(/reroll/i);

    const direct = buildGoldPlan(makeCtx({ round: 4, gold: 2500 }));
    expect(direct.primary.title).toMatch(/directly/i);
    expect(direct.primary.reasons.join(' ')).toContain('guaranteed exact item');
    expect(direct.primary.detail).toContain('Deathcap');
  });

  it('direct legendary skips items I already own', () => {
    const me = makePlayer({ championName: 'Garen', championId: 86, team: '1', isSelf: true, items: [makeItem(1001)] });
    const plan = buildGoldPlan(makeCtx({ round: 4, gold: 2500, me }));
    expect(plan.primary.detail).toContain('Thornmail');
  });

  it('gold 749 buys a juice, gold 750 rolls a stat anvil', () => {
    const juice = buildGoldPlan(makeCtx({ round: 4, gold: 749, myStats: { attackDamage: 220, abilityPower: 40 } }));
    expect(juice.primary.title).toMatch(/juice/i);
    expect(juice.primary.detail).toContain('AD');
    expect(juice.primary.reasons.join(' ')).toMatch(/100%/);

    const anvil = buildGoldPlan(makeCtx({ round: 4, gold: 750 }));
    expect(anvil.primary.title).toMatch(/stat anvil/i);
    expect(anvil.primary.reasons.join(' ')).toMatch(/non-rerollable/i);
  });

  it('juice flavor follows the stronger of my AD/AP stats', () => {
    const ap = buildGoldPlan(makeCtx({ round: 4, gold: 600, myStats: { attackDamage: 80, abilityPower: 300 } }));
    expect(ap.primary.detail).toContain('AP');
  });

  it('low gold holds, projection mentions the next income round', () => {
    const plan = buildGoldPlan(makeCtx({ round: 5, gold: 100 }));
    expect(plan.primary.title).toMatch(/hold/i);
    expect(plan.primary.detail).toContain('R6');
    expect(plan.projection[0]).toContain('R6 income +2500');
  });

  it('gold >= 4000 from round 6 makes prismatic the primary', () => {
    const plan = buildGoldPlan(makeCtx({ round: 6, gold: 4000 }));
    expect(plan.primary.title).toMatch(/prismatic anvil/i);
  });

  it('near-prismatic gold from round 6 surfaces save-for-prismatic as an alternative', () => {
    const plan = buildGoldPlan(makeCtx({ round: 6, gold: 2600 }));
    expect(plan.primary.title).toMatch(/directly/i);
    expect(plan.alternatives.map((a) => a.title).join(' ')).toMatch(/save for a prismatic/i);
  });

  it('always produces a schema-valid plan with projection lines', () => {
    for (const gold of [0, 400, 600, 800, 2300, 2600, 5000]) {
      for (const round of [1, 2, 5, 8, 12, null]) {
        const plan = buildGoldPlan(makeCtx({ round, gold }));
        expect(() => GoldPlanSchema.parse(plan)).not.toThrow();
        expect(plan.projection.length).toBeGreaterThan(0);
      }
    }
  });
});
