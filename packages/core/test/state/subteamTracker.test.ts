import { describe, expect, it } from 'vitest';
import { SubteamTracker } from '../../src/state/subteamTracker.js';
import { makeGameState, makePlayer } from '../engine/fixtures.js';

/*
 * Six trios, named after the real recording this was derived from, so the
 * partition fixtures below can be read against the measured convergence:
 * my trio closes after 2 distinct partitions, all six after 3.
 */
const TRIOS = [
  ['Kennen', 'Maokai', 'Rell'], // mine — Maokai is self
  ['Brand', 'Malphite', 'Renekton'],
  ['Evelynn', 'KSante', 'Lissandra'],
  ['JarvanIV', 'Sejuani', 'Ziggs'],
  ['Jhin', 'Urgot', 'Yorick'],
  ['Nasus', 'Smolder', 'Xayah'],
] as const;

const ALL = TRIOS.flat();
const key = (name: string): string => `${name}#TST`;

/** A tick where the listed trio indices are on one side and the rest the other. */
function tick(orderTrios: readonly number[], championIds: Record<string, number> = {}) {
  const onOrder = new Set(orderTrios.flatMap((i) => TRIOS[i] as unknown as string[]));
  const players = ALL.map((championName) =>
    makePlayer({
      championName,
      team: onOrder.has(championName) ? 'ORDER' : 'CHAOS',
      isSelf: championName === 'Maokai',
      ...(championIds[championName] !== undefined
        ? { championId: championIds[championName] }
        : {}),
    }),
  );
  return makeGameState(players);
}

/** The between-round collapse: every player reports the same side. */
function collapsedTick() {
  const players = ALL.map((championName) =>
    makePlayer({ championName, team: 'ORDER', isSelf: championName === 'Maokai' }),
  );
  return makeGameState(players);
}

const myTrio = (t: SubteamTracker): string[] => {
  const m = t.map;
  if (m.myTeamId === null) return [];
  return [...(m.members[m.myTeamId] ?? [])].sort();
};

describe('SubteamTracker convergence', () => {
  it('an all-one-side tick teaches nothing', () => {
    const t = new SubteamTracker();
    expect(t.observe(collapsedTick())).toBe(false);
    expect(t.map.confidence).toBe('unknown');
    expect(t.map.partitionsSeen).toBe(0);
  });

  it('one 9/9 partition leaves everything open', () => {
    const t = new SubteamTracker();
    expect(t.observe(tick([0, 1, 3]))).toBe(true);
    expect(t.map.confidence).toBe('unknown');
    expect(t.map.myTeamId).toBeNull();
    expect(t.map.degraded).toBe(false);
  });

  it('two partitions isolate MY trio exactly', () => {
    const t = new SubteamTracker();
    t.observe(tick([0, 1, 3]));
    t.observe(tick([0, 2, 5]));
    expect(t.map.confidence).toBe('mine');
    expect(myTrio(t)).toEqual([key('Kennen'), key('Maokai'), key('Rell')]);
  });

  it('three partitions close all six trios', () => {
    const t = new SubteamTracker();
    t.observe(tick([0, 1, 3]));
    t.observe(tick([0, 2, 5]));
    t.observe(tick([0, 1, 2]));
    const m = t.map;
    expect(m.confidence).toBe('all');
    expect(Object.keys(m.members)).toHaveLength(6);
    for (const members of Object.values(m.members)) expect(members).toHaveLength(3);
    // Every real trio is recovered as one cell.
    const cells = Object.values(m.members).map((c) => [...c].sort().join(','));
    for (const trio of TRIOS) {
      expect(cells).toContain(trio.map(key).sort().join(','));
    }
  });

  /*
   * 643 of 1360 ticks in the real recording were split, but they collapse to
   * 12 distinct partitions. Re-folding the same partition must be free, or the
   * 3 Hz poll would rebuild the clustering on every tick.
   */
  it('repeat partitions are idempotent', () => {
    const t = new SubteamTracker();
    expect(t.observe(tick([0, 1, 3]))).toBe(true);
    for (let i = 0; i < 100; i += 1) expect(t.observe(tick([0, 1, 3]))).toBe(false);
    expect(t.map.partitionsSeen).toBe(1);
  });

  it('side names are irrelevant — the mirrored partition is the same partition', () => {
    const t = new SubteamTracker();
    t.observe(tick([0, 1, 3]));
    // The complementary set: same grouping, opposite side labels.
    expect(t.observe(tick([2, 4, 5]))).toBe(false);
    expect(t.map.partitionsSeen).toBe(1);
  });

  it('between-round collapses do not disturb accumulated labels', () => {
    const t = new SubteamTracker();
    t.observe(tick([0, 1, 3]));
    t.observe(collapsedTick());
    t.observe(collapsedTick());
    t.observe(tick([0, 2, 5]));
    expect(t.map.confidence).toBe('mine');
    expect(myTrio(t)).toEqual([key('Kennen'), key('Maokai'), key('Rell')]);
  });
});

