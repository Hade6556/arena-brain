import type {
  Catalogs,
  ChampionStatPriors,
  EnemyIntel,
  PlayerState,
} from '@arena-brain/shared';

export interface EngineContext {
  intel: EnemyIntel | null;
  me?: PlayerState;
  myStats?: Record<string, number>;
  priors: ChampionStatPriors | null;
  catalogs: Catalogs;
  round: number | null;
  gold?: number;
}

export interface ContextRule {
  id: string;
  when(ctx: EngineContext): boolean;
  tagBoosts: Record<string, number>;
  reason(ctx: EngineContext): string;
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

export const CONTEXT_RULES: ContextRule[] = [
  {
    id: 'ap-threat',
    when: (ctx) => (ctx.intel?.overall.apShare ?? 0) > 0.55,
    tagBoosts: { mr: 15, spellshield: 12, tenacity: 4 },
    reason: (ctx) => `Enemies lean AP (${pct(ctx.intel?.overall.apShare)}%)`,
  },
  {
    id: 'ad-threat',
    when: (ctx) => (ctx.intel?.overall.adShare ?? 0) > 0.55,
    tagBoosts: { armor: 15 },
    reason: (ctx) => `Enemies lean AD (${pct(ctx.intel?.overall.adShare)}%)`,
  },
  {
    id: 'heavy-healing',
    when: (ctx) => (ctx.intel?.overall.healing ?? 0) > 0.5,
    tagBoosts: { antiheal: 20 },
    reason: () => 'Heavy healing in lobby — anti-heal is valuable',
  },
  {
    id: 'tanky-lobby',
    when: (ctx) => (ctx.intel?.overall.tankiness ?? 0) > 0.6,
    tagBoosts: { percentdmg: 15, armorpen: 10, magicpen: 10, dot: 8 },
    reason: () => 'Tanky lobby — penetration and %HP damage pay off',
  },
  {
    id: 'heavy-cc',
    when: (ctx) => (ctx.intel?.overall.cc ?? 0) > 0.6,
    tagBoosts: { tenacity: 12, spellshield: 10, cleanse: 8 },
    reason: () => 'High-CC lobby — tenacity and cleanse effects help',
  },
  {
    id: 'own-crit-build',
    when: (ctx) => myItemTagCount(ctx, 'CriticalStrike') >= 2,
    tagBoosts: { crit: 10, ad: 5 },
    reason: () => 'Synergizes with your crit build',
  },
  {
    id: 'own-ap-build',
    when: (ctx) => myItemTagCount(ctx, 'SpellDamage') >= 2,
    tagBoosts: { ap: 8, magicpen: 6 },
    reason: () => 'Synergizes with your AP build',
  },
  {
    id: 'own-onhit',
    when: (ctx) => myItemTagCount(ctx, 'AttackSpeed') >= 2,
    tagBoosts: { onhit: 10, attackspeed: 6 },
    reason: () => 'Synergizes with your on-hit build',
  },
  {
    id: 'early-tempo',
    when: (ctx) => ctx.round !== null && ctx.round <= 3,
    tagBoosts: { earlygame: 8, statanvil: 5 },
    reason: () => 'Early rounds — tempo picks pay off now',
  },
  {
    id: 'late-scaling',
    when: (ctx) => ctx.round !== null && ctx.round >= 10,
    tagBoosts: { scaling: 8 },
    reason: () => 'Late game — scaling picks pay off',
  },
];
