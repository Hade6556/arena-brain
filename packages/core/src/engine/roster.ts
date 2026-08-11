import type { GameState, PlayerState, SubteamMap } from '@arena-brain/shared';
import { SUBTEAM_SIZE } from '@arena-brain/shared';
import { isEliminated, teamEliminated } from './elimination.js';

/**
 * Who is who in the lobby, derived once per tick.
 *
 * The `team` string on a Live Client player is a per-round SIDE assignment, not
 * an identity. Between rounds every player reports the same value; during
 * combat the lobby splits into two sides that each contain SEVERAL trios
 * (observed 9/9, 12/6 and 15/3 splits in one real game). Grouping by it
 * therefore produced 8-11 "teammates" during any combat round and silently
 * dropped half the lobby from the enemy pool — so it is never read here.
 *
 * Real grouping comes from `SubteamTracker`, which recovers the trios by
 * clustering across many observed splits (see types/subteams.ts). Until it
 * converges, the LCU champ-select duo is the only known teammate.
 *
 * Identity and grouping must not be conflated:
 *  - `enemies` is always trustworthy: everyone minus self minus known teammates.
 *  - `teammates` comes from the closed subteam cell, else the LCU duo, else empty.
 *  - `groupingKnown` gates only per-enemy-team claims, never identity rules.
 *    Failing identity closed before convergence would disable counter-play for
 *    the first three rounds of every game.
 */

export interface EnemySubteam {
  /** Stable label for this trio ('T1'...'T6'). */
  teamKey: string;
  members: PlayerState[];
  /** Every member is out of the game (see engine/elimination.ts). */
  eliminated: boolean;
  aliveCount: number;
}

export interface RosterInfo {
  teammates: PlayerState[];
  enemies: PlayerState[];
  /** True only when EVERY subteam is resolved. Gates per-team claims. */
  groupingKnown: boolean;
  /** Resolved enemy trios. Empty unless `groupingKnown`. */
  enemyTeams: EnemySubteam[];
  /** Enemies whose team is out of the game — excluded from `liveEnemies`. */
  eliminated: PlayerState[];
  /** Enemies still in the game. This is the threat pool. */
  liveEnemies: PlayerState[];
}

export interface RosterOptions {
  /** Champion id of the duo partner, from the LCU champ-select session. */
  duoChampionId?: number;
  /** Recovered subteams, when the tracker has converged. */
  subteams?: SubteamMap;
}

/**
 * Key a player the same way SubteamTracker does. `riotId` is exact; the
 * champion fallback covers bots and the `'unknown'` riotId that normalize.ts
 * emits when Riot omits the name fields. Arena lobbies never contain duplicate
 * champions, so the fallback is still unique.
 */
export function playerKey(p: PlayerState): string {
  return p.riotId !== '' && p.riotId !== 'unknown' ? p.riotId : `#${p.championName}`;
}

export function deriveRoster(gs: GameState, opts: RosterOptions = {}): RosterInfo {
  const me = gs.me ?? gs.players.find((p) => p.isSelf);
  const { duoChampionId, subteams } = opts;
  const usable = subteams !== undefined && !subteams.degraded;

  // Teammates: closed subteam cell first (exact, and gives BOTH partners),
  // then the LCU duo (available from round 1, but only ever one player).
  let teammates: PlayerState[] = [];
  if (usable && subteams.myTeamId !== null) {
    const mine = new Set(subteams.members[subteams.myTeamId] ?? []);
    teammates = gs.players.filter((p) => !p.isSelf && mine.has(playerKey(p)));
  }
  if (teammates.length === 0 && duoChampionId !== undefined && me !== undefined) {
    // Arena lobbies never contain duplicate champions, so championId is a safe
    // join key between the LCU session and Live Client players.
    const partner = gs.players.find((p) => !p.isSelf && p.championId === duoChampionId);
    if (partner !== undefined) teammates = [partner];
  }

  const teammateSet = new Set(teammates);
  const enemies = gs.players.filter((p) => !p.isSelf && !teammateSet.has(p));

  const groupingKnown = usable && subteams.confidence === 'all';

  const enemyTeams: EnemySubteam[] = [];
  if (groupingKnown) {
    const byTeamId = new Map<number, PlayerState[]>();
    for (const enemy of enemies) {
      const id = subteams.teamIdByPlayer[playerKey(enemy)];
      if (id === undefined || id === subteams.myTeamId) continue;
      const existing = byTeamId.get(id);
      if (existing) existing.push(enemy);
      else byTeamId.set(id, [enemy]);
    }
    // Sorted by id so team labels are stable across ticks — a threat reason
    // that renames the same trio between rounds reads as a different trio.
    for (const [id, members] of [...byTeamId.entries()].sort((a, b) => a[0] - b[0])) {
      enemyTeams.push({
        teamKey: `T${id + 1}`,
        members,
        eliminated: teamEliminated(members),
        aliveCount: members.filter((m) => !isEliminated(m)).length,
      });
    }
  }

  /*
   * Elimination is per-PLAYER when grouping is unknown and per-TEAM once it is
   * known. The team rule is the correct one — a trio with one member still
   * standing is still a threat, and that member's two dead partners must not
   * be dropped from the profile. Before convergence there are no teams to ask,
   * so the per-player test is the best available approximation and is still a
   * strict improvement over counting every corpse forever.
   */
  let eliminated: PlayerState[];
  if (groupingKnown) {
    const out = new Set<PlayerState>();
    for (const team of enemyTeams) {
      if (team.eliminated) for (const m of team.members) out.add(m);
    }
    eliminated = enemies.filter((e) => out.has(e));
  } else {
    eliminated = enemies.filter(isEliminated);
  }
  const eliminatedSet = new Set(eliminated);
  const liveEnemies = enemies.filter((e) => !eliminatedSet.has(e));

  return { teammates, enemies, groupingKnown, enemyTeams, eliminated, liveEnemies };
}

/** Live enemy trios, highest kills first. Empty unless grouping is known. */
export function liveEnemyTeams(roster: RosterInfo): EnemySubteam[] {
  return roster.enemyTeams
    .filter((t) => !t.eliminated)
    .sort(
      (a, b) =>
        teamKills(b) - teamKills(a) || b.aliveCount - a.aliveCount || a.teamKey.localeCompare(b.teamKey),
    );
}

export function teamKills(team: EnemySubteam): number {
  return team.members.reduce((sum, m) => sum + m.scores.kills, 0);
}

/** Sanity guard shared by the tracker and its tests. */
export function isTrioShapedLobby(playerCount: number): boolean {
  return playerCount >= SUBTEAM_SIZE && playerCount % SUBTEAM_SIZE === 0;
}
