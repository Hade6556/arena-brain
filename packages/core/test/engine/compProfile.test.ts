import { describe, expect, it } from 'vitest';
import { computeEnemyIntel } from '../../src/engine/compProfile.js';
import { makeCatalogs, makeGameState, makeItem, makePlayer } from './fixtures.js';

const catalogs = makeCatalogs();

describe('computeEnemyIntel', () => {
  /*
   * Grouping comes from the recovered subteam map, NEVER from the `team`
   * string — that string is a per-round side assignment shared by several
   * trios, and grouping by it dropped half the lobby from the enemy pool.
   */
  it('groups enemies by recovered subteam, sums kills, excludes self and teammates', () => {
    const gs = makeGameState([
      makePlayer({ championName: 'Garen', championId: 86, team: 'ORDER', isSelf: true }),
      makePlayer({ championName: 'Soraka', championId: 16, team: 'CHAOS' }),
      makePlayer({ championName: 'Lulu', championId: 117, team: 'ORDER' }),
      makePlayer({
        championName: 'Ahri',
        championId: 103,
        team: 'ORDER',
        scores: { kills: 4, deaths: 0, assists: 1, creepScore: 0, wardScore: 0 },
      }),
      makePlayer({
        championName: 'Darius',
        championId: 122,
        team: 'CHAOS',
        scores: { kills: 2, deaths: 1, assists: 0, creepScore: 0, wardScore: 0 },
      }),
      makePlayer({ championName: 'Yasuo', championId: 157, team: 'ORDER' }),
    ]);
    const intel = computeEnemyIntel(gs, catalogs, {
      subteams: {
        confidence: 'all',
        myTeamId: 0,
        members: {
          0: ['Garen#TST', 'Soraka#TST', 'Lulu#TST'],
          1: ['Ahri#TST', 'Darius#TST'],
          2: ['Yasuo#TST'],
        },
        teamIdByPlayer: {
          'Garen#TST': 0,
          'Soraka#TST': 0,
          'Lulu#TST': 0,
          'Ahri#TST': 1,
          'Darius#TST': 1,
          'Yasuo#TST': 2,
        },
        partitionsSeen: 3,
        degraded: false,
      },
    });
    expect(intel.teams).toHaveLength(2);
    const team2 = intel.teams.find((t) => t.teamKey === 'T2')!;
    expect(team2.champions).toEqual(['Ahri', 'Darius']);
    expect(team2.kills).toBe(6);
    // My own trio is never a threat bucket.
    expect(intel.teams.map((t) => t.teamKey)).not.toContain('T1');
  });

  it('clamps axes to 0..1 and keeps apShare+adShare <= 1', () => {
    const gs = makeGameState([
      makePlayer({ championName: 'Garen', championId: 86, team: '1', isSelf: true }),
      makePlayer({ championName: 'Ahri', championId: 103, team: '2' }),
      makePlayer({ championName: 'Darius', championId: 122, team: '3' }),
    ]);
    const intel = computeEnemyIntel(gs, catalogs);
    for (const p of [intel.overall, ...intel.teams.map((t) => t.profile)]) {
      for (const v of [p.apShare, p.adShare, p.tankiness, p.healing, p.cc]) {
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(1);
      }
      expect(p.apShare + p.adShare).toBeLessThanOrEqual(1 + 1e-9);
    }
  });

  it('shifts profile toward observed items, cc stays baseline', () => {
    const bare = makeGameState([
      makePlayer({ championName: 'Garen', championId: 86, team: '1', isSelf: true }),
      makePlayer({ championName: 'Ahri', championId: 103, team: '2' }),
    ]);
    const itemized = makeGameState([
      makePlayer({ championName: 'Garen', championId: 86, team: '1', isSelf: true }),
      makePlayer({
        championName: 'Ahri',
        championId: 103,
        team: '2',
        items: [makeItem(1002, 0), makeItem(1003, 1)],
      }),
    ]);
    const bareIntel = computeEnemyIntel(bare, catalogs);
    const adIntel = computeEnemyIntel(itemized, catalogs);
    expect(adIntel.overall.adShare).toBeGreaterThan(bareIntel.overall.adShare);
    expect(adIntel.overall.apShare).toBeLessThan(bareIntel.overall.apShare);
    expect(adIntel.overall.cc).toBeCloseTo(bareIntel.overall.cc, 10);
  });

  it('falls back to a single unknown team when all team strings are identical', () => {
    const gs = makeGameState([
      makePlayer({ championName: 'Garen', championId: 86, team: 'ORDER', isSelf: true }),
      makePlayer({ championName: 'Ahri', championId: 103, team: 'ORDER' }),
      makePlayer({ championName: 'Darius', championId: 122, team: 'ORDER' }),
    ]);
    const intel = computeEnemyIntel(gs, catalogs);
    expect(intel.teams).toHaveLength(1);
    expect(intel.teams[0]!.teamKey).toBe('unknown');
    expect(intel.teams[0]!.champions).toEqual(['Ahri', 'Darius']);
  });

  it('uses neutral 0.3 baseline for unknown champions', () => {
    const gs = makeGameState([
      makePlayer({ championName: 'Garen', championId: 86, team: '1', isSelf: true }),
      makePlayer({ championName: 'Mysterio', team: '2' }),
    ]);
    const intel = computeEnemyIntel(gs, catalogs);
    expect(intel.overall.tankiness).toBeCloseTo(0.3, 10);
    expect(intel.overall.healing).toBeCloseTo(0.3, 10);
    expect(intel.overall.cc).toBeCloseTo(0.3, 10);
    expect(intel.overall.apShare).toBeCloseTo(0.3, 10);
    expect(intel.overall.adShare).toBeCloseTo(0.3, 10);
  });

  it('matches champions by searchName when championId is missing', () => {
    const gs = makeGameState([
      makePlayer({ championName: 'Garen', championId: 86, team: '1', isSelf: true }),
      makePlayer({ championName: 'Ahri', team: '2' }),
    ]);
    const intel = computeEnemyIntel(gs, catalogs);
    expect(intel.overall.apShare).toBeGreaterThan(0.5);
  });
});
