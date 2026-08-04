/** Patch-versioned static data catalogs (CommunityDragon + DDragon derived). */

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
   * Provenance of `tags`: hand-reviewed YAML vs derived from CDragon markup.
   * Catalog/engine-internal only — the view-model schema never carries it.
   */
  tagSource?: 'curated' | 'derived';
}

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
