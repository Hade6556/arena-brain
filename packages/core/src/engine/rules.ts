import type {
  Catalogs,
  ChampionBaseline,
  ChampionStatPriors,
  EffectTag,
  EnemyIntel,
  PickHistory,
  PlayerState,
  TeamThreat,
} from '@arena-brain/shared';
import {
  apexPrefix,
  apexTeam,
  prevalence,
  prevalenceFires,
  teamHasShape,
  type TeamShape,
} from './teamThreat.js';
import type { RosterInfo } from './roster.js';
import { findChampionById } from './catalogIndex.js';
import {
  ARCHETYPE_TABLE,
  anchorPickForTag,
  countItemsTagged,
  detectCommittedArchetype,
  pickedTagWeight,
} from './archetype.js';

export interface EngineContext {
  intel: EnemyIntel | null;
  me?: PlayerState;
  myStats?: Record<string, number>;
  priors: ChampionStatPriors | null;
  catalogs: Catalogs;
  round: number | null;
  gold?: number;
  /** Lobby identity (teammates from LCU, enemies = everyone else). Optional: absent = legacy behaviour. */
  roster?: RosterInfo;
  /** My champion's derived Arena profile (kit booleans, classes, damage type). */
  champProfile?: ChampionBaseline;
  /** Live augment tier letters from the tier provider, keyed by augment id. */
  augmentTiers?: Record<number, 'S' | 'A' | 'B' | 'C'>;
  /** PER-CHAMPION tier letters (augments AND items) from the champion page scrape. */
  champTiers?: {
    augments: Record<number, 'S' | 'A' | 'B' | 'C'>;
    items: Record<number, 'S' | 'A' | 'B' | 'C'>;
  };
  /** Picks observed this match (items + augments/shards). Optional: absent = legacy. */
  pickHistory?: PickHistory;
}

/**
 * Reason priority tiers — the overlay renders ONLY reasons[0], so ordering is
 * load-bearing. Higher wins:
 *   4 specific-enemy counters (most concrete, names real threats)
 *   3 lobby aggregates and their absence-penalties
 *   2 own-build / kit-fit / duo synergy ("about you")
 *   1 tempo (generically true for the whole panel)
 *   0 stat caveats ('No stats for this option') — last resort only
 */
export type ReasonPriority = 0 | 1 | 2 | 3 | 4;

export interface ContextRule {
  id: string;
  when(ctx: EngineContext): boolean;
  /** Positive score boosts per matching tag. */
  tagBoosts?: Partial<Record<EffectTag, number>>;
  /** Positive penalty magnitudes per matching tag (subtracted from context). */
  tagPenalties?: Partial<Record<EffectTag, number>>;
  /**
   * Optional 0..1 multiplier on this rule's boosts for the current context.
   * Used by the prevalence rules, where the strength of the claim IS the
   * fraction of live teams sharing the shape — 4-of-5 must outweigh 2-of-5,
   * and encoding that as a magnitude keeps the reason and the score agreeing.
   */
  scaleBoosts?(ctx: EngineContext): number;
  reason(ctx: EngineContext): string;
  priority: ReasonPriority;
}

function pct(x: number | undefined): number {
  return Math.round((x ?? 0) * 100);
}

/** Champion profile for a lobby player, by id first, then searchName. */
function profileFor(p: PlayerState, ctx: EngineContext): ChampionBaseline | undefined {
  return findChampionById(ctx.catalogs, p.championId);
}

function enemyProfiles(ctx: EngineContext): ChampionBaseline[] {
  return (ctx.roster?.enemies ?? [])
    .map((e) => profileFor(e, ctx))
    .filter((c): c is ChampionBaseline => c !== undefined);
}

