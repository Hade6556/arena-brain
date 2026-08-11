import type { ChampionBaseline, EffectTag } from '@arena-brain/shared';
import { championSeed } from './championSeed.js';
import type { EngineContext } from './rules.js';

/*
 * Champion fit — how well an offered card suits the champion you were handed.
 *
 * In Arena the champion is random every game, so this is the one input that
 * changes completely between matches. It was previously four rules worth 4-6
 * points each, competing inside a context term that saturates at 20 — see
 * scoring.ts for why that made them worth approximately nothing.
 */

/**
 * DDragon stat tags mean the same things as the curated EffectTag vocabulary
 * but are spelled differently, so they never matched. The gap is stark: 76
 * items carry DDragon `Damage` and only 5 carry a curated `ad`; 24 carry
 * `CriticalStrike` and ZERO carry `crit`. That is the mechanical reason an
 * item/anvil offer was scored nearly blind to the champion.
 *
 * Aliased HERE ONLY. `tagSet` in scoring.ts — and therefore every magnitude in
 * CONTEXT_RULES that was calibrated against it — stays bit-for-bit unchanged.
 * Widening the global set would make lobby rules fire on 76 more items
 * overnight and invalidate that whole calibration.
 *
 * `NonbootsMovement` is deliberately absent: it rides on 44 of 232 items (the
 * lethality core, attack-speed items and tank statlines alike), so it is not a
 * build signal — the same reasoning as the 'move' row in ARCHETYPE_TABLE.
 */
const DDRAGON_TAG_ALIAS: Readonly<Record<string, EffectTag>> = {
  damage: 'ad',
  spelldamage: 'ap',
  criticalstrike: 'crit',
  spellblock: 'mr',
  magicresist: 'mr',
  armorpenetration: 'armorpen',
  magicpenetration: 'magicpen',
  lifesteal: 'sustain',
  spellvamp: 'sustain',
};

/** Lowercased tags plus their DDragon aliases. */
export function championTagSet(tags: readonly string[]): ReadonlySet<string> {
  const out = new Set<string>();
  for (const tag of tags) {
    const lower = tag.toLowerCase();
    out.add(lower);
    const alias = DDRAGON_TAG_ALIAS[lower];
    if (alias !== undefined) out.add(alias);
  }
  return out;
}

/** 'AP' / 'AD' with the raw-float fallback for the 84 'mixed' champions. */
export function damageAxis(p: ChampionBaseline | undefined): 'AP' | 'AD' | null {
  if (p === undefined) return null;
  if (p.damageType === 'AP' || p.ap - p.ad >= 0.25) return 'AP';
  if (p.damageType === 'AD' || p.ad - p.ap >= 0.25) return 'AD';
  return null;
}

/** Below this is melee. The 350-499 band stays deliberately unclassified. */
const MELEE_RANGE = 350;
/** At or above this is properly ranged. */
const RANGED_RANGE = 500;

const isMelee = (p: ChampionBaseline): boolean =>
  p.attackRange !== undefined && p.attackRange < MELEE_RANGE;
const isRanged = (p: ChampionBaseline): boolean =>
  p.attackRange !== undefined && p.attackRange >= RANGED_RANGE;

export interface ChampionFitRule {
  id: string;
  when(p: ChampionBaseline): boolean;
  tagBoosts?: Partial<Record<EffectTag, number>>;
  tagPenalties?: Partial<Record<EffectTag, number>>;
  /** Reason line. NAMES the champion — that naming is the point. */
  reason(p: ChampionBaseline): string;
}

/*
 * Magnitudes: boosts 3-6, penalties 4-5. Penalty < boost on purpose — being
 * on-axis is almost always right, while being off-axis is only usually wrong
 * (Nashor's on an on-hit AP champion is a real build).
 *
 * Deliberately NOT here:
 *  - scalingShape rules: the field is populated on 0 of 233 champions, so
 *    every such rule would be dead code.
 *  - tenacity / cleanse boosts: 2 and 1 augments carry those tags. Boosting
 *    them is boosting nothing.
 *  - hasTrueDamage: an enemy-side concept with no self-side tag to boost.
 *  - hasSustainVamp as a standalone rule: noisy (Jinx true, Aatrox false). It
 *    is used only inside the seed ladder, where class and damageType gate it.
 */
