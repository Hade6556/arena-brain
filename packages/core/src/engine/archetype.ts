import { findShard } from '@arena-brain/shared';
import type { EffectTag, PickRecord } from '@arena-brain/shared';
import type { EngineContext } from './rules.js';

/*
 * Build-archetype detection: turns the live build signals the engine has —
 * owned item tags from DDragon, real resist/HP numbers from the Live Client,
 * and the match's PICK HISTORY (ctx.pickHistory: items exactly, augments via
 * elimination/tray inference) — into a named direction like "Unkillable".
 * The resist threshold remains as the last-resort fallback for augments the
 * history missed (unresolved sets, uncurated tags): tank augments show up in
 * myStats even when neither items nor picks say "tank".
 */

export interface BuildArchetype {
  key: 'crit' | 'ap' | 'onhit' | 'tank';
  /** Player-facing label ("Unkillable", "Crit carry", ...). */
  label: string;
  /** Vocabulary tags this build wants more of. */
  tags: EffectTag[];
}

const ARCHETYPES: Record<BuildArchetype['key'], BuildArchetype> = {
  crit: { key: 'crit', label: 'Crit carry', tags: ['crit', 'ad'] },
  ap: { key: 'ap', label: 'AP burst', tags: ['ap', 'magicpen'] },
  onhit: { key: 'onhit', label: 'On-hit shredder', tags: ['onhit', 'attackspeed'] },
  tank: {
    key: 'tank',
    label: 'Unkillable',
    tags: ['tank', 'armor', 'mr', 'health', 'shield', 'sustain'],
  },
};

/** DDragon item tags that read as "building tanky". */
const TANK_ITEM_TAGS = ['Armor', 'SpellBlock', 'Health'];
/** Combined armor+MR at/above this reads as a tank build regardless of items. */
const TANK_RESISTS_THRESHOLD = 220;
/** Items sharing a damage identity before the build counts as committed to it. */
const COMMIT_ITEM_COUNT = 2;

function countItemsTagged(ctx: EngineContext, tags: string[]): number {
  let n = 0;
  for (const item of ctx.me?.items ?? []) {
    const info = ctx.catalogs.items.find((c) => c.id === item.itemId);
    if (info !== undefined && tags.some((t) => info.tags.includes(t))) n += 1;
  }
  return n;
}

function tagsForPickId(ctx: EngineContext, kind: PickRecord['kind'], id: number): string[] {
  if (kind === 'stat-anvil') return findShard(id)?.tags ?? [];
  if (kind === 'augment') return ctx.catalogs.augments.find((a) => a.id === id)?.tags ?? [];
  return ctx.catalogs.items.find((i) => i.id === id)?.tags ?? [];
}

function pickCarriesTag(ctx: EngineContext, kind: PickRecord['kind'], id: number, tags: EffectTag[]): boolean {
  const pickTags = tagsForPickId(ctx, kind, id);
  return tags.some((t) => pickTags.includes(t));
}

/**
 * Shard picks are direction hints, not build commitments (shard tags exist
 * for demand-side ranking — see shards.ts), so they count at half weight: one
 * shard alone cannot fire a continuation rule, two agreeing shards can.
 */
const SHARD_PICK_WEIGHT = 0.5;

/**
 * Certainty-weighted count of AUGMENT and SHARD picks carrying any of `tags`.
 * Item-kind picks are deliberately EXCLUDED: the purchased item already
 * counts through the inventory (countItemsTagged / myItemTagCount), and
 * counting its pick record again would double it — an anvil-acquired item
 * would commit an archetype a shop-bought identical item would not.
 * Counted per pick, not per tag: a pick tagged [tank, armor] adds ~1.
 * Resolved pick: + its certainty. Unresolved: each matching candidate adds
 * 1/(candidates + unknownSlots). Neutral (0) without pickHistory.
 */
export function pickedTagWeight(ctx: EngineContext, tags: EffectTag[]): number {
  let weight = 0;
  for (const pick of ctx.pickHistory?.picks ?? []) {
    if (pick.kind !== 'augment' && pick.kind !== 'stat-anvil') continue;
    const kindScale = pick.kind === 'stat-anvil' ? SHARD_PICK_WEIGHT : 1;
    if (pick.resolvedId !== undefined) {
      if (pickCarriesTag(ctx, pick.kind, pick.resolvedId, tags)) {
        weight += kindScale * pick.certainty;
      }
      continue;
    }
    const options = pick.candidates.length + pick.unknownSlotCount;
    if (options === 0) continue;
    const matching = pick.candidates.filter((c) =>
      pickCarriesTag(ctx, pick.kind, c.id, tags),
    ).length;
    weight += (kindScale * matching) / options;
  }
  return weight;
}

