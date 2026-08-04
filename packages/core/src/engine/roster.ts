import type { GameState, PlayerState } from '@arena-brain/shared';

/**
 * Who is who in the lobby, derived once per tick.
 *
 * Ground truth from real CHERRY recordings: the Live Client API reports ONE
 * team string for all 18 players (`ORDER`), so subteam GROUPING is unknowable
 * in-game — but champion IDENTITY is exact for everyone. The two must not be
 * conflated:
 *
 *  - `enemies` is always trustworthy: everyone minus self minus the duo.
 *  - `teammates` comes from the LCU champ-select session (the only source of
 *    the duo partner); empty when champ select was not observed.
 *  - `groupingKnown` gates only per-team claims (TeamThreat buckets), never
 *    identity-based rules. Failing identity closed on the one-team case would
 *    disable counter-play in every real game.
 *
 * NOTE: when the duo is unknown in a one-team lobby, the partner is counted as
 * an enemy — same as the pre-roster behaviour. The LCU path exists to fix that.
 */
export interface RosterInfo {
  teammates: PlayerState[];
  enemies: PlayerState[];
  groupingKnown: boolean;
}

export function deriveRoster(gs: GameState, duoChampionId?: number): RosterInfo {
  const me = gs.me ?? gs.players.find((p) => p.isSelf);
  const teamKeys = new Set(gs.players.map((p) => p.team));
  const groupingKnown = me !== undefined && teamKeys.size > 1;

  let teammates: PlayerState[] = [];
  if (groupingKnown && me !== undefined) {
    teammates = gs.players.filter((p) => !p.isSelf && p.team === me.team);
  } else if (duoChampionId !== undefined) {
    // Arena lobbies never contain duplicate champions, so championId is a
    // safe join key between the LCU session and Live Client players.
    const partner = gs.players.find((p) => !p.isSelf && p.championId === duoChampionId);
    if (partner !== undefined) teammates = [partner];
  }

  const teammateSet = new Set(teammates);
  const enemies = gs.players.filter((p) => !p.isSelf && !teammateSet.has(p));
  return { teammates, enemies, groupingKnown };
}