export const CHAMPION_FIT_RULES: readonly ChampionFitRule[] = [
  {
    id: 'kit-ap',
    when: (p) => damageAxis(p) === 'AP',
    tagBoosts: { ap: 6, magicpen: 4 },
    tagPenalties: { ad: 4, crit: 5 },
    reason: (p) => `${p.name} scales with AP`,
  },
  {
    id: 'kit-ad',
    when: (p) => damageAxis(p) === 'AD',
    tagBoosts: { ad: 6, armorpen: 4 },
    tagPenalties: { ap: 5 },
    reason: (p) => `${p.name} scales with AD`,
  },
  {
    id: 'kit-lacks-cc',
    when: (p) => p.hasHardCc === false,
    tagBoosts: { cc: 6 },
    reason: (p) => `${p.name} has no hard CC — this adds control`,
  },
  {
    // classes, not engage: engagePattern derives 'assassin' from exactly this
    // class tag, so this is the same predicate against the reliable field.
    id: 'kit-assassin',
    when: (p) => (p.classes ?? []).includes('Assassin'),
    tagBoosts: { armorpen: 4, magicpen: 4, execute: 4 },
    tagPenalties: { onhit: 5, attackspeed: 4 },
    reason: (p) => `${p.name} bursts — sustained DPS is wasted`,
  },
  {
    id: 'kit-execute',
    when: (p) => p.hasExecute === true,
    tagBoosts: { execute: 5, percentdmg: 3 },
    reason: (p) => `${p.name} executes — finishers pay off`,
  },
  {
    id: 'kit-shield-heal',
    when: (p) => p.hasShield === true || p.hasHeal === true,
    tagBoosts: { heal: 4, shield: 4 },
    reason: (p) => `${p.name} already heals or shields — this amplifies it`,
  },
  {
    id: 'kit-invuln',
    when: (p) => p.hasInvuln === true,
    tagBoosts: { health: 3, sustain: 3 },
    reason: (p) => `${p.name}'s invuln window buys time — more HP to protect`,
  },
  {
    // The vocabulary has no melee/ranged tag, so range is expressed through
    // proxies: melee has to survive the gap, ranged gets free uptime.
    id: 'kit-melee',
    when: isMelee,
    tagBoosts: { sustain: 3, health: 3, dash: 3, movement: 3 },
    reason: (p) => `${p.name} is melee — you have to survive the gap`,
  },
  {
    id: 'kit-ranged',
    when: isRanged,
    tagBoosts: { onhit: 3, attackspeed: 3, crit: 3 },
    reason: (p) => `${p.name} is ranged — free attack uptime`,
  },
  {
    id: 'kit-immobile',
    when: (p) => p.hasDash === false && isMelee(p),
    tagBoosts: { movement: 5, dash: 6 },
    reason: (p) => `${p.name} has no dash — move speed is your gap-closer`,
  },
];

export interface ChampionFitHit {
  text: string;
  boost: number;
  penalty: number;
}

export interface ChampionFitResult {
  boost: number;
  penalty: number;
  hits: ChampionFitHit[];
}

const EMPTY_FIT: ChampionFitResult = { boost: 0, penalty: 0, hits: [] };

/**
 * Total champion-fit boost/penalty for one candidate, plus the reason lines.
 * Returns exactly zero when the champion profile is unknown, so behaviour
 * without `champProfile` is identical to before this existed.
 */
export function championFit(ctx: EngineContext, rawTags: readonly string[]): ChampionFitResult {
  const profile = ctx.champProfile;
  if (profile === undefined) return EMPTY_FIT;

  const tagSet = championTagSet(rawTags);
  let boost = 0;
  let penalty = 0;
  const hits: ChampionFitHit[] = [];

  // The kit direction goes first so it leads the reason list — it is the
  // shortest line and the one that reads as "this tool knows my champion".
  const seed = championSeed(profile);
  if (seed !== null) {
    let seedBoost = 0;
    for (const [tag, value] of Object.entries(seed.tagBoosts)) {
      if (value !== undefined && tagSet.has(tag)) seedBoost += value;
    }
    if (seedBoost > 0) {
      boost += seedBoost;
      hits.push({ text: `On ${profile.name}: ${seed.label}`, boost: seedBoost, penalty: 0 });
    }
  }

  for (const rule of CHAMPION_FIT_RULES) {
    if (!rule.when(profile)) continue;
    let ruleBoost = 0;
    let rulePenalty = 0;
    for (const [tag, value] of Object.entries(rule.tagBoosts ?? {})) {
      if (value !== undefined && tagSet.has(tag)) ruleBoost += value;
    }
    for (const [tag, value] of Object.entries(rule.tagPenalties ?? {})) {
      if (value !== undefined && tagSet.has(tag)) rulePenalty += value;
    }
    if (ruleBoost === 0 && rulePenalty === 0) continue;
    boost += ruleBoost;
    penalty += rulePenalty;
    hits.push({ text: rule.reason(profile), boost: ruleBoost, penalty: rulePenalty });
  }

  return { boost, penalty, hits };
}