export interface PickAnchor {
  name: string;
  round: number | null;
}

/**
 * The highest-certainty RESOLVED AUGMENT pick carrying one of `tags` — the
 * pick a reason line may NAME. Resolved only: a 1-in-3 guess must never be
 * quoted back at the player as fact. Augments only: "Builds on Critical
 * Shard" reads as nonsense (shards are stat dust, not build anchors), and
 * item picks already speak through the own-build/inventory reasons.
 */
export function anchorPickForTag(ctx: EngineContext, tags: EffectTag[]): PickAnchor | null {
  let best: PickRecord | null = null;
  for (const pick of ctx.pickHistory?.picks ?? []) {
    if (pick.kind !== 'augment') continue;
    if (pick.resolvedId === undefined || pick.resolvedName === undefined) continue;
    if (!pickCarriesTag(ctx, pick.kind, pick.resolvedId, tags)) continue;
    if (best === null || pick.certainty > best.certainty) best = pick;
  }
  return best !== null ? { name: best.resolvedName!, round: best.round } : null;
}

export function detectArchetype(ctx: EngineContext): BuildArchetype | null {
  // Items and picks pull toward the same commitment threshold: one crit item
  // plus one resolved crit augment reads as a committed crit build.
  const counts: Array<[BuildArchetype['key'], number]> = [
    ['crit', countItemsTagged(ctx, ['CriticalStrike']) + pickedTagWeight(ctx, ARCHETYPES.crit.tags)],
    ['ap', countItemsTagged(ctx, ['SpellDamage']) + pickedTagWeight(ctx, ARCHETYPES.ap.tags)],
    ['onhit', countItemsTagged(ctx, ['AttackSpeed']) + pickedTagWeight(ctx, ARCHETYPES.onhit.tags)],
    ['tank', countItemsTagged(ctx, TANK_ITEM_TAGS) + pickedTagWeight(ctx, ARCHETYPES.tank.tags)],
  ];

  // Damage identities listed first win ties: two crit items + two tank items
  // is a crit carry buying survivability, not a tank.
  let best: [BuildArchetype['key'], number] | null = null;
  for (const entry of counts) {
    if (entry[1] >= COMMIT_ITEM_COUNT && (best === null || entry[1] > best[1])) best = entry;
  }
  if (best !== null) return ARCHETYPES[best[0]];

  const armor = ctx.myStats?.['armor'];
  const mr = ctx.myStats?.['magicResist'];
  if (
    typeof armor === 'number' &&
    typeof mr === 'number' &&
    armor + mr >= TANK_RESISTS_THRESHOLD
  ) {
    return ARCHETYPES.tank;
  }
  return null;
}

/**
 * One-line build-direction hint for the offer panel. Committed build wins;
 * before commitment (early rounds) the champion's kit suggests a meta
 * direction instead; mid-game with no signal stays quiet.
 */
export function buildHint(ctx: EngineContext): string | null {
  const archetype = detectArchetype(ctx);
  if (archetype !== null) {
    const anchor = anchorPickForTag(ctx, archetype.tags);
    if (anchor !== null) {
      const round = anchor.round !== null ? ` (R${anchor.round})` : '';
      return `Your build: ${archetype.label} — building on ${anchor.name}${round}`;
    }
    return `Your build: ${archetype.label} — matching picks boosted`;
  }
  if (ctx.round !== null && ctx.round > 3) return null;

  const profile = ctx.champProfile;
  if (profile === undefined) return null;
  const classes = profile.classes ?? [];
  if (classes.includes('Marksman')) return 'Meta direction: On-hit / Crit carry';
  if (classes.includes('Tank') || profile.tank >= 0.6) return 'Meta direction: Unkillable';
  if (profile.damageType === 'AP') return 'Meta direction: AP burst';
  if (profile.damageType === 'AD') return 'Meta direction: AD carry';
  return null;
}
