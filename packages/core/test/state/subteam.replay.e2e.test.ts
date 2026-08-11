import { beforeAll, describe, expect, it } from 'vitest';
import type { Catalogs } from '@arena-brain/shared';
import { SubteamTracker } from '../../src/state/subteamTracker.js';
import { deriveRoster } from '../../src/engine/roster.js';
import { computeEnemyIntel } from '../../src/engine/compProfile.js';
import { CONTEXT_RULES, type EngineContext } from '../../src/engine/rules.js';
import {
  hasSideSplits,
  loadCorpusTicks,
  loadSnapshotCatalogs,
  type CorpusSession,
  type TickRecord,
} from './replayCorpus.js';

/*
 * The proof that the subteam recovery works on reality rather than on
 * fixtures. Streams a REAL 18-player Arena game and asserts the clustering
 * converges to the known trios, that the roster invariant holds on EVERY tick
 * (the bug this replaces broke it on 643 of 1360), and that elimination lands
 * in the right order.
 *
 * Corpus-gated: skips cleanly when the recordings directory is absent, and
 * skips the synthetic sessions (all-ORDER forever, frozen gameTime) which
 * cannot exercise any of this.
 */

/**
 * The game every number below was measured against.
 *
 * Two of these tests assert how one specific game ENDED — that exactly one
 * enemy trio survived, and that the survivors were 70%+ AD. Those are facts
 * about a recording, not properties of the tracker, so the recording has to be
 * pinned. It was not, and the loader takes the largest qualifying session:
 * when a 94MB game recorded on 2026-08-06 landed in the corpus it displaced
 * the 54MB one these numbers came from, and both tests failed against a game
 * that simply ended differently (the player won it outright — zero enemy teams
 * left — in a lobby that was AP-leaning, adShare 0.36).
 *
 * The three property tests either side of them kept passing on that unseen
 * game, which is the useful signal: the clustering generalises, only the
 * end-state numbers are recording-bound.
 */
const CALIBRATED_SESSION = '20260805-072629';

let loaded: CorpusSession | null = null;
let ticks: TickRecord[] | null = null;
let catalogs: Catalogs | null = null;

beforeAll(async () => {
  catalogs = loadSnapshotCatalogs();
  // `require: hasSideSplits` makes the loader keep searching past the
  // synthetic recordings (all-ORDER forever), which otherwise satisfy every
  // size check and would make this whole suite pass while asserting nothing.
  loaded = await loadCorpusTicks({
    minPlayers: 18,
    minRecords: 200,
    require: hasSideSplits,
    prefer: [CALIBRATED_SESSION],
  });
  ticks = loaded?.ticks ?? null;
}, 180_000);

/**
 * Vacuous-pass guard. Every test below calls this first, so a corpus that is
 * present but unusable produces a visible FAILURE, not a green tick. Set
 * ARENA_SKIP_CORPUS=1 to opt out on a machine with no recordings.
 */
function corpus(): TickRecord[] | null {
  if (ticks !== null) return ticks;
  if (process.env['ARENA_SKIP_CORPUS'] === '1') return null;
  throw new Error(
    `No usable Arena recording found under ${process.env['ARENA_RECORDINGS_DIR'] ?? '<default>'}. ` +
      'This suite asserts nothing without one — set ARENA_SKIP_CORPUS=1 to skip deliberately.',
  );
}

/**
 * Same guard, for the two tests that assert how CALIBRATED_SESSION ended.
 *
 * Substituting another game here does not weaken the assertion, it invalidates
 * it — a different lobby has a different survivor and a different damage mix.
 * So this refuses to run rather than re-measuring against whatever the loader
 * happened to pick, which is precisely the failure it exists to prevent.
 */
function calibrated(): TickRecord[] | null {
  const all = corpus();
  if (all === null) return null;
  if (loaded?.session === CALIBRATED_SESSION) return all;
  throw new Error(
    `This test asserts the end-state of session ${CALIBRATED_SESSION}, but the corpus ` +
      `served "${loaded?.session ?? 'none'}". Restore that recording, point ` +
      'ARENA_RECORDINGS_DIR at a corpus containing it, or set ARENA_SKIP_CORPUS=1.',
  );
}

