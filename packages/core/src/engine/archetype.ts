import { findShard } from '@arena-brain/shared';
import type { EffectTag, PickRecord } from '@arena-brain/shared';
import type { EngineContext } from './rules.js';
import { findAugment, findItem } from './catalogIndex.js';
import { championSeed } from './championSeed.js';

/*
 * Build-archetype detection: turns the live build signals the engine has —
 * owned item tags from DDragon, real resist/HP numbers from the Live Client,
 * and the match's PICK HISTORY (ctx.pickHistory: items exactly, augments via
 * elimination/tray inference) — into a named direction like "Unkillable".
 *
 * ARCHETYPE_TABLE is the single source of truth for build identities: each
 * row drives detection here AND generates this archetype's pick-theme,
 * own-build and anti-synergy rules in rules.ts (archetypeRules). Adding a
 * build direction is one new row, nothing else.
 */

export type ArchetypeKey =
  | 'crit'
  | 'ap'
  | 'onhit'
  | 'burn'
  | 'drain'
  | 'enchanter'
  | 'tank'
  | 'move';

export interface BuildArchetype {
  key: ArchetypeKey;
  /** Player-facing label ("Unkillable", "Crit carry", ...). */
  label: string;
  /** Vocabulary tags this build wants more of. */
  tags: EffectTag[];
  /**
   * 'committed' — read from real inventory / pick / live-stat evidence.
   * 'seeded'    — inferred from the champion's kit alone, no build evidence.
   *
   * Callers making a claim about the player's BUILD ("Synergizes with your
   * crit build") must require 'committed': saying that at round 1, when the
   * player owns nothing, is simply false. Callers that only need a direction
   * may accept either.
   */
  source: 'committed' | 'seeded';
}

/**
 * A table row. Omits `source` deliberately: provenance is a property of a
 * DETECTION, not of the archetype definition — the same row is reached both by
 * committed evidence and by a champion seed.
 */
export interface ArchetypeSpec extends Omit<BuildArchetype, 'source'> {
  /**
   * Item tags (DDragon and/or curated) that count toward commitment through
   * the inventory. Empty = picks-only: the identity has no item signal that
   * wouldn't misattribute (burn's only tagged items are tank items; enchanter
   * augments have no item counterpart).
   */
  itemTags: readonly string[];
  /** Combined item count + pick weight at which the build reads committed. */
  commitAt: number;
  /** Boosts shared by this archetype's pick-theme and own-build rules. */
  tagBoosts: Partial<Record<EffectTag, number>>;
  /**
   * Emits a pick-history continuation rule ("Builds on X (R4 pick)").
   * `tags` narrows the TRIGGER below the detection tags when the broad set
   * would fire the theme off adjacent picks (a flat-AD pick is evidence for
   * an AD build, not a reason to call three crit cards "your crit build").
   */
  pickTheme?: { id: string; threshold: number; fallback: string; tags?: EffectTag[] };
  /** Emits an own-build rule firing while this archetype is detected. */
  ownBuild?: { id: string; reason: string };
  /** Emits an anti-synergy rule (items >= 2 or pick weight >= 1.5). */
  avoid?: {
    id: string;
    tagPenalties: Partial<Record<EffectTag, number>>;
    reason: string;
  };
  /** Last-resort detection from live champion stats (tank resists only). */
  statsFallback?: (myStats: Record<string, number>) => boolean;
}

/** Combined armor+MR at/above this reads as a tank build regardless of items. */
export const TANK_RESISTS_THRESHOLD = 220;
/** Items sharing an identity before the build counts as committed to it. */
const DEFAULT_COMMIT = 2;
/**
 * Picks-only archetypes commit on pick weight alone: two resolved augments
 * at typical certainty (~0.9 each) clear this; one alone never does.
 */
const PICKS_ONLY_COMMIT = 1.6;

