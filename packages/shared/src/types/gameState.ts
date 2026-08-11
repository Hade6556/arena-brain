/** Normalized, immutable per-tick snapshot produced by core/state/normalize. */
import type { SubteamConfidence } from './subteams.js';

export interface PlayerItemState {
  itemId: number;
  slot: number;
  count: number;
  price: number;
}

export interface PlayerScores {
  kills: number;
  deaths: number;
  assists: number;
  creepScore: number;
  wardScore: number;
}

export interface PlayerState {
  /** "GameName#TAG" when available, else summoner name */
  riotId: string;
  championName: string;
  /** resolved via catalogs; undefined if unknown champion name */
  championId?: number;
  /** raw `team` string from the API (Arena semantics unverified — keep raw) */
  team: string;
  level: number;
  isBot: boolean;
  isDead: boolean;
  respawnTimer: number;
  items: PlayerItemState[];
  scores: PlayerScores;
  isSelf: boolean;
}

export interface ActivePlayerState {
  riotId: string;
  level: number;
  currentGold: number;
  /** numeric subset of championStats (attackDamage, abilityPower, armor, ...) */
  championStats: Record<string, number>;
}

export type LiveClientStatus = 'waiting' | 'wrong-mode' | 'live';

export interface GameState {
  gameMode: string;
  gameTime: number;
  mapNumber?: number;
  players: PlayerState[];
  /** convenience pointer into players (isSelf) */
  me?: PlayerState;
  activePlayer?: ActivePlayerState;
  events: Array<{ id: number; name: string; time: number }>;
  /** Clock.now() at normalization time */
  receivedAt: number;
}

export type Phase = 'UNKNOWN' | 'SHOP' | 'COMBAT';

export type RoundConfidence = 'high' | 'medium' | 'low';

export interface RoundEstimate {
  round: number | null;
  confidence: RoundConfidence;
}

/** Enemy composition profile — all components 0..1. */
export interface CompProfile {
  apShare: number;
  adShare: number;
  tankiness: number;
  healing: number;
  cc: number;
}

/**
 * What the ENEMY build does to MY build.
 *
 * `CompProfile` answers "what are they made of" (AP/AD/tanky/healy) and drives
 * the classic counter picks. These four answer the sharper question — which of
 * MY options they have already invalidated. Kept separate rather than widened
 * into CompProfile because that type flows into the view model and every test
 * fixture, and none of these are composition shares.
 *
 * All 0..1.
 */
export interface CounterAxes {
  /** Their anti-heal. High = my lifesteal/heal picks are cut. */
  antiheal: number;
  /** Their penetration and shred. High = my resist shards buy less. */
  penetration: number;
  /** Their shields and heal-amp. High = my burst gets absorbed. */
  shielding: number;
  /** 1 = burst spikes (shields/HP answer it), 0 = sustained DPS (armor does). */
  burstiness: number;
}

export const NEUTRAL_COUNTER_AXES: CounterAxes = {
  antiheal: 0,
  penetration: 0,
  shielding: 0,
  burstiness: 0.5,
};

export interface TeamThreat {
  /** Stable subteam label ('T1'...'T6'), or 'unknown' before grouping resolves. */
  teamKey: string;
  champions: string[];
  kills: number;
  profile: CompProfile;
  axes: CounterAxes;
  eliminated: boolean;
  aliveCount: number;
}

export interface EnemyIntel {
  overall: CompProfile;
  overallAxes: CounterAxes;
  teams: TeamThreat[];
  /** Enemy teams still in the game. 0 when grouping has not resolved. */
  liveTeamCount: number;
  /** How much of the lobby grouping is resolved — gates every per-team rule. */
  grouping: SubteamConfidence;
}
