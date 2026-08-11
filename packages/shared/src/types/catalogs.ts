/** Patch-versioned static data catalogs (CommunityDragon + DDragon derived). */
import type { CapabilityProfile } from './capabilities.js';

export type AugmentRarity = 'silver' | 'gold' | 'prismatic' | 'event';

export interface AugmentInfo {
  id: number;
  /** Internal name id from CDragon, e.g. "CookieMonster" */
  apiName: string;
  /** Display name, e.g. "Feel the Burn" */
  name: string;
  /** normalizeSearchName(name) — the OCR matcher dictionary key */
  searchName: string;
  rarity: AugmentRarity;
  description?: string;
  iconPath?: string;
  /** Curated effect tags from data/tags/augments.yaml (empty = neutral) */
  tags: string[];
  /**
   * Curated capability profile from data/tags/capabilities.yaml — what this
   * augment gives the build, what multiplies it, and what it is inert
   * without. Absent = no curated interaction data; the engine then scores it
   * exactly as it did before the graph existed.
   */
  capabilities?: CapabilityProfile;
  /**
   * Provenance of `tags`: hand-reviewed YAML vs derived from CDragon markup.
   * Catalog/engine-internal only — the view-model schema never carries it.
   */
  /**
   * 'curated'  — a human reviewed the augment's own effect text (data/tags/augments.yaml)
   * 'derived'  — mined from CDragon markup
   * 'inferred' — authored from Arena domain knowledge for augments whose effect text
   *              is published NOWHERE (not CDragon, not the LCU). Weaker evidence than
   *              the other two by construction, kept distinguishable so it can be
   *              audited and replaced the moment real text becomes available.
   */
  tagSource?: 'curated' | 'derived' | 'inferred';
}

/** @see AugmentInfo.capabilities — same graph, items and augments interoperate. */
export type ArenaItemKind =
  | 'prismatic'
  | 'legendary'
  | 'boots'
  | 'starter'
  | 'consumable'
  | 'anvil'
  | 'other';

export interface ArenaItemInfo {
  id: number;
  name: string;
  searchName: string;
  gold: number;
  kind: ArenaItemKind;
  /** DDragon item tags plus curated tags from data/tags/items.yaml */
  tags: string[];
  /**
   * Curated capability profile from data/tags/item-capabilities.yaml. Shares
   * the augment vocabulary on purpose: an item's on-hit passive is the payload
   * an augment's on-hit re-proc multiplies, and the reverse.
   */
  capabilities?: CapabilityProfile;
}

/** Closed vocabulary for engage pattern — compliance-tested like the tag vocabulary. */
export const ENGAGE_PATTERNS = [
  'diver',
  'poke',
  'skirmisher',
  'artillery',
  'assassin',
  'tank-frontline',
  'enchanter',
] as const;
export type EngagePattern = (typeof ENGAGE_PATTERNS)[number];

export const SCALING_SHAPES = ['early', 'mid', 'late', 'flat'] as const;
export type ScalingShape = (typeof SCALING_SHAPES)[number];

/** Arena meta strength folded in from OP.GG's all-champions endpoint at build time. */
export interface ChampionMeta {
  tier: number | null;
  rank: number | null;
  pickRate: number | null;
  banRate: number | null;
  avgPlace: number | null;
  top1Rate: number | null;
  plays: number | null;
}

/**
 * Per-champion combat-profile baseline, generated from DDragon champion.json
 * `info` + tags. The optional block below is the derived Arena profile: kit
 * booleans text-mined from championFull.json passive+spell descriptions, and
 * meta strength from opgg-all. All optional so pre-profile snapshots (and the
 * many test fixtures) remain valid — consumers must treat absence as "unknown",
 * never as false-with-confidence.
 */
export interface ChampionBaseline {
  /** numeric champion key from DDragon ("key" field) */
  championId: number;
  /** DDragon id, e.g. "MissFortune" */
  ddragonId: string;
  name: string;
  searchName: string;
  /** all 0..1 */
  ap: number;
  ad: number;
  tank: number;
  heal: number;
  cc: number;

  /** DDragon class tags verbatim: Fighter/Mage/Assassin/Tank/Support/Marksman */
  classes?: string[];
  /** kit booleans mined from championFull.json passive+spells text */
  hasHardCc?: boolean;
  hasDash?: boolean;
  hasShield?: boolean;
  hasHeal?: boolean;
  hasExecute?: boolean;
  hasTrueDamage?: boolean;
  hasSustainVamp?: boolean;
  hasInvuln?: boolean;
  damageType?: 'AD' | 'AP' | 'mixed';
  /**
   * DDragon `stats.attackrange`. The only exact melee/ranged signal available:
   * `engage` is a six-line class-tag ladder (1 of 233 champions lands in
   * 'artillery', Jinx reads as 'skirmisher'), while this is a number Riot
   * ships. Optional like the rest of the derived block — absent means UNKNOWN,
   * never melee, so every consumer must test `!== undefined` explicitly.
   */
  attackRange?: number;
  engage?: EngagePattern;
  scalingShape?: ScalingShape;
  meta?: ChampionMeta;
}

export interface Catalogs {
  patch: string;
  augments: AugmentInfo[];
  items: ArenaItemInfo[];
  champions: ChampionBaseline[];
}

/** Canonical normalization used by catalogs AND the OCR fuzzy matcher. */
export function normalizeSearchName(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}
