import { describe, expect, it } from 'vitest';
import { RankedOptionSchema, type DetectedOffer } from '@arena-brain/shared';
import { scoreOffer, tierFromScore } from '../../src/engine/scoring.js';
import type { EngineContext } from '../../src/engine/rules.js';
import { makeCatalogs, makeIntel, makeItem, makePlayer, makePriors, makeResolvedPick } from './fixtures.js';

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
      reasons: [`Read "Garbled" but it's not in the catalog — judge this one yourself`],
    });
  });

  it('flags illegible unmatched slots as pending a re-scan', () => {
    const ranked = scoreOffer(augmentOffer([{ slot: 2, raw: '7' }]), makeCtx());
    expect(ranked[0]).toMatchObject({
      slot: 2,
      name: '(unreadable)',
      tier: 'C',
      score: 0,
      reasons: ['Could not read this card yet — rescanning'],
    });
  });

  it('boosts tank-tagged options and says why once the build reads unkillable', () => {
    const tanky = augmentOffer([
      { slot: 0, id: 107 }, // Null Orb — mr
      { slot: 1, id: 102 }, // Plain Buff — untagged
    ]);
    const me = {
      riotId: 'Me#TST',
      championId: 86,
      level: 8,
      isBot: false,
      isDead: false,
      respawnTimer: 0,
      items: [
        { itemId: 1004, slot: 0, count: 1, price: 0 }, // Thornmail
        { itemId: 1005, slot: 1, count: 1, price: 0 }, // Spirit Visage
      ],
      scores: { kills: 0, deaths: 0, assists: 0, creepScore: 0, wardScore: 0 },
      isSelf: true,
      championName: 'Garen',
      team: 'T1',
    };
    const ranked = scoreOffer(tanky, makeCtx({ me }));
    expect(ranked[0]!.name).toBe('Null Orb');
    expect(ranked[0]!.reasons).toContain('Fits your unkillable build');
  });

  it('surfaces a meta-pick reason when the champion priors rank the option top-of-group', () => {
    const fillers = Array.from({ length: 6 }, (_, i) => ({
      id: 900 + i,
      plays: 300,
      pickRate: 0.1,
      avgPlace: 4.0,
      top1Rate: 0.08,
    }));
    const priors = makePriors({
      augments: [
        { id: 101, plays: 400, pickRate: 0.3, avgPlace: 2.2, top1Rate: 0.4 },
        { id: 102, plays: 300, pickRate: 0.1, avgPlace: 4.2, top1Rate: 0.07 },
        ...fillers,
      ],
    });
    const ranked = scoreOffer(offer, makeCtx({ priors }));
    const top = ranked.find((o) => o.name === 'Heal Hater')!;
    const bottom = ranked.find((o) => o.name === 'Plain Buff')!;
    expect(top.reasons).toContain('Meta pick for your champion');
    expect(bottom.reasons).not.toContain('Meta pick for your champion');
  });

  it('boosts an item that completes a meta core build', () => {
    const anvil: DetectedOffer = {
      kind: 'legendary-anvil',
      slots: [
        { slot: 0, rawText: 'Deathcap', matchedId: 1001, matchedName: 'Deathcap', confidence: 0.95 },
        { slot: 1, rawText: 'Infinity Edge', matchedId: 1002, matchedName: 'Infinity Edge', confidence: 0.95 },
      ],
      frames: 2,
      firstSeenAt: 0,
    };
    const me = {
      riotId: 'Me#TST',
      championId: 86,
      level: 9,
      isBot: false,
      isDead: false,
      respawnTimer: 0,
      items: [
        { itemId: 1003, slot: 0, count: 1, price: 0 }, // Phantom Dancer
        { itemId: 1006, slot: 1, count: 1, price: 0 }, // BotRK
      ],
      scores: { kills: 0, deaths: 0, assists: 0, creepScore: 0, wardScore: 0 },
      isSelf: true,
      championName: 'Garen',
      team: 'T1',
    };
    const priors = makePriors({
      coreCombos: [{ ids: [1002, 1003, 1006], plays: 400, avgPlace: 2.2, top1Rate: 0.3 }],
    });
    const ranked = scoreOffer(anvil, makeCtx({ me, priors }));
    const ie = ranked.find((o) => o.name === 'Infinity Edge')!;
    expect(ie.reasons).toContain('Completes your meta core build');
    expect(ranked[0]!.name).toBe('Infinity Edge');
  });

  it('names the anchor pick on options that continue the build', () => {
    const burnOffer = augmentOffer([
      { slot: 0, id: 110 }, // Wild Fire — burn
      { slot: 1, id: 102 }, // Plain Buff — untagged
    ]);
    const ranked = scoreOffer(
      burnOffer,
      makeCtx({ pickHistory: { picks: [makeResolvedPick()] } }),
    );
    const wildFire = ranked.find((o) => o.name === 'Wild Fire')!;
    expect(ranked[0]!.name).toBe('Wild Fire');
    expect(wildFire.reasons[0]).toBe('Builds on Firebrand (R4 pick)');
  });

  it('an unresolved candidate set uses themed wording, never a name', () => {
    const unresolved = makeResolvedPick({
      candidates: [
        { id: 108, name: 'Firebrand' },
        { id: 101, name: 'Heal Hater' },
      ],
      certainty: 0.5,
    });
    delete (unresolved as { resolvedId?: number }).resolvedId;
    delete (unresolved as { resolvedName?: string }).resolvedName;
    unresolved.resolvedVia = 'unresolved';
    // two picks worth of candidate evidence clears the burn threshold (0.5 each)
    const ranked = scoreOffer(
      augmentOffer([{ slot: 0, id: 110 }, { slot: 1, id: 102 }]),
      makeCtx({ pickHistory: { picks: [unresolved, { ...unresolved, seq: 1 }] } }),
    );
    const wildFire = ranked.find((o) => o.name === 'Wild Fire')!;
    expect(wildFire.reasons[0]).toBe('Continues your burn build');
    expect(wildFire.reasons.join(' ')).not.toContain('Firebrand (');
  });

  it('a lobby aggregate still outranks a pick-history reason', () => {
    const ranked = scoreOffer(
      augmentOffer([{ slot: 0, id: 101 }]), // Heal Hater — antiheal
      makeCtx({
        intel: makeIntel({ healing: 0.6 }),
        pickHistory: {
          picks: [
            makeResolvedPick({
              candidates: [{ id: 101, name: 'Heal Hater' }],
              resolvedId: 101,
              resolvedName: 'Heal Hater',
            }),
          ],
        },
      }),
    );
    // priority 3 (healing aggregate) must beat priority 2 (pick history)...
    expect(ranked[0]!.reasons[0]).toMatch(/healing/i);
  });

  it('names the anchor on options continuing a drain pick line', () => {
    const drainPick = makeResolvedPick({
      candidates: [{ id: 112, name: 'Vampiric Rune' }],
      resolvedId: 112,
      resolvedName: 'Vampiric Rune',
    });
    const ranked = scoreOffer(
      augmentOffer([{ slot: 0, id: 115 }, { slot: 1, id: 102 }]), // Blood Pact (sustain) vs Plain Buff
      makeCtx({ pickHistory: { picks: [drainPick] } }),
    );
    const bloodPact = ranked.find((o) => o.name === 'Blood Pact')!;
    expect(ranked[0]!.name).toBe('Blood Pact');
    expect(bloodPact.reasons[0]).toBe('Builds on Vampiric Rune (R4 pick)');
  });

  it('the merged avoid rule fires from items alone', () => {
    const me = makePlayer({
      championName: 'Ahri',
      championId: 103,
      team: 'T1',
      isSelf: true,
      items: [makeItem(1001, 0), makeItem(1001, 1)], // 2x Deathcap — SpellDamage
    });
    const ranked = scoreOffer(
      augmentOffer([{ slot: 0, id: 111 }, { slot: 1, id: 102 }]), // Deadly Precision (crit) vs Plain Buff
      makeCtx({ me }),
    );
    const crit = ranked.find((o) => o.name === 'Deadly Precision')!;
    const plain = ranked.find((o) => o.name === 'Plain Buff')!;
    expect(plain.score).toBeGreaterThan(crit.score);
    expect(crit.reasons).toContain('Splits stats against your AP build');
  });

  it('penalizes options that split against committed augment picks', () => {
    // two resolved ap-tagged picks (0.9 weight each) clear the 1.5 split threshold
    const apPicks = {
      picks: [
        makeResolvedPick(),
        makeResolvedPick({ seq: 1, round: 7 }),
      ],
    };
    const ranked = scoreOffer(
      augmentOffer([{ slot: 0, id: 111 }, { slot: 1, id: 102 }]), // Deadly Precision (crit) vs Plain Buff
      makeCtx({ pickHistory: apPicks }),
    );
    const crit = ranked.find((o) => o.name === 'Deadly Precision')!;
    const plain = ranked.find((o) => o.name === 'Plain Buff')!;
    expect(plain.score).toBeGreaterThan(crit.score);
  });

  it('a plain AD pick never fires the crit theme', () => {
    const adPick = makeResolvedPick({
      candidates: [{ id: 117, name: 'Blunt Edge' }],
      resolvedId: 117,
      resolvedName: 'Blunt Edge',
    });
    const ranked = scoreOffer(
      augmentOffer([{ slot: 0, id: 111 }, { slot: 1, id: 102 }]), // Deadly Precision (crit) vs Plain Buff
      makeCtx({ pickHistory: { picks: [adPick] } }),
    );
    const crit = ranked.find((o) => o.name === 'Deadly Precision')!;
    expect(crit.reasons.join(' ')).not.toContain('crit build');
    expect(crit.reasons.join(' ')).not.toContain('Blunt Edge');
  });

  it('sustain picks feed the drain theme, never the unkillable theme', () => {
    const sustainPick = (seq: number) =>
      makeResolvedPick({
        seq,
        candidates: [{ id: 112, name: 'Vampiric Rune' }],
        resolvedId: 112,
        resolvedName: 'Vampiric Rune',
      });
    const ranked = scoreOffer(
      augmentOffer([{ slot: 0, id: 107 }, { slot: 1, id: 115 }]), // Null Orb (mr) vs Blood Pact (sustain)
      makeCtx({ pickHistory: { picks: [sustainPick(0), sustainPick(1)] } }),
    );
    const nullOrb = ranked.find((o) => o.name === 'Null Orb')!;
    const bloodPact = ranked.find((o) => o.name === 'Blood Pact')!;
    expect(bloodPact.reasons[0]).toBe('Builds on Vampiric Rune (R4 pick)');
    expect(nullOrb.reasons.join(' ')).not.toContain('unkillable');
  });

  it('item and pick avoid evidence stack against a split-stat card', () => {
    const me = makePlayer({
      championName: 'Ahri',
      championId: 103,
      team: 'T1',
      isSelf: true,
      items: [makeItem(1001, 0), makeItem(1001, 1)], // 2x Deathcap
    });
    const apPicks = { picks: [makeResolvedPick(), makeResolvedPick({ seq: 1 })] }; // Firebrand [burn, ap] x2
    const offerBoth = augmentOffer([{ slot: 0, id: 111 }, { slot: 1, id: 102 }]);
    const itemsOnly = scoreOffer(offerBoth, makeCtx({ me }));
    const stacked = scoreOffer(offerBoth, makeCtx({ me, pickHistory: apPicks }));
    const critItemsOnly = itemsOnly.find((o) => o.name === 'Deadly Precision')!;
    const critStacked = stacked.find((o) => o.name === 'Deadly Precision')!;
    expect(critStacked.score).toBeLessThan(critItemsOnly.score);
  });

  it('hybrid inventories keep both own-build boosts (ap + on-hit)', () => {
    const me = makePlayer({
      championName: 'KogMaw',
      championId: 96,
      team: 'T1',
      isSelf: true,
      items: [makeItem(1015, 0), makeItem(1015, 1)], // 2x Nashor's — AttackSpeed + SpellDamage
    });
    const ranked = scoreOffer(
      augmentOffer([{ slot: 0, id: 116 }, { slot: 1, id: 102 }]), // Typhoon (onhit) vs Plain Buff
      makeCtx({ me }),
    );
    const typhoon = ranked.find((o) => o.name === 'Typhoon')!;
    expect(ranked[0]!.name).toBe('Typhoon');
    expect(typhoon.reasons).toContain('Synergizes with your on-hit build');
  });

  describe('stat-anvil marginal value from live stats', () => {
    function shardOffer(ids: number[]): DetectedOffer {
      return {
        kind: 'stat-anvil',
        slots: ids.map((id, i) => ({ slot: i, rawText: `shard-${id}`, matchedId: id, confidence: 0.9 })),
        frames: 2,
        firstSeenAt: 0,
      };
    }
    const ahri = catalogs.champions.find((c) => c.name === 'Ahri')!;

    it('penalizes an off-scaling damage shard for the champion', () => {
      // AD Shard vs Two Random Shards on an AP kit
      const ranked = scoreOffer(
        shardOffer([9_000_001, 9_000_010]),
        makeCtx({ champProfile: { ...ahri, damageType: 'AP' } }),
      );
      const ad = ranked.find((o) => o.name === 'Attack Damage Shard')!;
      const random = ranked.find((o) => o.name === 'Two Random Shards')!;
      expect(ad.score).toBeLessThan(random.score);
      expect(ad.reasons).toContain("AD doesn't scale Ahri's kit");
    });

    it('penalizes attack speed near the cap', () => {
      const ranked = scoreOffer(
        shardOffer([9_000_003, 9_000_010]),
        makeCtx({ myStats: { attackSpeed: 2.2 } }),
      );
      const as = ranked.find((o) => o.name === 'Attack Speed Shard')!;
      expect(as.reasons.join(' ')).toMatch(/near the 2\.5 cap/);
      expect(as.score).toBeLessThan(50);
    });

    it('boosts resist shards for an under-threshold tank build with real numbers', () => {
      const me = makePlayer({
        championName: 'Garen',
        championId: 86,
        team: 'T1',
        isSelf: true,
        items: [makeItem(1004, 0), makeItem(1005, 1)], // committed tank
      });
      const ranked = scoreOffer(
        shardOffer([9_000_004, 9_000_010]),
        makeCtx({ me, myStats: { armor: 90, magicResist: 60 } }),
      );
      const armor = ranked.find((o) => o.name === 'Armor Shard')!;
      expect(ranked[0]!.name).toBe('Armor Shard');
      expect(armor.reasons.join(' ')).toContain('90/60');
    });

    it('flags saturated resists as diminishing', () => {
      const ranked = scoreOffer(
        shardOffer([9_000_004, 9_000_006]),
        makeCtx({ myStats: { armor: 170, magicResist: 140 } }),
      );
      const armor = ranked.find((o) => o.name === 'Armor Shard')!;
      expect(armor.reasons.join(' ')).toMatch(/diminishing/i);
      const health = ranked.find((o) => o.name === 'Health Shard')!;
      expect(health.score).toBeGreaterThan(armor.score);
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