/** Name of the highest-kill enemy matching a predicate — makes reasons concrete. */
function topThreatName(
  ctx: EngineContext,
  matches: (profile: ChampionBaseline) => boolean,
): string | undefined {
  let best: PlayerState | undefined;
  for (const enemy of ctx.roster?.enemies ?? []) {
    const profile = profileFor(enemy, ctx);
    if (profile === undefined || !matches(profile)) continue;
    if (best === undefined || enemy.scores.kills > best.scores.kills) best = enemy;
  }
  return best?.championName;
}

const countDivers = (ctx: EngineContext): number =>
  enemyProfiles(ctx).filter((p) => p.engage === 'diver' || p.engage === 'assassin').length;
const countSustain = (ctx: EngineContext): number =>
  enemyProfiles(ctx).filter((p) => p.hasSustainVamp === true || p.hasHeal === true).length;
const countTanks = (ctx: EngineContext): number =>
  enemyProfiles(ctx).filter((p) => (p.classes ?? []).includes('Tank') || p.tank >= 0.6).length;
const countTrueDamage = (ctx: EngineContext): number =>
  enemyProfiles(ctx).filter((p) => p.hasTrueDamage === true).length;
const countInvuln = (ctx: EngineContext): number =>
  enemyProfiles(ctx).filter((p) => p.hasInvuln === true).length;
const countExecute = (ctx: EngineContext): number =>
  enemyProfiles(ctx).filter((p) => p.hasExecute === true).length;

/**
 * Every archetype's rules come from ARCHETYPE_TABLE (archetype.ts) — one row
 * emits up to three priority-2 rules:
 *   pick-theme  — the match's own picks are the strongest "what comes next"
 *                 signal; reasons NAME the anchor pick when one is resolved
 *                 ("Builds on Firebrand (R4 pick)") and fall back to themed
 *                 wording while the pick is still a candidate set.
 *   own-build   — fires while detectArchetype reads this identity from the
 *                 inventory/picks/live stats. Exclusive: one archetype at a
 *                 time (the pick themes still fire independently).
 *   avoid       — anti-synergy: a split-stat pick scores identically to
 *                 neutral without these — indistinguishable from "fine",
 *                 which is exactly wrong. Trigger is item- OR pick-based.
 * Pick-theme is emitted BEFORE own-build so the named-anchor reason wins the
 * stable sort when both fire at equal magnitude.
 */
function archetypeRules(): ContextRule[] {
  const rules: ContextRule[] = [];
  for (const spec of ARCHETYPE_TABLE) {
    const { pickTheme, ownBuild, avoid } = spec;
    if (pickTheme !== undefined) {
      // The trigger may be narrower than the detection tags (crit, tank) so
      // adjacent picks can't fire — or name the anchor of — the wrong theme.
      const themeTags = pickTheme.tags ?? spec.tags;
      rules.push({
        id: pickTheme.id,
        when: (ctx: EngineContext) => pickedTagWeight(ctx, themeTags) >= pickTheme.threshold,
        tagBoosts: spec.tagBoosts,
        reason: (ctx: EngineContext) => {
          const anchor = anchorPickForTag(ctx, themeTags);
          if (anchor === null) return pickTheme.fallback;
          const round = anchor.round !== null ? ` (R${anchor.round} pick)` : ' pick';
          return `Builds on ${anchor.name}${round}`;
        },
        priority: 2,
      });
    }
    if (ownBuild !== undefined) {
      rules.push({
        id: ownBuild.id,
        // Commitment-qualified, NOT keyed on the single detectArchetype
        // winner: a Nashor's+Guinsoo's hybrid qualifies both ap AND onhit and
        // must keep both boosts (the old independent item rules co-fired).
        // The detectArchetype disjunct preserves tank's resist fallback,
        // which has no item/pick count to qualify through.
        // detectCommittedArchetype, NOT detectArchetype: a champion-SEEDED
        // archetype must never fire an own-build rule. "Synergizes with your
        // crit build" at round 1, when the player owns nothing, is a lie — and
        // the seed's own (smaller) boosts already carry the direction.
        when: (ctx: EngineContext) =>
          countItemsTagged(ctx, spec.itemTags) + pickedTagWeight(ctx, spec.tags) >= spec.commitAt ||
          detectCommittedArchetype(ctx)?.key === spec.key,
        tagBoosts: spec.tagBoosts,
        reason: () => ownBuild.reason,
        priority: 2,
      });
    }
    if (avoid !== undefined) {
      // NOTE: these trigger on item/pick COUNTS, never on detectArchetype, so
      // a champion-seeded archetype cannot fire an avoid penalty on thin
      // evidence. Keep it that way — penalising an off-theme card at round 1
      // purely because of the champion's class would punish exactly the
      // flexible openings Arena rewards.
      //
      // Two rules, not one with OR-ed triggers: item and pick evidence must
      // STACK (a committed-by-both build reads a split-stat card as doubly
      // wrong, matching the old independent rules). NOT archetype-keyed: two
      // ap-tagged picks (1.8) must trigger the ap avoid rule even when a
      // lower-commit archetype (burn, 1.6) claims the detection for itself.
      rules.push({
        id: `${avoid.id}-items`,
        when: (ctx: EngineContext) => countItemsTagged(ctx, spec.itemTags) >= 2,
        tagPenalties: avoid.tagPenalties,
        reason: () => avoid.reason,
        priority: 2,
      });
      rules.push({
        id: `${avoid.id}-picks`,
        when: (ctx: EngineContext) => pickedTagWeight(ctx, spec.tags) >= 1.5,
        tagPenalties: avoid.tagPenalties,
        reason: () => avoid.reason,
        priority: 2,
      });
    }
  }
  return rules;
}

