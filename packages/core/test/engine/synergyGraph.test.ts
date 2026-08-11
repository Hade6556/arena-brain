import { describe, expect, it } from 'vitest';
import type { Catalogs, DetectedOffer, PickRecord } from '@arena-brain/shared';
import { synergyVerdict } from '../../src/engine/synergyGraph.js';
import { scoreOffer } from '../../src/engine/scoring.js';
import type { EngineContext } from '../../src/engine/rules.js';
import { makePlayer, makeResolvedPick } from './fixtures.js';

/*
 * The combos here are the real Arena lines the capability graph exists to
 * express — Vulnerability makes damage-over-time crit, Firebrand IS the
 * damage-over-time, Twice Thrice re-procs on-hit effects and is inert without
 * any. Tag overlap alone cannot tell these apart from two unrelated burn
 * augments, which is the whole point.
 */
function catalogs(): Catalogs {
  return {
    patch: '26.9',
    augments: [
      {
        id: 1, apiName: 'Firebrand', name: 'Firebrand', searchName: 'firebrand',
        rarity: 'gold', tags: ['burn', 'dot'],
        capabilities: {
          provides: ['dot-source', 'onhit-effect'],
          wants: ['dot-crits', 'attack-frequency'],
          deadWithout: [],
        },
      },
      {
        id: 2, apiName: 'Vulnerability', name: 'Vulnerability', searchName: 'vulnerability',
        rarity: 'gold', tags: ['crit', 'dot'],
        capabilities: {
          provides: ['dot-crits', 'crit-chance'],
          wants: ['dot-source'],
          deadWithout: [],
        },
      },
      {
        id: 3, apiName: 'TwiceThrice', name: 'Twice Thrice', searchName: 'twice thrice',
        rarity: 'gold', tags: ['onhit'],
        capabilities: { provides: ['onhit-retrigger'], wants: [], deadWithout: ['onhit-effect'] },
      },
      {
        id: 4, apiName: 'PlainStats', name: 'Plain Stats', searchName: 'plain stats',
        rarity: 'gold', tags: [],
        capabilities: { provides: ['ad-source'], wants: [], deadWithout: [] },
      },
      {
        id: 5, apiName: 'Uncurated', name: 'Uncurated', searchName: 'uncurated',
        rarity: 'gold', tags: [],
      },
    ],
    items: [],
    champions: [],
  };
}

const CAT = catalogs();

function ctx(picks: PickRecord[] = []): EngineContext {
  return {
    intel: null,
    priors: null,
    catalogs: CAT,
    round: 5,
    ...(picks.length > 0 ? { pickHistory: { picks } } : {}),
  };
}

const owning = (id: number, name: string, round = 4): PickRecord =>
  makeResolvedPick({
    candidates: [{ id, name }],
    resolvedId: id,
    resolvedName: name,
    resolvedVia: 'tray',
    certainty: 1,
    round,
  });

