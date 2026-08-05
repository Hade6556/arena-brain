/**
 * Arena Stat Anvil shards.
 *
 * These are NOT in DDragon item.json or the CommunityDragon augment list, so
 * unlike augments and items they cannot be fetched — they are a small, fixed,
 * slowly-changing set and live here as data. Without them a Stat Anvil offer
 * OCRs perfectly ("Armor Shard" at 0.96 confidence) and then matches nothing,
 * which is exactly how v0.2.1 behaved: the scanner found zero matches and
 * returned null, so no panel appeared at all.
 *
 * `tags` deliberately reuse the vocabulary CONTEXT_RULES already boosts
 * (packages/core/src/engine/rules.ts) — 'mr' under ap-threat, 'armor' under
 * ad-threat, 'ad'/'ap'/'attackspeed' under the own-build rules — so shards rank
 * against lobby composition with no extra scoring code.
 *
 * IDs sit in a private 9_000_000+ range that cannot collide with Riot item or
 * augment IDs.
 */

import type { EffectTag } from './tags.js';

export interface ShardInfo {
  id: number;
  name: string;
  searchName: string;
  tags: EffectTag[];
}

/**
 * Names verified against real captures (recordings 20260804-055957 /
 * 20260804-085141) or the in-game "You received ..." chat lines in them.
 *
 * Tags for Might and Unbreakable are inferred from their stat profile rather
 * than observed text — adjust here if they rank oddly; nothing else needs to
 * change.
 */
export const STAT_SHARDS: ShardInfo[] = [
  { id: 9_000_001, name: 'Attack Damage Shard', searchName: 'attack damage shard', tags: ['ad', 'statanvil', 'earlygame'] },
  { id: 9_000_002, name: 'Ability Power Shard', searchName: 'ability power shard', tags: ['ap', 'statanvil', 'earlygame'] },
  { id: 9_000_003, name: 'Attack Speed Shard', searchName: 'attack speed shard', tags: ['attackspeed', 'onhit', 'statanvil', 'earlygame'] },
  { id: 9_000_004, name: 'Armor Shard', searchName: 'armor shard', tags: ['armor', 'statanvil'] },
  { id: 9_000_005, name: 'Magic Resist Shard', searchName: 'magic resist shard', tags: ['mr', 'statanvil'] },
  { id: 9_000_006, name: 'Health Shard', searchName: 'health shard', tags: ['health', 'statanvil'] },
  { id: 9_000_007, name: 'Swiftness Shard', searchName: 'swiftness shard', tags: ['movement', 'statanvil'] },
  { id: 9_000_008, name: 'Might Shard', searchName: 'might shard', tags: ['ad', 'ap', 'statanvil'] },
  { id: 9_000_009, name: 'Unbreakable Shard', searchName: 'unbreakable shard', tags: ['armor', 'mr', 'statanvil'] },
  { id: 9_000_010, name: 'Two Random Shards', searchName: 'two random shards', tags: ['statanvil', 'random'] },
  // Observed in recordings/20260804-055957/shot-758117.png ("+15 Magic
  // Penetration", Stat Anvil pill) — missing from the original 10-entry set.
  { id: 9_000_011, name: 'Magic Penetration Shard', searchName: 'magic penetration shard', tags: ['magicpen', 'ap', 'statanvil'] },
  // Both read verbatim off live stat anvils on 2026-08-04 (main.log "offer
  // detected" rawText at score-1 OCR confidence) and matched nothing.
  { id: 9_000_012, name: 'Lethality Shard', searchName: 'lethality shard', tags: ['armorpen', 'ad', 'statanvil'] },
  { id: 9_000_013, name: 'Critical Shard', searchName: 'critical shard', tags: ['crit', 'statanvil'] },
  // Rare conditional shard (10+ stat anvils bought, no shop items): amplifies
  // ALL current and future stat shards by a random 20-100%. Read live on
  // 2026-08-04; effect verified against the LoL wiki Stat Bonus page.
  { id: 9_000_014, name: 'Shardholder Value Shard', searchName: 'shardholder value shard', tags: ['statanvil', 'scaling', 'random'] },
];

export function findShard(id: number): ShardInfo | undefined {
  return STAT_SHARDS.find((s) => s.id === id);
}

/** True when the id came from this catalog rather than Riot's. */
export function isShardId(id: number): boolean {
  return id >= 9_000_000 && id < 10_000_000;
}
