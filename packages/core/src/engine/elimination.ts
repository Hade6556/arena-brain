import type { PlayerState } from '@arena-brain/shared';

/*
 * Team elimination, derived from `respawnTimer`.
 *
 * `respawnTimer` is NOT a respawn countdown, despite the name. Measured across
 * a real 18-player game: it free-runs downward from ~9998, is re-stamped to
 * ~9998 on every death, and KEEPS DECAYING after the player is alive again:
 *
 *   Jarvan IV   t= 87.8s  isDead=true   respawnTimer=9998.15
 *               t=136.4s  isDead=false  respawnTimer=9949.54   <- alive, still counting
 *               t=252.0s  isDead=true   respawnTimer=9998.33   <- re-stamped on next death
 *
 * So `DEATH_TIMER_SENTINEL - respawnTimer` is seconds since that player last
 * died, dead or alive. Neither field alone means anything: `isDead` is true for
 * a normal 10-second Arena respawn, and `respawnTimer` is nonzero for players
 * who are alive and fighting. Only the PAIR is a signal.
 *
 * On elimination the client re-stamps the timer to ~9000, so an eliminated
 * player reads ~998 seconds-since-death within one tick.
 */

/** Every observed death re-stamps `respawnTimer` into the 9998-9999 band. */
export const DEATH_TIMER_SENTINEL = 9998;

/**
 * Seconds continuously dead beyond which the player's TEAM is out of the game.
 *
 * Measured separation in the corpus:
 *   - longest dead streak that ENDED IN A RESPAWN: 47.7s (Renekton, gt 944-991)
 *   - smallest seconds-since-death on an ELIMINATED player: ~984
 * Any threshold in [90, 980] separates them. 150 sits ~3x above the worst
 * in-round death (headroom for a longer late-round respawn) and ~6.5x below the
 * elimination floor.
 */
export const ELIMINATED_DEAD_SECONDS = 150;

/**
 * Seconds since this player last died, or null if they have never died.
 * Meaningful whether or not they are currently dead — see the file header.
 */
export function secondsSinceDeath(p: PlayerState): number | null {
  if (p.respawnTimer <= 0) return null;
  const since = DEATH_TIMER_SENTINEL - p.respawnTimer;
  return since >= 0 ? since : null;
}

/**
 * Stateless by design: correct on the FIRST tick after a late attach or a
 * reconnect, when no death history exists to accumulate. A stateful
 * "dead since" counter would report every eliminated player as alive until it
 * had watched them die, which is exactly the case that matters after a crash.
 */
export function isEliminated(p: PlayerState): boolean {
  if (!p.isDead) return false;
  const since = secondsSinceDeath(p);
  return since !== null && since > ELIMINATED_DEAD_SECONDS;
}

/**
 * A team is out only when every member is out.
 *
 * This is the false positive the duration test exists to prevent: a trio wiped
 * simultaneously mid-round has all three `isDead === true`, and an
 * `isDead`-only predicate would eliminate them on the spot. Their
 * seconds-since-death is under 50, so they correctly stay in the threat pool.
 *
 * An empty roster is not an eliminated team.
 */
export function teamEliminated(members: readonly PlayerState[]): boolean {
  return members.length > 0 && members.every(isEliminated);
}
