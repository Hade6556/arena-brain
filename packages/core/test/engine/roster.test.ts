import { describe, expect, it } from 'vitest';
import { EMPTY_SUBTEAM_MAP, type SubteamMap } from '@arena-brain/shared';
import { deriveRoster } from '../../src/engine/roster.js';
import { computeEnemyIntel } from '../../src/engine/compProfile.js';
import { makeCatalogs, makeGameState, makePlayer } from './fixtures.js';

/**
 * The `team` string is a per-round SIDE assignment, not an identity. Between
 * rounds every player reports the same value; during combat the lobby splits
 * into two sides that each hold several trios. Grouping by it produced 8-11
 * "teammates" during every combat round and dropped half the lobby from the
 * enemy pool — these tests pin that it is never read again.
 */

function realityLobby() {
  // 6 players, all "ORDER" — the between-round shape.
  const me = makePlayer({ championName: 'Ahri', championId: 103, team: 'ORDER', isSelf: true });
  const duo = makePlayer({ championName: 'Soraka', championId: 16, team: 'ORDER' });
  const e1 = makePlayer({ championName: 'Darius', championId: 122, team: 'ORDER' });
  const e2 = makePlayer({ championName: 'Garen', championId: 86, team: 'ORDER' });
  const e3 = makePlayer({ championName: 'Jax', championId: 24, team: 'ORDER' });
  const e4 = makePlayer({ championName: 'Vi', championId: 254, team: 'ORDER' });
  return { me, duo, gs: makeGameState([me, duo, e1, e2, e3, e4]) };
}

/** The same six players mid-combat: sides split 3/3, cutting across trios. */
function splitLobby() {
  const me = makePlayer({ championName: 'Ahri', championId: 103, team: 'ORDER', isSelf: true });
  const duo = makePlayer({ championName: 'Soraka', championId: 16, team: 'CHAOS' });
  const e1 = makePlayer({ championName: 'Darius', championId: 122, team: 'ORDER' });
  const e2 = makePlayer({ championName: 'Garen', championId: 86, team: 'ORDER' });
  const e3 = makePlayer({ championName: 'Jax', championId: 24, team: 'CHAOS' });
  const e4 = makePlayer({ championName: 'Vi', championId: 254, team: 'CHAOS' });
  return { me, duo, gs: makeGameState([me, duo, e1, e2, e3, e4]) };
}

function subteamMap(overrides: Partial<SubteamMap>): SubteamMap {
  return { ...EMPTY_SUBTEAM_MAP, ...overrides };
}

describe('deriveRoster', () => {
  it('no grouping, no duo: identity kept, grouping unknown, partner counted enemy', () => {
    const { gs } = realityLobby();
    const roster = deriveRoster(gs);
    expect(roster.groupingKnown).toBe(false);
    expect(roster.teammates).toHaveLength(0);
    // Everyone but self is an enemy — including, regrettably, the unknown duo.
    expect(roster.enemies).toHaveLength(5);
    expect(roster.enemyTeams).toHaveLength(0);
  });

  it('LCU duo known: partner excluded from enemies', () => {
    const { gs } = realityLobby();
    const roster = deriveRoster(gs, { duoChampionId: 16 });
    expect(roster.groupingKnown).toBe(false);
    expect(roster.teammates.map((t) => t.championName)).toEqual(['Soraka']);
    expect(roster.enemies).toHaveLength(4);
    expect(roster.enemies.some((e) => e.championName === 'Soraka')).toBe(false);
  });

  /*
   * The regression this whole change exists for. Before the fix a split tick
   * set groupingKnown from `teamKeys.size > 1` and then took every player
   * sharing my side as a teammate — here that is 2 strangers, and the enemy
   * pool silently halved. It flipped back and forth every single round.
   */
  it('SPLIT tick: the side string never creates teammates', () => {
    const { gs } = splitLobby();
    const roster = deriveRoster(gs, { duoChampionId: 16 });
    expect(roster.teammates.map((t) => t.championName)).toEqual(['Soraka']);
    expect(roster.enemies).toHaveLength(4);
    expect(roster.groupingKnown).toBe(false);
  });

  it('SPLIT tick without a duo: still nobody is a teammate', () => {
    const { gs } = splitLobby();
    const roster = deriveRoster(gs);
    expect(roster.teammates).toHaveLength(0);
    expect(roster.enemies).toHaveLength(5);
  });

  it('the duo champion id never matches self', () => {
    const { gs } = realityLobby();
    // Pathological: LCU reported MY champion id as the duo — must not vanish self.
    const roster = deriveRoster(gs, { duoChampionId: 103 });
    expect(roster.teammates).toHaveLength(0);
    expect(roster.enemies).toHaveLength(5);
  });

  it('a closed subteam cell supplies BOTH partners, outranking the LCU duo', () => {
    const { gs } = splitLobby();
    const roster = deriveRoster(gs, {
      duoChampionId: 16,
      subteams: subteamMap({
        confidence: 'mine',
        myTeamId: 0,
        members: { 0: ['Ahri#TST', 'Soraka#TST', 'Jax#TST'] },
        teamIdByPlayer: { 'Ahri#TST': 0, 'Soraka#TST': 0, 'Jax#TST': 0 },
      }),
    });
    expect(roster.teammates.map((t) => t.championName).sort()).toEqual(['Jax', 'Soraka']);
    expect(roster.enemies).toHaveLength(3);
  });

  it('a degraded map is ignored entirely, falling back to the duo', () => {
    const { gs } = splitLobby();
    const roster = deriveRoster(gs, {
      duoChampionId: 16,
      subteams: subteamMap({
        confidence: 'all',
        degraded: true,
        myTeamId: 0,
        members: { 0: ['Ahri#TST', 'Soraka#TST', 'Jax#TST'] },
      }),
    });
    expect(roster.teammates.map((t) => t.championName)).toEqual(['Soraka']);
    expect(roster.groupingKnown).toBe(false);
  });

  it("grouping 'all' exposes enemy trios and excludes my own", () => {
    const { gs } = splitLobby();
    const roster = deriveRoster(gs, {
      subteams: subteamMap({
        confidence: 'all',
        myTeamId: 0,
        members: {
          0: ['Ahri#TST', 'Soraka#TST', 'Jax#TST'],
          1: ['Darius#TST', 'Garen#TST', 'Vi#TST'],
        },
        teamIdByPlayer: {
          'Ahri#TST': 0,
          'Soraka#TST': 0,
          'Jax#TST': 0,
          'Darius#TST': 1,
          'Garen#TST': 1,
          'Vi#TST': 1,
        },
      }),
    });
    expect(roster.groupingKnown).toBe(true);
    expect(roster.enemyTeams).toHaveLength(1);
    expect(roster.enemyTeams[0]?.teamKey).toBe('T2');
    expect(roster.enemyTeams[0]?.members.map((m) => m.championName).sort()).toEqual([
      'Darius',
      'Garen',
      'Vi',
    ]);
  });
});