describe('subteam recovery on a real game', () => {
  it('converges to six trios, mine first', () => {
    const all = corpus();
    if (all === null) return;
    const tracker = new SubteamTracker();

    let myTrioClosedAt: number | null = null;
    let allClosedAt: number | null = null;
    for (const { gs } of all) {
      tracker.observe(gs);
      const map = tracker.map;
      if (myTrioClosedAt === null && map.myTeamId !== null) myTrioClosedAt = gs.gameTime;
      if (allClosedAt === null && map.confidence === 'all') allClosedAt = gs.gameTime;
    }

    const map = tracker.map;
    expect(map.degraded).toBe(false);
    expect(map.confidence).toBe('all');
    // Measured: my trio closes at ~223s, all six at ~338s. Generous bounds so
    // this pins the property (early convergence) not the exact recording.
    expect(myTrioClosedAt).not.toBeNull();
    expect(myTrioClosedAt!).toBeLessThan(400);
    expect(allClosedAt!).toBeLessThan(600);

    // Six cells of exactly three, partitioning the whole lobby.
    const cells = Object.values(map.members);
    expect(cells).toHaveLength(6);
    for (const cell of cells) expect(cell).toHaveLength(3);
    expect(new Set(cells.flat())).toHaveLength(18);
  });

  /*
   * The regression that motivated the whole change. The old deriveRoster read
   * `p.team === me.team` and returned 8-11 teammates on any split tick, which
   * silently halved the enemy pool. This asserts the invariant on every tick
   * of a real game, including all 643 split ones.
   */
  it('never produces more than two teammates, on any tick', () => {
    const all = corpus();
    if (all === null) return;
    const tracker = new SubteamTracker();
    let checked = 0;
    for (const { gs } of all) {
      tracker.observe(gs);
      if (gs.players.length < 18 || gs.me === undefined) continue;
      const roster = deriveRoster(gs, { subteams: tracker.map });
      expect(roster.teammates.length).toBeLessThanOrEqual(2);
      expect(roster.teammates.length + roster.enemies.length).toBe(17);
      checked += 1;
    }
    expect(checked).toBeGreaterThan(500);
  });

  it('eliminates teams in the real order and never revives one', () => {
    const all = calibrated();
    if (all === null) return;
    const tracker = new SubteamTracker();
    for (const { gs } of all) tracker.observe(gs);
    const map = tracker.map;

    const final = all[all.length - 1]!.gs;
    const roster = deriveRoster(final, { subteams: map });
    expect(roster.groupingKnown).toBe(true);

    // Five enemy trios; one of them survived to the end.
    expect(roster.enemyTeams).toHaveLength(5);
    const live = roster.enemyTeams.filter((t) => !t.eliminated);
    expect(live).toHaveLength(1);
    // The survivor is the kill leader — the team that actually won.
    const survivorKills = live[0]!.members.reduce((s, m) => s + m.scores.kills, 0);
    for (const team of roster.enemyTeams.filter((t) => t.eliminated)) {
      expect(team.members.reduce((s, m) => s + m.scores.kills, 0)).toBeLessThan(survivorKills);
    }
  });

  /*
   * The payoff. Averaging 17 enemies pinned adShare at ~0.548 all game, below
   * the 0.55 rule threshold, so the counter system fired essentially never.
   * Dropping eliminated teams lets the real signal through.
   */
  it('the live-pool damage mix separates, where the lobby average did not', () => {
    const all = calibrated();
    if (all === null || catalogs === null) return;
    const tracker = new SubteamTracker();
    for (const { gs } of all) tracker.observe(gs);

    const final = all[all.length - 1]!.gs;
    const intel = computeEnemyIntel(final, catalogs, { subteams: tracker.map });
    expect(intel.overall.adShare).toBeGreaterThan(0.7);
    expect(intel.overall.adShare).toBeGreaterThan(intel.overall.apShare);

    /*
     * Per-trio separation has to be measured while several trios are still
     * alive — by the final tick only one enemy team remains, and a single
     * bucket trivially has zero spread. Mid-game is also when the advice
     * actually matters, so this is the honest place to assert it.
     */
    const mid = all.find((t) => t.gs.gameTime >= 600)?.gs;
    expect(mid).toBeDefined();
    const midIntel = computeEnemyIntel(mid!, catalogs, { subteams: tracker.map });
    expect(midIntel.teams.length).toBeGreaterThan(2);
    const spread = midIntel.teams.map((t) => t.profile.adShare);
    // Averaging all 17 enemies pinned every trio near 0.5; averaging 3 does not.
    expect(Math.max(...spread) - Math.min(...spread)).toBeGreaterThan(0.2);
  });

  /*
   * The headline result. Replaying the OLD lobby-average model over this exact
   * game, not one aggregate counter rule crossed its threshold for ~90% of the
   * 20 minutes — adShare hovered at 0.548 against a 0.55 trigger and every
   * other axis sat mid-range. The counter system was, in practice, off.
   *
   * This asserts it is now on: after grouping resolves, counter rules fire on
   * the large majority of ticks, and they fire with real content (a named
   * team, a k-of-n share) rather than a constant.
   */
  it('counter rules actually fire, where the lobby average produced nothing', () => {
    const all = corpus();
    if (all === null || catalogs === null) return;
    const tracker = new SubteamTracker();

    let grouped = 0;
    let withCounter = 0;
    const firedIds = new Set<string>();
    const reasons = new Set<string>();

    for (const { gs } of all) {
      tracker.observe(gs);
      if (tracker.map.confidence !== 'all') continue;
      const intel = computeEnemyIntel(gs, catalogs, { subteams: tracker.map });
      const ctx: EngineContext = { intel, priors: null, catalogs, round: 6 };
      grouped += 1;
      const hits = CONTEXT_RULES.filter((r) => r.when(ctx));
      const counters = hits.filter(
        (r) => r.id.startsWith('teams-') || r.id.startsWith('apex-') || r.id.startsWith('enemy-'),
      );
      if (counters.length > 0) withCounter += 1;
      for (const r of counters) {
        firedIds.add(r.id);
        reasons.add(r.reason(ctx));
      }
    }

    expect(grouped).toBeGreaterThan(400);
    expect(withCounter / grouped).toBeGreaterThan(0.9);
    // Several distinct counter rules, not one constant firing forever.
    expect(firedIds.size).toBeGreaterThanOrEqual(3);
    // At least one reason names actual champions from this lobby.
    expect([...reasons].some((r) => r.includes(' + '))).toBe(true);
  });
});