/**
 * Layer 2. One rule per team shape; the boost is `base * (k/n)`, so two of
 * five teams leaning AD is worth noticeably less than four of five. Base
 * magnitudes sit just under the lobby aggregates they refine (12 vs 15) —
 * prevalence sharpens the lobby claim, it does not outrank it.
 */
function prevalenceRules(): ContextRule[] {
  const specs: {
    id: string;
    shape: TeamShape;
    boosts: Partial<Record<EffectTag, number>>;
    label: string;
  }[] = [
    { id: 'teams-lean-ad', shape: 'ad', boosts: { armor: 12 }, label: 'lean AD' },
    { id: 'teams-lean-ap', shape: 'ap', boosts: { mr: 12, spellshield: 9 }, label: 'lean AP' },
    {
      id: 'teams-tanky',
      shape: 'tanky',
      boosts: { percentdmg: 12, armorpen: 8, magicpen: 8, dot: 6 },
      label: 'are tanky',
    },
    {
      id: 'teams-high-cc',
      shape: 'cc',
      boosts: { tenacity: 10, spellshield: 8, cleanse: 6 },
      label: 'stack CC',
    },
    { id: 'teams-heavy-heal', shape: 'healing', boosts: { antiheal: 16 }, label: 'heal heavily' },
  ];

  return specs.map(({ id, shape, boosts, label }) => ({
    id,
    when: (ctx: EngineContext) => prevalenceFires(prevalence(ctx, shape)),
    tagBoosts: boosts,
    scaleBoosts: (ctx: EngineContext) => prevalence(ctx, shape).share,
    reason: (ctx: EngineContext) => {
      const { k, n } = prevalence(ctx, shape);
      return `${k} of ${n} teams left ${label}`;
    },
    priority: 3,
  }));
}

/**
 * Layer 3. Small magnitudes on purpose (4-10, matching the existing
 * specific-enemy tier): these mostly exist to put a NAMED threat at the top of
 * the reason list, which is the most actionable line the panel can show.
 */