/*
 * Table order IS the tie-break: the first row to strictly out-count the rest
 * wins (see detectArchetype). Ordering rationale:
 *   1-3. crit/ap/onhit — item-committed damage identities first: two crit
 *        items + two tank items is a crit carry buying survivability.
 *   4.   burn — a damage identity, but picks-only (softer evidence).
 *   5.   drain — hybrid fighter identity; before tank so BotRK + Spirit
 *        Visage reads drain, not tank.
 *   6.   enchanter — support identity (heal/shield picks + curated
 *        allysupport items); before tank so a pure heal/shield pick line
 *        isn't swallowed by the broad defensive bucket (a real tank has item
 *        evidence pushing its count strictly higher).
 *   7.   tank — the broad defensive bucket, plus the resist fallback: tank
 *        AUGMENTS raise armor/MR without appearing in the item list.
 *   8.   move — dead last, and picks-only (see the row comment): only a
 *        deliberate movement/dash augment line reads as the mobility build.
 */
export const ARCHETYPE_TABLE: readonly ArchetypeSpec[] = [
  {
    key: 'crit',
    label: 'Crit carry',
    tags: ['crit', 'ad'],
    itemTags: ['CriticalStrike'],
    commitAt: DEFAULT_COMMIT,
    tagBoosts: { crit: 12, ad: 5 },
    // Theme trigger stays crit-only: nine snapshot augments carry 'ad'
    // without 'crit', and one of those must not read as a crit build.
    pickTheme: {
      id: 'picks-crit-build',
      threshold: 0.85,
      fallback: 'Continues your crit build',
      tags: ['crit'],
    },
    ownBuild: { id: 'own-crit-build', reason: 'Synergizes with your crit build' },
    avoid: {
      id: 'crit-avoid-ap',
      tagPenalties: { ap: 6 },
      reason: 'Splits stats against your crit build',
    },
  },
  {
    key: 'ap',
    label: 'AP burst',
    tags: ['ap', 'magicpen'],
    itemTags: ['SpellDamage'],
    commitAt: DEFAULT_COMMIT,
    tagBoosts: { ap: 10, magicpen: 6 },
    pickTheme: { id: 'picks-ap-build', threshold: 1.5, fallback: 'Continues your AP build' },
    ownBuild: { id: 'own-ap-build', reason: 'Synergizes with your AP build' },
    avoid: {
      id: 'ap-avoid-ad',
      tagPenalties: { ad: 6, crit: 6 },
      reason: 'Splits stats against your AP build',
    },
  },
  {
    key: 'onhit',
    label: 'On-hit shredder',
    tags: ['onhit', 'attackspeed'],
    itemTags: ['AttackSpeed', 'OnHit', 'onhit'],
    commitAt: DEFAULT_COMMIT,
    tagBoosts: { onhit: 12, attackspeed: 6 },
    pickTheme: { id: 'picks-onhit-build', threshold: 0.85, fallback: 'Continues your on-hit build' },
    ownBuild: { id: 'own-onhit', reason: 'Synergizes with your on-hit build' },
  },
  {
    // Picks-only: the only burn-tagged ITEMS (Sunfire, Hollow Radiance) are
    // tank items — counting them would read a Sunfire tank as a burn mage.
    key: 'burn',
    label: 'Burn mage',
    tags: ['burn', 'dot'],
    itemTags: [],
    commitAt: PICKS_ONLY_COMMIT,
    tagBoosts: { burn: 12, dot: 10, ap: 4 },
    pickTheme: { id: 'picks-burn-build', threshold: 0.85, fallback: 'Continues your burn build' },
  },
  {
    // Detection deliberately excludes 'heal': heal augments are dominated by
    // ally-healing enchanter effects, and counting them would mislabel an
    // enchanter as a drain fighter. Heal still appears in the boosts.
    // itemTags exclude curated 'sustain' for the mirror reason: on the item
    // side that tag sits on tank regen statlines (Spirit Visage, Unending
    // Despair) — every genuine drain item already carries LifeSteal/SpellVamp.
    key: 'drain',
    label: 'Drain fighter',
    tags: ['sustain'],
    itemTags: ['LifeSteal', 'SpellVamp'],
    commitAt: DEFAULT_COMMIT,
    tagBoosts: { sustain: 12, heal: 6, health: 4 },
    pickTheme: { id: 'picks-drain-build', threshold: 0.85, fallback: 'Continues your drain build' },
    ownBuild: { id: 'own-drain-build', reason: 'Fits your drain build' },
  },
  {
    // itemTags use the curated 'allysupport' tag (Ardent, Moonstone, ...):
    // every enchanter item carries DDragon SpellDamage, so without it two
    // support items would commit the AP-burst archetype instead.
    key: 'enchanter',
    label: 'Shield & heal support',
    tags: ['heal', 'shield'],
    itemTags: ['allysupport'],
    commitAt: PICKS_ONLY_COMMIT,
    tagBoosts: { heal: 10, shield: 10, cc: 5, ap: 3 },
    pickTheme: {
      id: 'picks-enchanter-build',
      threshold: 1.5,
      fallback: 'Continues your shield & heal build',
    },
  },
  {
    key: 'tank',
    label: 'Unkillable',
    tags: ['tank', 'armor', 'mr', 'health', 'shield', 'sustain'],
    itemTags: ['Armor', 'SpellBlock', 'Health'],
    commitAt: DEFAULT_COMMIT,
    tagBoosts: { tank: 12, armor: 8, mr: 8, health: 8, shield: 6, sustain: 6 },
    // Theme trigger excludes 'sustain' (detection keeps it): two sustain-only
    // augments are a drain line, not a reason to boost armor/MR cards.
    pickTheme: {
      id: 'picks-tank-build',
      threshold: 1.5,
      fallback: 'Continues your unkillable build',
      tags: ['tank', 'armor', 'mr', 'health', 'shield'],
    },
    ownBuild: { id: 'own-tank-build', reason: 'Fits your unkillable build' },
    statsFallback: (myStats) => {
      const armor = myStats['armor'];
      const mr = myStats['magicResist'];
      return typeof armor === 'number' && typeof mr === 'number' && armor + mr >= TANK_RESISTS_THRESHOLD;
    },
  },
  {
    // Picks-only: DDragon's NonbootsMovement rides on 44 of 232 Arena items
    // — the lethality core, attack-speed items and tank statlines alike — so
    // it is not a build-identity signal (a Youmuu's+Opportunity assassin is
    // not a "Mobile skirmisher"). Only movement/dash AUGMENTS commit this.
    key: 'move',
    label: 'Mobile skirmisher',
    tags: ['movement', 'dash'],
    itemTags: [],
    commitAt: PICKS_ONLY_COMMIT,
    tagBoosts: { movement: 12, dash: 8 },
    pickTheme: {
      id: 'picks-move-build',
      threshold: 1.5,
      fallback: 'Continues your mobility build',
    },
    ownBuild: { id: 'own-move-build', reason: 'Fits your mobility build' },
  },
];

