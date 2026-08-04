/**
 * Stat priors per champion (transformed from OP.GG or bundled snapshot).
 *
 * POLICY NOTE: `winInternal` (raw win share) may ONLY be consumed inside
 * packages/core/src/engine for scoring. It must never reach OverlayViewModel —
 * Riot policy forbids displaying win rates for Arena augments/items.
 * The view-model zod schema is strict and a test enforces the firewall.
 */

export interface AugmentPrior {
  id: number;
  plays: number;
  pickRate: number;
  /** average placement 1..6 (3x6) or 1..8 (2v2), lower is better */
  avgPlace: number;
  /** share of games finishing 1st, 0..1 */
  top1Rate: number;
  /** engine-internal only — see policy note */
  winInternal?: number;
}

export interface ItemPrior {
  id: number;
  plays: number;
  pickRate: number;
  avgPlace: number;
  top1Rate?: number;
  winInternal?: number;
}

/** A full meta 3-item build (OP.GG core_items row), kept intact so the engine
 * can tell "this offered item completes the build you already started". */
export interface CoreComboPrior {
  ids: number[];
  plays: number;
  avgPlace: number;
  top1Rate: number;
}

export interface SynergyPrior {
  /** teammate champion id */
  championId: number;
  plays: number;
  avgPlace: number;
}

export type StatsSource = 'opgg' | 'snapshot' | 'none';

export interface ChampionStatPriors {
  championId: number;
  patch: string;
  fetchedAt: number;
  source: StatsSource;
  augments: AugmentPrior[];
  prismItems: ItemPrior[];
  coreItems: ItemPrior[];
  /** Optional so pre-existing caches/snapshots stay loadable. */
  coreCombos?: CoreComboPrior[];
  boots: ItemPrior[];
  starterItems: ItemPrior[];
  synergies: SynergyPrior[];
}

export interface StatsProvider {
  getPriors(championId: number, patch: string): Promise<ChampionStatPriors | null>;
}
