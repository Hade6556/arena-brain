/** Normalized, immutable per-tick snapshot produced by core/state/normalize. */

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

export interface TeamThreat {
  /** raw team key grouping players */
  teamKey: string;
  champions: string[];
  kills: number;
  profile: CompProfile;
}

export interface EnemyIntel {
  overall: CompProfile;
  teams: TeamThreat[];
}