export function countItemsTagged(ctx: EngineContext, tags: readonly string[]): number {
  let n = 0;
  for (const item of ctx.me?.items ?? []) {
    const info = findItem(ctx.catalogs, item.itemId);
    if (info !== undefined && tags.some((t) => info.tags.includes(t))) n += 1;
  }
  return n;
}

function tagsForPickId(ctx: EngineContext, kind: PickRecord['kind'], id: number): string[] {
  if (kind === 'stat-anvil') return findShard(id)?.tags ?? [];
  if (kind === 'augment') return findAugment(ctx.catalogs, id)?.tags ?? [];
  return findItem(ctx.catalogs, id)?.tags ?? [];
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
 * counts through the inventory (countItemsTagged), and counting its pick
 * record again would double it — an anvil-acquired item would commit an
 * archetype a shop-bought identical item would not.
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

/**
 * detectArchetype is consulted by every own-build rule the table generates
 * (once per rule per scoreOffer), so the per-context result is memoized.
 */
const archetypeMemo = new WeakMap<EngineContext, ArchetypeSpec | null>();

/**
 * The build the player has actually COMMITTED to, from items, picks and live
 * stats. Null until real evidence exists — which at round 1 is always.
 */
export function detectCommittedArchetype(ctx: EngineContext): BuildArchetype | null {
  const spec = detectCommittedSpec(ctx);
  return spec === null
    ? null
    : { key: spec.key, label: spec.label, tags: spec.tags, source: 'committed' };
}

/**
 * Committed build if there is one, otherwise the champion's kit direction.
 *
 * Before the seed existed this returned null for the first two or three
 * rounds of every game, so every archetype rule was silent exactly when the
 * player had the least information. The two sources are mutually exclusive by
 * construction — committed always wins the moment it exists — so they can
 * never double-count.
 */
export function detectArchetype(ctx: EngineContext): BuildArchetype | null {
  const committed = detectCommittedArchetype(ctx);
  if (committed !== null) return committed;
  const seed = championSeed(ctx.champProfile);
  if (seed === null || seed.key === null) return null;
  const spec = ARCHETYPE_TABLE.find((s) => s.key === seed.key);
  return spec === undefined
    ? null
    : { key: spec.key, label: spec.label, tags: spec.tags, source: 'seeded' };
}

function detectCommittedSpec(ctx: EngineContext): ArchetypeSpec | null {
  const cached = archetypeMemo.get(ctx);
  if (cached !== undefined) return cached;

  // Items and picks pull toward the same commitment threshold: one crit item
  // plus one resolved crit augment reads as a committed crit build. Strict >
  // keeps earlier rows on ties (see the ordering rationale on the table).
  let best: ArchetypeSpec | null = null;
  let bestCount = 0;
  for (const spec of ARCHETYPE_TABLE) {
    const count = countItemsTagged(ctx, spec.itemTags) + pickedTagWeight(ctx, spec.tags);
    if (count >= spec.commitAt && count > bestCount) {
      best = spec;
      bestCount = count;
    }
  }

  if (best === null && ctx.myStats !== undefined) {
    for (const spec of ARCHETYPE_TABLE) {
      if (spec.statsFallback !== undefined && spec.statsFallback(ctx.myStats)) {
        best = spec;
        break;
      }
    }
  }

  archetypeMemo.set(ctx, best);
  return best;
}

/**
 * One-line build-direction hint for the offer panel footer.
 *
 * A COMMITTED build wins. Otherwise the champion's kit direction, from the
 * shared ladder in championSeed.ts (this function used to carry a duplicate of
 * that ladder inline).
 *
 * Two deliberate changes from the original:
 *  - the seeded line NAMES the champion ("Maokai's kit: Unkillable" rather
 *    than "Meta direction: Unkillable"). The footer is the only always-present
 *    slot on the panel, and it was the cheapest place to make the tool visibly
 *    aware of who you are playing.
 *  - the `round > 3 => null` early-out is GONE. Its rationale was "no signal,
 *    stay quiet", but the seed now moves the score, and going silent mid-game
 *    is precisely the "it forgot my champion" failure being fixed. A Soraka at
 *    round 8 with no committed build still wants heal/shield.
 */
export function buildHint(ctx: EngineContext): string | null {
  const committed = detectCommittedArchetype(ctx);
  if (committed !== null) {
    const anchor = anchorPickForTag(ctx, committed.tags);
    if (anchor !== null) {
      const round = anchor.round !== null ? ` (R${anchor.round})` : '';
      return `Your build: ${committed.label} — building on ${anchor.name}${round}`;
    }
    return `Your build: ${committed.label} — matching picks boosted`;
  }

  const seed = championSeed(ctx.champProfile);
  if (seed === null) return null;
  const name = ctx.champProfile?.name;
  return name !== undefined ? `${name}'s kit: ${seed.label}` : `Meta direction: ${seed.label}`;
}