describe('synergyVerdict', () => {
  it('is silent with nothing owned', () => {
    expect(synergyVerdict(ctx(), 2)).toEqual({ boost: 0, penalty: 0, reasons: [] });
  });

  it('boosts an enabler that powers up an owned payload, naming the pick', () => {
    // own Firebrand (wants dot-crits) -> Vulnerability provides it
    const v = synergyVerdict(ctx([owning(1, 'Firebrand')]), 2);
    expect(v.boost).toBeGreaterThan(0);
    expect(v.penalty).toBe(0);
    expect(v.reasons[0]).toContain('Firebrand (R4)');
    expect(v.reasons[0]).toMatch(/damage-over-time crit/i);
  });

  it('boosts a payload when the build already holds its enabler', () => {
    // own Vulnerability (provides dot-crits) -> Firebrand wants it
    const v = synergyVerdict(ctx([owning(2, 'Vulnerability', 3)]), 1);
    expect(v.boost).toBeGreaterThan(0);
    expect(v.reasons.join(' ')).toContain('Vulnerability (R3)');
  });

  it('penalizes an augment that is inert without a piece you lack', () => {
    const v = synergyVerdict(ctx(), 3); // Twice Thrice, no on-hit owned
    expect(v.penalty).toBeGreaterThan(0);
    expect(v.reasons[0]).toMatch(/needs on-hit effects/i);
  });

  it('clears the dead-without penalty once the prerequisite is owned', () => {
    const v = synergyVerdict(ctx([owning(1, 'Firebrand')]), 3); // Firebrand provides onhit-effect
    expect(v.penalty).toBe(0);
  });

  it('stays neutral for plain stat sticks and uncurated augments', () => {
    expect(synergyVerdict(ctx([owning(1, 'Firebrand')]), 4).boost).toBe(0);
    expect(synergyVerdict(ctx([owning(1, 'Firebrand')]), 5)).toEqual({
      boost: 0, penalty: 0, reasons: [],
    });
  });

  it('ignores unresolved picks — a 1-in-3 guess is never quoted as fact', () => {
    const guess = makeResolvedPick({
      candidates: [{ id: 1, name: 'Firebrand' }, { id: 4, name: 'Plain Stats' }],
      resolvedVia: 'unresolved',
      certainty: 0.5,
    });
    delete (guess as { resolvedId?: number }).resolvedId;
    delete (guess as { resolvedName?: string }).resolvedName;
    expect(synergyVerdict(ctx([guess]), 2).boost).toBe(0);
  });
});

describe('synergy graph through scoreOffer', () => {
  const offer = (ids: number[]): DetectedOffer => ({
    kind: 'augment',
    slots: ids.map((id, i) => ({ slot: i, rawText: `s${i}`, matchedId: id, confidence: 0.95 })),
    frames: 3,
    firstSeenAt: 0,
  });

  it('ranks the combo piece above a statistically neutral alternative', () => {
    const ranked = scoreOffer(offer([2, 4]), ctx([owning(1, 'Firebrand')]));
    expect(ranked[0]!.name).toBe('Vulnerability');
    expect(ranked[0]!.reasons[0]).toContain('Firebrand');
  });

  it('sinks a trap pick below a plain stat stick', () => {
    const ranked = scoreOffer(offer([3, 4]), ctx());
    expect(ranked[0]!.name).toBe('Plain Stats');
    const trap = ranked.find((o) => o.name === 'Twice Thrice')!;
    expect(trap.reasons.join(' ')).toMatch(/needs on-hit/i);
    expect(trap.score).toBeLessThan(50);
  });

  it('the same trap becomes the top pick once its prerequisite is owned', () => {
    const ranked = scoreOffer(offer([3, 4]), ctx([owning(1, 'Firebrand')]));
    expect(ranked[0]!.name).toBe('Twice Thrice');
  });
});

/*
 * Cross-kind: the graph must join ITEMS, AUGMENTS and SHARDS. An item's on-hit
 * passive is the payload an augment's on-hit re-proc multiplies, a shard's
 * crit chance is what a crit-scaling item was waiting for, and an anvil offer
 * gets the same treatment an augment offer does.
 */
