import type { EffectTag } from '@arena-brain/shared';
import type { EngineContext } from './rules.js';

/*
 * Build-archetype detection: turns the live build signals the engine already
 * has (owned item tags from DDragon, real resist/HP numbers from the Live
 * Client) into a named direction like "Unkillable". Owned augments are not
 * observable (no Riot API exposes them), so items + stats are the whole
 * signal — which is also why the resist threshold exists: tank augments show
 * up in myStats even though the items may not say "tank".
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

export function detectArchetype(ctx: EngineContext): BuildArchetype | null {
  const counts: Array<[BuildArchetype['key'], number]> = [
    ['crit', countItemsTagged(ctx, ['CriticalStrike'])],
    ['ap', countItemsTagged(ctx, ['SpellDamage'])],
    ['onhit', countItemsTagged(ctx, ['AttackSpeed'])],
    ['tank', countItemsTagged(ctx, TANK_ITEM_TAGS)],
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
