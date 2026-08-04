import { describe, expect, it } from 'vitest';
import { deriveRoster } from '../../src/engine/roster.js';
import { computeEnemyIntel } from '../../src/engine/compProfile.js';
import { makeCatalogs, makeGameState, makePlayer } from './fixtures.js';

/**
 * Ground truth from real CHERRY recordings: ALL 18 players share one team
 * string ("ORDER"). Identity stays exact; only subteam grouping is unknowable.
 * These tests pin that identity rules keep working in the one-team reality and
 * that the LCU-known duo is excluded from the enemy pool.
 */

function realityLobby() {
  // 6 players, all "ORDER" — the shape real games actually report.
  const me = makePlayer({ championName: 'Ahri', championId: 103, team: 'ORDER', isSelf: true });
  const duo = makePlayer({ championName: 'Soraka', championId: 16, team: 'ORDER' });
  const e1 = makePlayer({ championName: 'Darius', championId: 122, team: 'ORDER' });
  const e2 = makePlayer({ championName: 'Garen', championId: 86, team: 'ORDER' });
  const e3 = makePlayer({ championName: 'Jax', championId: 24, team: 'ORDER' });
  const e4 = makePlayer({ championName: 'Vi', championId: 254, team: 'ORDER' });
  return { me, duo, gs: makeGameState([me, duo, e1, e2, e3, e4]) };
}

describe('deriveRoster', () => {
  it('one-team lobby without duo: identity kept, grouping unknown, partner counted enemy', () => {
    const { gs } = realityLobby();
    const roster = deriveRoster(gs);
    expect(roster.groupingKnown).toBe(false);
    expect(roster.teammates).toHaveLength(0);
    // Everyone but self is an enemy — including, regrettably, the unknown duo.
    expect(roster.enemies).toHaveLength(5);
  });

  it('one-team lobby WITH the LCU duo: partner excluded from enemies', () => {
    const { gs } = realityLobby();
    const roster = deriveRoster(gs, 16);
    expect(roster.groupingKnown).toBe(false);
    expect(roster.teammates.map((t) => t.championName)).toEqual(['Soraka']);
    expect(roster.enemies).toHaveLength(4);
    expect(roster.enemies.some((e) => e.championName === 'Soraka')).toBe(false);
  });

  it('multi-team lobby: teammates come from the team key, duo param not needed', () => {
    const me = makePlayer({ championName: 'Ahri', championId: 103, team: 'T1', isSelf: true });
    const ally = makePlayer({ championName: 'Soraka', championId: 16, team: 'T1' });
    const e1 = makePlayer({ championName: 'Darius', championId: 122, team: 'T2' });
    const e2 = makePlayer({ championName: 'Garen', championId: 86, team: 'T3' });
    const roster = deriveRoster(makeGameState([me, ally, e1, e2]));
    expect(roster.groupingKnown).toBe(true);
    expect(roster.teammates.map((t) => t.championName)).toEqual(['Soraka']);
    expect(roster.enemies).toHaveLength(2);
  });

  it('the duo champion id never matches self', () => {
    const { gs } = realityLobby();
    // Pathological: LCU reported MY champion id as the duo — must not vanish self.
    const roster = deriveRoster(gs, 103);
    expect(roster.teammates).toHaveLength(0);
    expect(roster.enemies).toHaveLength(5);
  });
});

describe('computeEnemyIntel with duo exclusion', () => {
  it('excludes the duo healer from the healing profile', () => {
    const { gs } = realityLobby();
    const catalogs = makeCatalogs();
    const withoutDuo = computeEnemyIntel(gs, catalogs);
    const withDuo = computeEnemyIntel(gs, catalogs, 16);
    // Soraka (heal 0.9) polluted the enemy pool before; removing her must
    // lower the healing estimate.
    expect(withDuo.overall.healing).toBeLessThan(withoutDuo.overall.healing);
  });

  it('one-team lobby still collapses TeamThreat into the unknown bucket', () => {
    const { gs } = realityLobby();
    const intel = computeEnemyIntel(gs, makeCatalogs(), 16);
    expect(intel.teams).toHaveLength(1);
    expect(intel.teams[0]?.teamKey).toBe('unknown');
  });
});
