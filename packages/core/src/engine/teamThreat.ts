import type { CompProfile, EnemyIntel, TeamThreat } from '@arena-brain/shared';
import type { EngineContext } from './rules.js';

/*
 * Per-team threat reasoning — Layers 2 and 3 of the counter model.
 *
 * Layer 1 (the kill-weighted lobby mix) lives in compProfile.ts and feeds the
 * existing aggregate rules. It answers "what is this lobby made of". These two
 * answer the questions a mean cannot:
 *
 *   Layer 2, PREVALENCE — "k of the n teams left have this shape". Round
 *   pairings are not observable before a round starts (the payload carries the
 *   number of live fights but not the matching), so k/n is LITERALLY the
 *   probability that the trio you draw next has that shape. That is the honest
 *   claim, and it is exactly the one averaging destroys.
 *
 *   Layer 3, APEX — "the team most likely to still be there at the end". The
 *   kill-leading live team, named. Measured on a real game: from gameTime 120
 *   onward the kill leader was the trio that actually won, and it was 76% AD
 *   while the lobby average read 55%.
 *
 * Both gate on grouping === 'all'. Before the subteam tracker converges
 * (~round 3-4) they fire nothing and the engine behaves exactly as it did.
 */

/**
 * Per-TEAM thresholds, from the measured bimodality of real trio profiles:
 * mixed trios cluster at 0.455-0.545 on the damage axes while monocultures sit
 * at 0.765+. 0.62 sits in the empty middle with headroom on both sides.
 *
 * Any damage threshold above 0.5 also makes ap-heavy and ad-heavy structurally
 * mutually exclusive for a single team (finalizeProfile guarantees ap+ad <= 1),
 * which is the property that stops this becoming a permanent +armor +MR wash.
 */
export const TEAM_DAMAGE_THRESHOLD = 0.62;
export const TEAM_TANK_THRESHOLD = 0.6;
export const TEAM_CC_THRESHOLD = 0.6;
/**
 * Healing is lower than the lobby rule's 0.5: the highest per-trio healing
 * observed in the corpus was 0.52, with most real trios at 0.40-0.46, so a
 * 0.5 gate would never fire at trio scale.
 */
export const TEAM_HEAL_THRESHOLD = 0.45;

export type TeamShape = 'ad' | 'ap' | 'tanky' | 'cc' | 'healing';

export function teamHasShape(team: TeamThreat, shape: TeamShape): boolean {
  const p: CompProfile = team.profile;
  switch (shape) {
    case 'ad':
      return p.adShare > TEAM_DAMAGE_THRESHOLD;
    case 'ap':
      return p.apShare > TEAM_DAMAGE_THRESHOLD;
    case 'tanky':
      return p.tankiness > TEAM_TANK_THRESHOLD;
    case 'cc':
      return p.cc > TEAM_CC_THRESHOLD;
    case 'healing':
      return p.healing > TEAM_HEAL_THRESHOLD;
  }
}

/** Enemy teams still in the game. Empty unless grouping resolved. */
export function liveTeams(intel: EnemyIntel | null): TeamThreat[] {
  if (intel === null || intel.grouping !== 'all') return [];
  return intel.teams.filter((t) => !t.eliminated);
}

export interface Prevalence {
  /** Teams with the shape. */
  k: number;
  /** Live teams total. */
  n: number;
  /** k/n — the chance the next trio you fight has this shape. */
  share: number;
}

export function prevalence(ctx: EngineContext, shape: TeamShape): Prevalence {
  const teams = liveTeams(ctx.intel);
  const n = teams.length;
  const k = teams.filter((t) => teamHasShape(t, shape)).length;
  return { k, n, share: n > 0 ? k / n : 0 };
}

/**
 * Prevalence fires only with at least two live teams AND at least two of them
 * sharing the shape. Below that the claim is either not probabilistic (one
 * team left — that is Layer 3's job, and hedged language there would be
 * absurd) or too thin to move a pick.
 */
export function prevalenceFires(p: Prevalence): boolean {
  return p.n >= 2 && p.k >= 2;
}

/**
 * The team most likely to still be standing at the end: most kills among live
 * teams, tie-broken by surviving members then by label so it is stable.
 */
export function apexTeam(ctx: EngineContext): TeamThreat | null {
  const teams = liveTeams(ctx.intel);
  if (teams.length === 0) return null;
  return [...teams].sort(
    (a, b) => b.kills - a.kills || b.aliveCount - a.aliveCount || a.teamKey.localeCompare(b.teamKey),
  )[0]!;
}

/** "Jhin + Urgot + Yorick" — reason lines name real champions, never labels. */
export function teamName(team: TeamThreat): string {
  return team.champions.join(' + ');
}

/**
 * Prefix for an apex reason. With one team left the probabilistic framing is
 * wrong — you know exactly who you are fighting.
 */
export function apexPrefix(ctx: EngineContext, team: TeamThreat): string {
  return liveTeams(ctx.intel).length === 1
    ? `Last team standing: ${teamName(team)}`
    : `${teamName(team)} (${team.kills} kills)`;
}