describe('cross-kind synergy (anvils, items, shards)', () => {
  const CROSS: Catalogs = {
    patch: '26.9',
    augments: [
      {
        id: 3, apiName: 'TwiceThrice', name: 'Twice Thrice', searchName: 'twice thrice',
        rarity: 'gold', tags: ['onhit'],
        capabilities: { provides: ['onhit-retrigger'], wants: [], deadWithout: ['onhit-effect'] },
      },
      {
        id: 6, apiName: 'JeweledGauntlet', name: 'Jeweled Gauntlet', searchName: 'jeweled gauntlet',
        rarity: 'prismatic', tags: ['crit', 'ap'],
        capabilities: { provides: ['ability-crits', 'crit-chance'], wants: ['crit-chance'], deadWithout: [] },
      },
    ],
    items: [
      {
        id: 100, name: "Nashor's Tooth", searchName: 'nashors tooth', gold: 2500, kind: 'legendary',
        tags: ['AttackSpeed', 'SpellDamage'],
        capabilities: { provides: ['onhit-effect', 'attack-frequency'], wants: ['onhit-retrigger'], deadWithout: [] },
      },
      {
        id: 101, name: 'Plain Cloak', searchName: 'plain cloak', gold: 2500, kind: 'legendary',
        tags: ['Armor'],
        capabilities: { provides: ['tank-stats'], wants: [], deadWithout: [] },
      },
    ],
    champions: [],
  };

  const holding = (...itemIds: number[]) => ({
    intel: null, priors: null, catalogs: CROSS, round: 8,
    me: makePlayer({
      championName: 'KogMaw', team: 'T1', isSelf: true,
      items: itemIds.map((itemId, slot) => ({ itemId, slot, count: 1, price: 0 })),
    }),
  }) as EngineContext;

  it('an owned ITEM satisfies an AUGMENT prerequisite', () => {
    // Twice Thrice is a trap with no on-hit source...
    expect(synergyVerdict(holding(101), 3).penalty).toBeGreaterThan(0);
    // ...but Nashor's Tooth supplies onhit-effect, so it is live
    const withNashors = synergyVerdict(holding(100), 3);
    expect(withNashors.penalty).toBe(0);
    expect(withNashors.boost).toBeGreaterThan(0);
    expect(withNashors.reasons[0]).toContain("Nashor's Tooth");
  });

  it('an ANVIL offer is scored by the graph, naming the augment it powers up', () => {
    // own Twice Thrice (onhit-retrigger); the anvil offers Nashor's (wants it)
    const ctxWithPick: EngineContext = {
      intel: null, priors: null, catalogs: CROSS, round: 8,
      pickHistory: {
        picks: [
          makeResolvedPick({
            candidates: [{ id: 3, name: 'Twice Thrice' }],
            resolvedId: 3, resolvedName: 'Twice Thrice', resolvedVia: 'tray', certainty: 1, round: 7,
          }),
        ],
      },
    };
    const anvil: DetectedOffer = {
      kind: 'legendary-anvil', frames: 3, firstSeenAt: 0,
      slots: [
        { slot: 0, rawText: 'Nashors', matchedId: 100, confidence: 0.95 },
        { slot: 1, rawText: 'Cloak', matchedId: 101, confidence: 0.95 },
      ],
    };
    const ranked = scoreOffer(anvil, ctxWithPick);
    expect(ranked[0]!.name).toBe("Nashor's Tooth");
    expect(ranked[0]!.reasons.join(' ')).toContain('Twice Thrice');
  });

  it('a STAT SHARD offer powers up a crit-scaling augment already owned', () => {
    const ctxWithGauntlet: EngineContext = {
      intel: null, priors: null, catalogs: CROSS, round: 6,
      pickHistory: {
        picks: [
          makeResolvedPick({
            candidates: [{ id: 6, name: 'Jeweled Gauntlet' }],
            resolvedId: 6, resolvedName: 'Jeweled Gauntlet', resolvedVia: 'tray', certainty: 1, round: 5,
          }),
        ],
      },
    };
    // Critical Shard (9_000_013) provides crit-chance, which the Gauntlet wants
    const v = synergyVerdict(ctxWithGauntlet, 9_000_013);
    expect(v.boost).toBeGreaterThan(0);
    expect(v.reasons[0]).toContain('Jeweled Gauntlet');

    // an Armor Shard has nothing the Gauntlet wants
    expect(synergyVerdict(ctxWithGauntlet, 9_000_004).boost).toBe(0);
  });

  it('the Attack Speed Shard does NOT satisfy an on-hit prerequisite', () => {
    // its `onhit` TAG means "helps on-hit builds", not "grants an on-hit effect"
    const ctxWithShard: EngineContext = {
      intel: null, priors: null, catalogs: CROSS, round: 6,
      pickHistory: {
        picks: [
          makeResolvedPick({
            kind: 'stat-anvil',
            candidates: [{ id: 9_000_003, name: 'Attack Speed Shard' }],
            resolvedId: 9_000_003, resolvedName: 'Attack Speed Shard',
            resolvedVia: 'stats', certainty: 0.85, round: 5,
          }),
        ],
      },
    };
    expect(synergyVerdict(ctxWithShard, 3).penalty).toBeGreaterThan(0);
  });
});