function apexRules(): ContextRule[] {
  const specs: {
    id: string;
    shape: TeamShape;
    boosts: Partial<Record<EffectTag, number>>;
    tail: (team: TeamThreat) => string;
  }[] = [
    {
      id: 'apex-team-ad',
      shape: 'ad',
      boosts: { armor: 8, health: 4 },
      tail: (t) => `are ${Math.round(t.profile.adShare * 100)}% AD — armor pays`,
    },
    {
      id: 'apex-team-ap',
      shape: 'ap',
      boosts: { mr: 8, spellshield: 6 },
      tail: (t) => `are ${Math.round(t.profile.apShare * 100)}% AP — MR pays`,
    },
    {
      id: 'apex-team-tanky',
      shape: 'tanky',
      boosts: { percentdmg: 8, armorpen: 5, magicpen: 5 },
      tail: () => 'are stacking resists — penetration pays',
    },
    {
      id: 'apex-team-cc',
      shape: 'cc',
      boosts: { tenacity: 8, cleanse: 5, spellshield: 4 },
      tail: () => 'chain CC — tenacity and cleanse pay',
    },
    {
      id: 'apex-team-heal',
      shape: 'healing',
      boosts: { antiheal: 10 },
      tail: () => 'out-heal your damage — cut it',
    },
  ];

  return specs.map(({ id, shape, boosts, tail }) => ({
    id,
    when: (ctx: EngineContext) => {
      const apex = apexTeam(ctx);
      return apex !== null && teamHasShape(apex, shape);
    },
    tagBoosts: boosts,
    reason: (ctx: EngineContext) => {
      const apex = apexTeam(ctx);
      if (apex === null) return 'Top enemy team';
      return `${apexPrefix(ctx, apex)} ${tail(apex)}`;
    },
    priority: 4,
  }));
}

