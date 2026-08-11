import { describe, expect, it } from 'vitest';
import type { Catalogs, ChampionBaseline, DetectedOffer } from '@arena-brain/shared';
import type { EngineContext } from '../../src/engine/rules.js';
import { scoreOffer } from '../../src/engine/scoring.js';
import { deriveRoster } from '../../src/engine/roster.js';
import { makeGameState, makePlayer } from './fixtures.js';

/** Champion profiles WITH the derived kit fields the counter rules read. */
function profiledChampion(
  championId: number,
  name: string,
  extra: Partial<ChampionBaseline>,
): ChampionBaseline {
  return {
    championId,
    ddragonId: name,
    name,
    searchName: name.toLowerCase(),
    ap: 0.3,
    ad: 0.3,
    tank: 0.3,
    heal: 0.2,
    cc: 0.2,
    ...extra,
  };
}

function catalogsWithProfiles(): Catalogs {
  return {
    patch: '26.9',
    augments: [
      { id: 201, apiName: 'TankUp', name: 'Tank Up', searchName: 'tank up', rarity: 'gold', tags: ['armor', 'health'] },
      { id: 202, apiName: 'GlassBlade', name: 'Glass Blade', searchName: 'glass blade', rarity: 'gold', tags: ['ad'] },
      { id: 203, apiName: 'LeechCut', name: 'Leech Cut', searchName: 'leech cut', rarity: 'gold', tags: ['antiheal'] },
      { id: 204, apiName: 'BulwarkShield', name: 'Bulwark Shield', searchName: 'bulwark shield', rarity: 'gold', tags: ['shield', 'health'] },
      { id: 205, apiName: 'EmberDot', name: 'Ember Dot', searchName: 'ember dot', rarity: 'gold', tags: ['dot', 'burn'] },
      { id: 206, apiName: 'PlainStone', name: 'Plain Stone', searchName: 'plain stone', rarity: 'gold', tags: [] },
    ],
    items: [],
    champions: [
      profiledChampion(1, 'DiverA', { engage: 'diver' }),
      profiledChampion(2, 'DiverB', { engage: 'assassin' }),
      profiledChampion(3, 'DiverC', { engage: 'diver' }),
      profiledChampion(4, 'PokeMage', { engage: 'poke' }),
      profiledChampion(5, 'Healer1', { hasSustainVamp: true }),
      profiledChampion(6, 'Healer2', { hasHeal: true }),
      profiledChampion(7, 'Healer3', { hasSustainVamp: true }),
      profiledChampion(8, 'Healer4', { hasHeal: true }),
      profiledChampion(9, 'TrueDmgA', { hasTrueDamage: true }),
      profiledChampion(10, 'TrueDmgB', { hasTrueDamage: true }),
      profiledChampion(11, 'InvulnA', { hasInvuln: true }),
      profiledChampion(12, 'InvulnB', { hasInvuln: true }),
      profiledChampion(13, 'ExecA', { hasExecute: true }),
      profiledChampion(14, 'ExecB', { hasExecute: true }),
      profiledChampion(103, 'Me', {}),
    ],
  };
}

function offer(): DetectedOffer {
  return {
    kind: 'augment',
    frames: 3,
    firstSeenAt: 0,
    slots: [
      { slot: 0, rawText: 'Tank Up', matchedId: 201, matchedName: 'Tank Up', confidence: 0.95 },
      { slot: 1, rawText: 'Glass Blade', matchedId: 202, matchedName: 'Glass Blade', confidence: 0.95 },
      { slot: 2, rawText: 'Leech Cut', matchedId: 203, matchedName: 'Leech Cut', confidence: 0.95 },
    ],
  };
}

function ctxWithEnemies(enemyIds: number[], kills: number[] = []): EngineContext {
  const me = makePlayer({ championName: 'Me', championId: 103, team: 'ORDER', isSelf: true });
  const enemies = enemyIds.map((id, i) =>
    makePlayer({
      championName: `Champ${id}`,
      championId: id,
      team: 'ORDER',
      scores: { kills: kills[i] ?? 0, deaths: 0, assists: 0, creepScore: 0, wardScore: 0 },
    }),
  );
  const gs = makeGameState([me, ...enemies]);
  return {
    intel: null,
    me,
    priors: null,
    catalogs: catalogsWithProfiles(),
    round: 5,
    roster: deriveRoster(gs),
  };
}

