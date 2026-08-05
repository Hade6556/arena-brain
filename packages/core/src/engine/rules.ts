import type {
  Catalogs,
  ChampionBaseline,
  ChampionStatPriors,
  EffectTag,
  EnemyIntel,
  PickHistory,
  PlayerState,
} from '@arena-brain/shared';
import type { RosterInfo } from './roster.js';
import { anchorPickForTag, detectArchetype, pickedTagWeight } from './archetype.js';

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
  reason(ctx: EngineContext): string;
  priority: ReasonPriority;
}

function pct(x: number | undefined): number {
  return Math.round((x ?? 0) * 100);
}

function myItemTagCount(ctx: EngineContext, tag: string): number {
  let n = 0;
  for (const item of ctx.me?.items ?? []) {
    const info = ctx.catalogs.items.find((c) => c.id === item.itemId);
    if (info?.tags.includes(tag)) n += 1;
  }
  return n;
}

/** Champion profile for a lobby player, by id first, then searchName. */
function profileFor(p: PlayerState, ctx: EngineContext): ChampionBaseline | undefined {
  if (p.championId !== undefined) {
    const byId = ctx.catalogs.champions.find((c) => c.championId === p.championId);
    if (byId !== undefined) return byId;
  }
  return undefined;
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

interface PickTheme {
  id: string;
  tags: EffectTag[];
  tagBoosts: Partial<Record<EffectTag, number>>;
  /** themed fallback while the anchoring pick is still an unresolved set */
  fallback: string;
  /** broad tag families need more pick-weight before they commit a direction */
  threshold: number;
}

const PICK_THEMES: PickTheme[] = [
  {
    id: 'picks-burn-build',
    tags: ['burn', 'dot'],
    tagBoosts: { burn: 12, dot: 10, ap: 4 },
    fallback: 'Continues your burn build',
    threshold: 0.85,
  },
  {
    id: 'picks-crit-build',
    tags: ['crit'],
    tagBoosts: { crit: 12, ad: 5 },
    fallback: 'Continues your crit build',
    threshold: 0.85,
  },
  {
    id: 'picks-onhit-build',
    tags: ['onhit', 'attackspeed'],
    tagBoosts: { onhit: 12, attackspeed: 6 },
    fallback: 'Continues your on-hit build',
    threshold: 0.85,
  },
  {
    id: 'picks-ap-build',
    tags: ['ap', 'magicpen'],
    tagBoosts: { ap: 10, magicpen: 6 },
    fallback: 'Continues your AP build',
    threshold: 1.5,
  },
  {
    id: 'picks-tank-build',
    tags: ['tank', 'armor', 'mr', 'health', 'shield'],
    tagBoosts: { tank: 12, armor: 8, mr: 8, health: 8, shield: 6, sustain: 6 },
    fallback: 'Continues your unkillable build',
    threshold: 1.5,
  },
];

function pickThemeRules(): ContextRule[] {
  return PICK_THEMES.map((theme) => ({
    id: theme.id,
    when: (ctx: EngineContext) => pickedTagWeight(ctx, theme.tags) >= theme.threshold,
    tagBoosts: theme.tagBoosts,
    reason: (ctx: EngineContext) => {
      const anchor = anchorPickForTag(ctx, theme.tags);
      if (anchor === null) return theme.fallback;
      const round = anchor.round !== null ? ` (R${anchor.round} pick)` : ' pick';
      return `Builds on ${anchor.name}${round}`;
    },
    priority: 2 as const,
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

  // ---- own build (priority 2) -------------------------------------------
  {
    id: 'own-crit-build',
    when: (ctx) => myItemTagCount(ctx, 'CriticalStrike') >= 2,
    tagBoosts: { crit: 10, ad: 5 },
    reason: () => 'Synergizes with your crit build',
    priority: 2,
  },
  {
    id: 'own-ap-build',
    when: (ctx) => myItemTagCount(ctx, 'SpellDamage') >= 2,
    tagBoosts: { ap: 8, magicpen: 6 },
    reason: () => 'Synergizes with your AP build',
    priority: 2,
  },
  {
    id: 'own-onhit',
    when: (ctx) => myItemTagCount(ctx, 'AttackSpeed') >= 2,
    tagBoosts: { onhit: 10, attackspeed: 6 },
    reason: () => 'Synergizes with your on-hit build',
    priority: 2,
  },
  {
    // The one own-build direction the original rule set never covered — the
    // "unkillable" build. Fires off archetype detection (tank items OR real
    // armor+MR from the Live Client, which sees tank AUGMENTS the item list
    // can't).
    id: 'own-tank-build',
    when: (ctx) => detectArchetype(ctx)?.key === 'tank',
    tagBoosts: { tank: 10, armor: 8, mr: 8, health: 8, shield: 6, sustain: 6 },
    reason: () => 'Fits your unkillable build',
    priority: 2,
  },
  // ---- pick history (priority 2) ----------------------------------------
  // The match's own picks are the strongest "what comes next" signal: a
  // resolved pick (or a full candidate set sharing the theme) commits the
  // build direction. Reasons NAME the anchor pick when one is resolved —
  // "Builds on Firebrand (R4 pick)" — and fall back to themed wording while
  // the pick is still a candidate set.
  ...pickThemeRules(),
  {
    id: 'picks-ap-avoid-ad',
    when: (ctx) => pickedTagWeight(ctx, ['ap', 'magicpen']) >= 1.5,
    tagPenalties: { ad: 6, crit: 6 },
    reason: () => 'Splits stats against your augment picks',
    priority: 2,
  },
  {
    id: 'picks-adcrit-avoid-ap',
    when: (ctx) => pickedTagWeight(ctx, ['crit', 'ad']) >= 1.5,
    tagPenalties: { ap: 6 },
    reason: () => 'Splits stats against your augment picks',
    priority: 2,
  },

  // Own-build ANTI-synergy: a split-stat pick scores identically to neutral
  // without these — indistinguishable from "fine", which is exactly wrong.
  {
    id: 'ap-build-avoid-ad',
    when: (ctx) => myItemTagCount(ctx, 'SpellDamage') >= 2,
    tagPenalties: { ad: 6, crit: 6 },
    reason: () => 'Splits stats against your AP build',
    priority: 2,
  },
  {
    id: 'crit-build-avoid-ap',
    when: (ctx) => myItemTagCount(ctx, 'CriticalStrike') >= 2,
    tagPenalties: { ap: 6 },
    reason: () => 'Splits stats against your crit build',
    priority: 2,
  },

  // ---- kit fit (priority 2, needs champProfile) -------------------------
  {
    id: 'kit-lacks-cc',
    when: (ctx) => ctx.champProfile?.hasHardCc === false,
    tagBoosts: { cc: 6 },
    reason: () => 'Your kit lacks hard CC — this adds control',
    priority: 2,
  },
  {
    id: 'kit-marksman',
    when: (ctx) => (ctx.champProfile?.classes ?? []).includes('Marksman'),
    tagBoosts: { onhit: 6, attackspeed: 4, crit: 4 },
    reason: () => "Fits your marksman's attack pattern",
    priority: 2,
  },
  {
    id: 'kit-ap',
    when: (ctx) => ctx.champProfile?.damageType === 'AP',
    tagBoosts: { ap: 6, magicpen: 4 },
    reason: () => 'Matches your AP damage profile',
    priority: 2,
  },
  {
    id: 'kit-ad',
    when: (ctx) => ctx.champProfile?.damageType === 'AD',
    tagBoosts: { ad: 6, armorpen: 4 },
    reason: () => 'Matches your AD damage profile',
    priority: 2,
  },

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