export const CONTEXT_RULES: ContextRule[] = [
  // ---- lobby aggregates (priority 3) ------------------------------------
  {
    id: 'ap-threat',
    when: (ctx) => (ctx.intel?.overall.apShare ?? 0) > 0.55,
    tagBoosts: { mr: 15, spellshield: 12, tenacity: 4 },
    reason: (ctx) => `Enemies lean AP (${pct(ctx.intel?.overall.apShare)}%)`,
    priority: 3,
  },
  {
    id: 'ad-threat',
    when: (ctx) => (ctx.intel?.overall.adShare ?? 0) > 0.55,
    tagBoosts: { armor: 15 },
    reason: (ctx) => `Enemies lean AD (${pct(ctx.intel?.overall.adShare)}%)`,
    priority: 3,
  },
  {
    id: 'heavy-healing',
    when: (ctx) => (ctx.intel?.overall.healing ?? 0) > 0.5,
    tagBoosts: { antiheal: 20 },
    reason: () => 'Heavy healing in lobby — anti-heal is valuable',
    priority: 3,
  },
  {
    id: 'tanky-lobby',
    when: (ctx) => (ctx.intel?.overall.tankiness ?? 0) > 0.6,
    tagBoosts: { percentdmg: 15, armorpen: 10, magicpen: 10, dot: 8 },
    reason: () => 'Tanky lobby — penetration and %HP damage pay off',
    priority: 3,
  },
  {
    id: 'heavy-cc',
    when: (ctx) => (ctx.intel?.overall.cc ?? 0) > 0.6,
    tagBoosts: { tenacity: 12, spellshield: 10, cleanse: 8 },
    reason: () => 'High-CC lobby — tenacity and cleanse effects help',
    priority: 3,
  },

  // ---- lobby-ABSENCE penalties (priority 3) -----------------------------
  // Real gaps only (well below the boost thresholds), so boost and penalty
  // can never fire together for the same axis.
  {
    id: 'no-healing-lobby',
    when: (ctx) => ctx.intel !== null && ctx.intel.overall.healing < 0.15,
    tagPenalties: { antiheal: 6 },
    reason: () => 'Little healing to cut — anti-heal is wasted here',
    priority: 3,
  },
  {
    id: 'squishy-lobby',
    when: (ctx) => ctx.intel !== null && ctx.intel.overall.tankiness < 0.2,
    tagPenalties: { percentdmg: 4, armorpen: 4, magicpen: 4 },
    reason: () => 'Squishy lobby — penetration is overkill',
    priority: 3,
  },
  {
    id: 'low-cc-lobby',
    when: (ctx) => ctx.intel !== null && ctx.intel.overall.cc < 0.15,
    tagPenalties: { tenacity: 5, cleanse: 4 },
    reason: () => 'Low-CC lobby — tenacity buys little',
    priority: 3,
  },

  // ---- own build + pick history + anti-synergy (priority 2) -------------
  // Table-driven: see archetypeRules() and ARCHETYPE_TABLE in archetype.ts.
  ...archetypeRules(),

  /*
   * Kit fit USED TO LIVE HERE (kit-lacks-cc / kit-marksman / kit-ap / kit-ad).
   * It moved to engine/championFit.ts and became its own weighted component —
   * see the comment on CHAMP_DIVISOR in scoring.ts. Two reasons it cannot come
   * back as a context rule:
   *
   *  1. Absorption. context01 saturates at boostSum 20 and a single lobby rule
   *     contributes 15-20, so a 4-6 point kit boost was worth zero in exactly
   *     the lobbies where it fired.
   *  2. Double counting. While both existed, the damage axis was scored twice —
   *     once at context weight (0.28) and once at champion weight (0.14) — and
   *     the context copy simply outvoted the component built to fix it. An AP
   *     card beat a heal/shield card on Soraka despite fitting her far worse.
   *
   * championFit also aliases DDragon's tag spellings, which is what finally
   * makes ITEM offers champion-aware; adding that here would have re-fired
   * every lobby rule on 76 more items and invalidated their calibration.
   */

  // ---- specific-enemy counters (priority 4, needs roster identity) ------
  // Magnitudes deliberately small (4-8): boostSum already saturates under the
  // aggregate rules; these mostly sharpen the REASON line with named threats.
  {
    id: 'enemy-divers',
    when: (ctx) => countDivers(ctx) >= 3,
    tagBoosts: { armor: 6, health: 4, spellshield: 4 },
    reason: (ctx) => {
      const name = topThreatName(ctx, (p) => p.engage === 'diver' || p.engage === 'assassin');
      const n = countDivers(ctx);
      return name !== undefined
        ? `${name} + ${n - 1} more dive threats — survivability pays`
        : `${n} dive threats in the pool — survivability pays`;
    },
    priority: 4,
  },
  {
    id: 'enemy-sustain',
    when: (ctx) => countSustain(ctx) >= 4,
    tagBoosts: { antiheal: 8 },
    reason: (ctx) => {
      const name = topThreatName(ctx, (p) => p.hasSustainVamp === true || p.hasHeal === true);
      const n = countSustain(ctx);
      return name !== undefined
        ? `${name} + ${n - 1} more sustain champs — cut the healing`
        : `${n} sustain champs in the pool — cut the healing`;
    },
    priority: 4,
  },
  {
    id: 'enemy-tanks',
    when: (ctx) => countTanks(ctx) >= 4,
    tagBoosts: { percentdmg: 6, armorpen: 4, magicpen: 4 },
    reason: (ctx) => {
      const name = topThreatName(ctx, (p) => (p.classes ?? []).includes('Tank') || p.tank >= 0.6);
      const n = countTanks(ctx);
      return name !== undefined
        ? `${name} + ${n - 1} more tanks — %HP damage pays`
        : `${n} tanks in the pool — %HP damage pays`;
    },
    priority: 4,
  },

  // Kit-boolean counters: text-mined flags (hasTrueDamage/hasInvuln/
  // hasExecute) are noisy, so each rule gates on >=2 flagged enemies — one
  // regex false-positive must not flip advice for the whole lobby.
  {
    id: 'enemy-true-damage',
    when: (ctx) => countTrueDamage(ctx) >= 2,
    tagBoosts: { health: 6, shield: 5 },
    tagPenalties: { armor: 4, mr: 4 },
    reason: (ctx) => {
      const name = topThreatName(ctx, (p) => p.hasTrueDamage === true);
      return name !== undefined
        ? `${name}'s true damage ignores resists — raw HP pays`
        : 'True damage in the pool — raw HP beats resists';
    },
    priority: 4,
  },
  {
    id: 'enemy-invuln',
    when: (ctx) => countInvuln(ctx) >= 2,
    tagBoosts: { dot: 6, burn: 6, sustain: 4 },
    reason: (ctx) => {
      const name = topThreatName(ctx, (p) => p.hasInvuln === true);
      return name !== undefined
        ? `${name} can go untargetable — sustained damage beats burst`
        : 'Invulnerability effects in the pool — sustained damage beats burst';
    },
    priority: 4,
  },
  {
    id: 'enemy-execute',
    when: (ctx) => countExecute(ctx) >= 2,
    tagBoosts: { shield: 6, health: 5, sustain: 4 },
    reason: (ctx) => {
      const name = topThreatName(ctx, (p) => p.hasExecute === true);
      return name !== undefined
        ? `${name} executes at low HP — shields deny the reset`
        : 'Execute threats in the pool — shields and max HP deny them';
    },
    priority: 4,
  },

  // ---- per-team prevalence (priority 3) ---------------------------------
  // "k of the n teams left have this shape" — with pairings unobservable, k/n
  // IS the probability your next opponent has it. Magnitudes scale with that
  // share and sit just under the lobby aggregates they refine, so the two
  // stacking cannot dominate the whole board.
  ...prevalenceRules(),

  // ---- apex team (priority 4) -------------------------------------------
  // The kill-leading live team, named. Priority 4 is the existing
  // specific-enemy tier: these reasons name real champions.
  ...apexRules(),

  // ---- enemy build counters (what they already did to you) ---------------
  {
    id: 'enemy-antiheal',
    // A third of the live threat carrying anti-heal is enough: it is binary
    // per fight, and one Morellonomicon cuts a whole drain build in half.
    when: (ctx) => (ctx.intel?.overallAxes.antiheal ?? 0) >= 0.34,
    tagBoosts: { health: 5, shield: 4 },
    tagPenalties: { sustain: 6, heal: 6 },
    reason: () => 'They run anti-heal — lifesteal and healing get cut',
    priority: 4,
  },
  {
    id: 'enemy-penetration',
    when: (ctx) => (ctx.intel?.overallAxes.penetration ?? 0) >= 0.6,
    tagBoosts: { health: 8, shield: 6 },
    tagPenalties: { armor: 5, mr: 5 },
    reason: () => 'They stack penetration — raw HP beats more resists',
    priority: 4,
  },
  {
    id: 'enemy-burst',
    when: (ctx) => (ctx.intel?.overallAxes.burstiness ?? 0.5) >= 0.65,
    tagBoosts: { shield: 8, health: 6, spellshield: 6 },
    tagPenalties: { sustain: 4 },
    reason: () => 'Burst lobby — shields beat regen, you never get to heal',
    priority: 3,
  },
  {
    id: 'enemy-sustained',
    when: (ctx) => (ctx.intel?.overallAxes.burstiness ?? 0.5) <= 0.35,
    tagBoosts: { armor: 6, tank: 5, antiheal: 4 },
    reason: () => 'Sustained-damage lobby — resists and anti-heal grind them down',
    priority: 3,
  },

  // ---- tempo (priority 1) -----------------------------------------------
  {
    id: 'early-tempo',
    when: (ctx) => ctx.round !== null && ctx.round <= 3,
    tagBoosts: { earlygame: 8, statanvil: 5 },
    reason: () => 'Early rounds — tempo picks pay off now',
    priority: 1,
  },
  {
    id: 'late-scaling',
    when: (ctx) => ctx.round !== null && ctx.round >= 10,
    tagBoosts: { scaling: 8 },
    reason: () => 'Late game — scaling picks pay off',
    priority: 1,
  },
];