describe('counter rules against specific enemies', () => {
  it('three dive threats boost survivability and NAME the top killer', () => {
    const ctx = ctxWithEnemies([1, 2, 3, 4], [2, 7, 1, 0]);
    const options = scoreOffer(offer(), ctx);
    const tankUp = options.find((o) => o.name === 'Tank Up');
    expect(tankUp).toBeDefined();
    // Champ2 (assassin, 7 kills) is the most threatening matching enemy.
    expect(tankUp?.reasons[0]).toContain('Champ2');
    expect(tankUp?.reasons[0]).toMatch(/dive/i);
    // The counter reason outranks everything else at reasons[0].
    const glass = options.find((o) => o.name === 'Glass Blade');
    expect(glass?.reasons[0]).not.toMatch(/dive/i);
  });

  it('two dive threats are below the threshold — rule does not fire', () => {
    const ctx = ctxWithEnemies([1, 2, 4]);
    const options = scoreOffer(offer(), ctx);
    const tankUp = options.find((o) => o.name === 'Tank Up');
    expect(tankUp?.reasons.join(' ')).not.toMatch(/dive/i);
  });

  it('a sustain-heavy pool boosts antiheal via identity even with intel null', () => {
    const ctx = ctxWithEnemies([5, 6, 7, 8]);
    const options = scoreOffer(offer(), ctx);
    expect(options[0]?.name).toBe('Leech Cut');
    expect(options[0]?.reasons[0]).toMatch(/sustain|healing/i);
  });

  it('fires once per offer, not once per matching enemy', () => {
    const ctx = ctxWithEnemies([5, 6, 7, 8]);
    const options = scoreOffer(offer(), ctx);
    const leech = options.find((o) => o.name === 'Leech Cut');
    const sustainReasons = leech?.reasons.filter((r) => /sustain|healing/i.test(r)) ?? [];
    expect(sustainReasons).toHaveLength(1);
  });

  function kitOffer(): DetectedOffer {
    return {
      kind: 'augment',
      frames: 3,
      firstSeenAt: 0,
      slots: [
        { slot: 0, rawText: 'Tank Up', matchedId: 201, matchedName: 'Tank Up', confidence: 0.95 },
        { slot: 1, rawText: 'Bulwark Shield', matchedId: 204, matchedName: 'Bulwark Shield', confidence: 0.95 },
        { slot: 2, rawText: 'Ember Dot', matchedId: 205, matchedName: 'Ember Dot', confidence: 0.95 },
      ],
    };
  }

  it('two true-damage enemies favor HP/shields over resist stacking', () => {
    const ctx = ctxWithEnemies([9, 10, 4], [3, 1, 0]);
    const options = scoreOffer(kitOffer(), ctx);
    const bulwark = options.find((o) => o.name === 'Bulwark Shield')!;
    const tankUp = options.find((o) => o.name === 'Tank Up')!;
    // Bulwark (shield+health) gets pure boost; Tank Up's armor eats the penalty
    expect(bulwark.score).toBeGreaterThan(tankUp.score);
    // topThreatName reports the LIVE player name of the top-kill threat (id 9)
    expect(bulwark.reasons[0]).toContain('Champ9');
    expect(bulwark.reasons[0]).toMatch(/true damage/i);
  });

  it('two invuln enemies boost sustained-damage tags with a named threat', () => {
    const ctx = ctxWithEnemies([11, 12, 4], [0, 5, 0]);
    const options = scoreOffer(kitOffer(), ctx);
    const ember = options.find((o) => o.name === 'Ember Dot')!;
    // id 12 has the kills — its live player name is what the reason carries
    expect(ember.reasons[0]).toContain('Champ12');
    expect(ember.reasons[0]).toMatch(/untargetable|burst/i);
  });

  it('two execute enemies boost shields, one does not fire the rule', () => {
    const two = scoreOffer(kitOffer(), ctxWithEnemies([13, 14, 4]));
    const bulwark = two.find((o) => o.name === 'Bulwark Shield')!;
    expect(bulwark.reasons[0]).toMatch(/execute/i);

    const one = scoreOffer(kitOffer(), ctxWithEnemies([13, 4]));
    expect(one.flatMap((o) => o.reasons).join(' ')).not.toMatch(/execute/i);
  });

  it('absent roster leaves counter rules silent (legacy behaviour)', () => {
    const ctx = ctxWithEnemies([1, 2, 3]);
    delete ctx.roster;
    const options = scoreOffer(offer(), ctx);
    for (const o of options) {
      expect(o.reasons.join(' ')).not.toMatch(/dive|sustain/i);
    }
  });
});
