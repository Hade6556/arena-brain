import { describe, expect, it } from 'vitest';
import {
  DEATH_TIMER_SENTINEL,
  ELIMINATED_DEAD_SECONDS,
  isEliminated,
  secondsSinceDeath,
  teamEliminated,
} from '../../src/engine/elimination.js';
import { makePlayer } from './fixtures.js';

/** respawnTimer for a player who died `s` seconds ago. */
const diedAgo = (s: number): number => DEATH_TIMER_SENTINEL - s;

function player(overrides: { isDead?: boolean; respawnTimer?: number } = {}) {
  return makePlayer({ championName: 'Garen', team: 'ORDER', ...overrides });
}

describe('secondsSinceDeath', () => {
  it('is null for a player who has never died', () => {
    expect(secondsSinceDeath(player({ respawnTimer: 0 }))).toBeNull();
  });

  /*
   * The counterintuitive property this module exists to encode: respawnTimer
   * keeps counting down after the player is ALIVE again, so it measures time
   * since the last death, not time until respawn. Observed in the corpus:
   * Jarvan IV alive at t=136s with respawnTimer 9949.54.
   */
  it('is meaningful for a player who is alive again', () => {
    const since = secondsSinceDeath(player({ isDead: false, respawnTimer: 9949.54 }));
    expect(since).toBeCloseTo(48.46, 1);
  });

  it('is null for a nonsensical future timer rather than negative', () => {
    expect(secondsSinceDeath(player({ isDead: true, respawnTimer: 10_500 }))).toBeNull();
  });
});

describe('isEliminated', () => {
  it('a living player is never eliminated, however long ago they died', () => {
    expect(isEliminated(player({ isDead: false, respawnTimer: diedAgo(900) }))).toBe(false);
  });

  it('a normal in-round death is not elimination', () => {
    expect(isEliminated(player({ isDead: true, respawnTimer: diedAgo(20) }))).toBe(false);
  });

  /*
   * The measured separation: the longest dead streak in the corpus that ended
   * in a respawn was 47.7s; the smallest seconds-since-death on a genuinely
   * eliminated player was ~984. These pin both sides of that gap.
   */
  it('the longest observed respawning death (47.7s) stays in the game', () => {
    expect(isEliminated(player({ isDead: true, respawnTimer: diedAgo(47.7) }))).toBe(false);
  });

  it('the smallest observed eliminated value (~984s) reads as eliminated', () => {
    expect(isEliminated(player({ isDead: true, respawnTimer: diedAgo(984) }))).toBe(true);
  });

  it('fails open when the timer is absent', () => {
    // isDead with no timer is a shape we do not understand; keeping the player
    // in the threat pool is the safe reading.
    expect(isEliminated(player({ isDead: true, respawnTimer: 0 }))).toBe(false);
  });

  /*
   * Stateless: correct on the FIRST tick ever seen for this player. A stateful
   * dead-since counter would report everyone alive until it had watched them
   * die, which is exactly wrong after a crash or a late attach.
   */
  it('is correct on a late attach with no history', () => {
    expect(isEliminated(player({ isDead: true, respawnTimer: 8500 }))).toBe(true);
  });

  it('the threshold sits well inside the safe band', () => {
    expect(ELIMINATED_DEAD_SECONDS).toBeGreaterThan(90);
    expect(ELIMINATED_DEAD_SECONDS).toBeLessThan(980);
  });
});

describe('teamEliminated', () => {
  const out = { isDead: true, respawnTimer: diedAgo(900) };
  const wiped = { isDead: true, respawnTimer: diedAgo(8) };

  it('needs every member out', () => {
    expect(teamEliminated([player(out), player(out), player(out)])).toBe(true);
    expect(teamEliminated([player(out), player(out), player()])).toBe(false);
  });

  /*
   * The headline false positive: three corpses mid-round is a wipe, not an
   * elimination. An isDead-only predicate would delete the trio from the
   * threat model seconds before they walk back into the fight.
   */
  it('a simultaneously-wiped trio is not eliminated', () => {
    expect(teamEliminated([player(wiped), player(wiped), player(wiped)])).toBe(false);
  });

  it('an empty roster is not an eliminated team', () => {
    expect(teamEliminated([])).toBe(false);
  });
});