describe('deriveRoster elimination', () => {
  const deadLong = { isDead: true, respawnTimer: 9000 }; // ~998s since death
  const deadShort = { isDead: true, respawnTimer: 9990 }; // ~8s since death

  it('drops a fully-eliminated enemy trio from the live pool', () => {
    const me = makePlayer({ championName: 'Ahri', championId: 103, team: 'ORDER', isSelf: true });
    const out = ['Darius', 'Garen', 'Vi'].map((championName) =>
      makePlayer({ championName, team: 'ORDER', ...deadLong }),
    );
    const alive = ['Jax', 'Lux', 'Zed'].map((championName) =>
      makePlayer({ championName, team: 'ORDER' }),
    );
    const gs = makeGameState([me, ...out, ...alive]);
    const roster = deriveRoster(gs, {
      subteams: subteamMap({
        confidence: 'all',
        myTeamId: 0,
        members: {
          0: ['Ahri#TST', 'Jax#TST', 'Lux#TST'],
          1: ['Darius#TST', 'Garen#TST', 'Vi#TST'],
          2: ['Zed#TST'],
        },
        teamIdByPlayer: {
          'Ahri#TST': 0,
          'Jax#TST': 0,
          'Lux#TST': 0,
          'Darius#TST': 1,
          'Garen#TST': 1,
          'Vi#TST': 1,
          'Zed#TST': 2,
        },
      }),
    });
    expect(roster.enemyTeams.find((t) => t.teamKey === 'T2')?.eliminated).toBe(true);
    expect(roster.eliminated.map((p) => p.championName).sort()).toEqual(['Darius', 'Garen', 'Vi']);
    expect(roster.liveEnemies.map((p) => p.championName)).toEqual(['Zed']);
  });

  /*
   * The false positive the duration test exists to prevent. A trio wiped
   * simultaneously mid-round is all-dead but seconds away from respawning; an
   * isDead-only predicate would write them out of the game entirely.
   */
  it('a simultaneously-wiped trio is NOT eliminated', () => {
    const me = makePlayer({ championName: 'Ahri', championId: 103, team: 'ORDER', isSelf: true });
    const wiped = ['Darius', 'Garen', 'Vi'].map((championName) =>
      makePlayer({ championName, team: 'ORDER', ...deadShort }),
    );
    const gs = makeGameState([me, ...wiped]);
    const roster = deriveRoster(gs);
    expect(roster.eliminated).toHaveLength(0);
    expect(roster.liveEnemies).toHaveLength(3);
  });

  it('never blanks the pool: all-eliminated falls back to the full enemy list', () => {
    const me = makePlayer({ championName: 'Ahri', championId: 103, team: 'ORDER', isSelf: true });
    const out = ['Darius', 'Garen'].map((championName) =>
      makePlayer({ championName, team: 'ORDER', ...deadLong }),
    );
    const intel = computeEnemyIntel(makeGameState([me, ...out]), makeCatalogs());
    expect(intel.teams).toHaveLength(1);
    expect(intel.overall.adShare).toBeGreaterThan(0);
  });
});

describe('computeEnemyIntel with duo exclusion', () => {
  it('excludes the duo healer from the healing profile', () => {
    const { gs } = realityLobby();
    const catalogs = makeCatalogs();
    const withoutDuo = computeEnemyIntel(gs, catalogs);
    const withDuo = computeEnemyIntel(gs, catalogs, { duoChampionId: 16 });
    // Soraka (heal 0.9) polluted the enemy pool before; removing her must
    // lower the healing estimate.
    expect(withDuo.overall.healing).toBeLessThan(withoutDuo.overall.healing);
  });

  it('ungrouped lobby still collapses TeamThreat into the unknown bucket', () => {
    const { gs } = realityLobby();
    const intel = computeEnemyIntel(gs, makeCatalogs(), { duoChampionId: 16 });
    expect(intel.teams).toHaveLength(1);
    expect(intel.teams[0]?.teamKey).toBe('unknown');
  });
});