describe('SubteamTracker guards', () => {
  it('a lobby that is not a multiple of three teaches nothing', () => {
    const t = new SubteamTracker();
    const players = ALL.slice(0, 17).map((championName) =>
      makePlayer({
        championName,
        team: championName === 'Maokai' ? 'ORDER' : 'CHAOS',
        isSelf: championName === 'Maokai',
      }),
    );
    expect(t.observe(makeGameState(players))).toBe(false);
    expect(t.map.confidence).toBe('unknown');
  });

  /*
   * The multiple-of-3 invariant. A partition that splits a trio means the
   * premise of the whole module is wrong for this game, so it fails closed and
   * stays closed — later good partitions were accumulated under the same
   * broken assumption.
   */
  it('a trio-splitting partition latches degraded forever', () => {
    const t = new SubteamTracker();
    const onOrder = new Set(['Kennen', 'Maokai', 'Brand', 'Malphite', 'Renekton']); // 5
    const players = ALL.map((championName) =>
      makePlayer({
        championName,
        team: onOrder.has(championName) ? 'ORDER' : 'CHAOS',
        isSelf: championName === 'Maokai',
      }),
    );
    t.observe(makeGameState(players));
    expect(t.map.degraded).toBe(true);
    expect(t.map.confidence).toBe('unknown');

    // Subsequent well-formed partitions must not un-latch it.
    t.observe(tick([0, 1, 3]));
    t.observe(tick([0, 2, 5]));
    expect(t.map.degraded).toBe(true);
    expect(t.map.members).toEqual({});
  });

  it('a roster identity change resets accumulated labels', () => {
    const t = new SubteamTracker();
    t.observe(tick([0, 1, 3]));
    t.observe(tick([0, 2, 5]));
    expect(t.map.confidence).toBe('mine');

    const different = ALL.map((championName) =>
      makePlayer({
        championName: championName === 'Ziggs' ? 'Teemo' : championName,
        team: 'ORDER',
        isSelf: championName === 'Maokai',
      }),
    );
    t.observe(makeGameState(different));
    expect(t.map.confidence).toBe('unknown');
    expect(t.map.partitionsSeen).toBe(0);
  });

  it('spectator (no self) still learns cells but has no team', () => {
    const t = new SubteamTracker();
    const spectate = (orderTrios: readonly number[]) => {
      const onOrder = new Set(orderTrios.flatMap((i) => TRIOS[i] as unknown as string[]));
      return makeGameState(
        ALL.map((championName) =>
          makePlayer({ championName, team: onOrder.has(championName) ? 'ORDER' : 'CHAOS' }),
        ),
      );
    };
    t.observe(spectate([0, 1, 3]));
    t.observe(spectate([0, 2, 5]));
    t.observe(spectate([0, 1, 2]));
    expect(t.map.confidence).toBe('all');
    expect(t.map.myTeamId).toBeNull();
  });

  it('reset() clears everything', () => {
    const t = new SubteamTracker();
    t.observe(tick([0, 1, 3]));
    t.observe(tick([0, 2, 5]));
    t.reset();
    expect(t.map).toEqual({
      confidence: 'unknown',
      teamIdByPlayer: {},
      members: {},
      myTeamId: null,
      partitionsSeen: 0,
      degraded: false,
    });
  });
});

describe('SubteamTracker LCU reconciliation', () => {
  const ids = { Kennen: 85, Rell: 526, Brand: 63 };

  it('an agreeing duo leaves the map intact', () => {
    const t = new SubteamTracker();
    t.observeDuo(85); // Kennen — a real member of my trio
    t.observe(tick([0, 1, 3], ids));
    t.observe(tick([0, 2, 5], ids));
    expect(t.map.degraded).toBe(false);
    expect(t.map.confidence).toBe('mine');
    expect(myTrio(t)).toContain(key('Kennen'));
  });

  /*
   * A contradiction means either trio-alignment broke or the duo id is stale
   * from a previous lobby. Either way per-team claims must stop — but
   * deriveRoster still falls back to the duo alone, which stays individually
   * safe (covered in roster.test.ts).
   */
  it('a duo outside my closed cell latches degraded', () => {
    const t = new SubteamTracker();
    t.observeDuo(63); // Brand — a different trio
    t.observe(tick([0, 1, 3], ids));
    t.observe(tick([0, 2, 5], ids));
    expect(t.map.degraded).toBe(true);
    expect(t.map.confidence).toBe('unknown');
  });

  it('the duo is not checked before my cell closes', () => {
    const t = new SubteamTracker();
    t.observeDuo(63);
    t.observe(tick([0, 1, 3], ids)); // 9/9 — nothing closed yet
    expect(t.map.degraded).toBe(false);
  });
});
