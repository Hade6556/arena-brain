/**
 * Arena subteam recovery.
 *
 * The Live Client API never labels the six 3-player subteams. It reports a
 * per-round SIDE assignment (`ORDER`/`CHAOS`) that is all-one-value between
 * rounds and splits during combat — and a trio is never split across sides.
 * So a trio is recoverable by clustering players that always land on the same
 * side, across distinct observed partitions.
 *
 * Measured on a real 18-player game (1360 ticks): the first split arrives at
 * gameTime 60s; 643 ticks are split but collapse to only 12 DISTINCT
 * partitions. My own trio closes after 2 of them (~223s) and all six close
 * after 3 (~338s), with zero ambiguity.
 *
 * The load-bearing invariant is that every cluster size is a multiple of 3:
 * because trios are never split, every cluster is a union of whole trios, so a
 * size-3 cluster is PROVABLY one real trio. That makes the result exact rather
 * than probabilistic, and makes a non-multiple-of-3 cluster a hard signal that
 * the assumption broke (see `degraded`).
 */

/** Players per Arena subteam. The multiple-of-3 invariant is stated against this. */
export const SUBTEAM_SIZE = 3;

/**
 * How much of the lobby is resolved.
 *  - 'unknown' — not enough distinct partitions yet; no per-team claim is safe.
 *  - 'mine'    — my own trio is closed; teammate identity is exact, but the
 *                enemy side is still un-partitioned.
 *  - 'all'     — every trio is closed. ONLY this level may gate per-enemy-team
 *                claims (prevalence and apex rules).
 */
export type SubteamConfidence = 'unknown' | 'mine' | 'all';

export interface SubteamMap {
  confidence: SubteamConfidence;
  /** Stable player key -> subteam id. Closed (size-3) cells only. */
  teamIdByPlayer: Readonly<Record<string, number>>;
  /** Subteam id -> the player keys in it. Closed cells only. */
  members: Readonly<Record<number, readonly string[]>>;
  myTeamId: number | null;
  /** Distinct partitions folded in so far — the convergence signal. */
  partitionsSeen: number;
  /**
   * Latched: the multiple-of-3 invariant broke, a player key collided, or the
   * LCU duo contradicted a closed cell. Once true the map publishes nothing
   * and never recovers for this game — a wrong grouping is worse than none.
   */
  degraded: boolean;
}

export const EMPTY_SUBTEAM_MAP: SubteamMap = {
  confidence: 'unknown',
  teamIdByPlayer: {},
  members: {},
  myTeamId: null,
  partitionsSeen: 0,
  degraded: false,
};
