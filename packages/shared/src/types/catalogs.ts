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

/** Per-champion combat-profile baseline, generated from DDragon champion.json `info` + tags. */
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
