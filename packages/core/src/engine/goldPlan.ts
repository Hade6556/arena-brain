import {
  GoldPlanSchema,
  INCOME_BY_ROUND,
  PRICES,
  nextIncome,
  type AdviceVm,
  type GoldPlanVm,
  type ItemPrior,
} from '@arena-brain/shared';
import type { EngineContext } from './rules.js';

function itemName(id: number, ctx: EngineContext): string | undefined {
  return ctx.catalogs.items.find((i) => i.id === id)?.name;
}

function byStrength(a: ItemPrior, b: ItemPrior): number {
  return (b.top1Rate ?? 0) - (a.top1Rate ?? 0) || a.avgPlace - b.avgPlace;
}

function bestCoreItemName(ctx: EngineContext): string {
  const owned = new Set((ctx.me?.items ?? []).map((i) => i.itemId));
  const pool = [...(ctx.priors?.coreItems ?? [])].sort(byStrength);
  const pick = pool.find((p) => !owned.has(p.id)) ?? pool[0];
  return (pick && itemName(pick.id, ctx)) ?? 'Legendary item';
}

function bestStarterName(ctx: EngineContext): string {
  const pool = [...(ctx.priors?.starterItems ?? [])].sort(byStrength);
  const pick = pool[0];
  return (pick && itemName(pick.id, ctx)) ?? 'Starter item';
}

function craftingLean(ctx: EngineContext): string {
  const o = ctx.intel?.overall;
  if (o && o.tankiness > 0.6) return 'Tanky lobby — a 5th augment adds the scaling damage you need';
  if (o && o.healing > 0.5) return 'Healing-heavy lobby — extra augment slot can carry anti-heal utility';
  return 'An extra augment slot scales for the rest of the game';
}

function affordLabel(gold: number, ctx: EngineContext): string {
  if (gold >= PRICES.prismaticAnvil) return `Prismatic Anvil (${PRICES.prismaticAnvil}g)`;
  if (gold >= PRICES.directLegendary) return `${bestCoreItemName(ctx)} (${PRICES.directLegendary}g)`;
  if (gold >= PRICES.legendaryAnvil) return `Legendary Anvil (${PRICES.legendaryAnvil}g)`;
  if (gold >= PRICES.statAnvil) return `Stat Anvil (${PRICES.statAnvil}g)`;
  return '';
}

function buildProjection(ctx: EngineContext): string[] {
  const gold = ctx.gold ?? 0;
  const baseRound = ctx.round ?? 1;
  const rounds = Object.keys(INCOME_BY_ROUND)
    .map(Number)
    .sort((a, b) => a - b)
    .filter((r) => r >= baseRound)
    .slice(0, 3);
  if (rounds.length === 0) return ['No income rounds remain — spend your remaining gold'];
  const lines: string[] = [];
  let cum = gold;
  for (const r of rounds) {
    const amount = INCOME_BY_ROUND[r] ?? 0;
    cum += amount;
    const label = affordLabel(cum, ctx);
    lines.push(
      label === ''
        ? `R${r} income +${amount} -> keep saving`
        : `R${r} income +${amount} -> afford ${label}`,
    );
  }
  return lines;
}

interface PlanRow {
  applies: boolean;
  /** rows that may only fill an alternative slot (spec: save-for-prismatic below 4000g) */
  altOnly?: boolean;
  /** rows never shown as an alternative (hold fallback) */
  primaryOnly?: boolean;
  advice(): AdviceVm;
}

export function buildGoldPlan(ctx: EngineContext): GoldPlanVm {
  const gold = ctx.gold ?? 0;
  const round = ctx.round;
  const projection = buildProjection(ctx);

  if (round === 8) {
    return GoldPlanSchema.parse({
      primary: {
        title: 'Crafting round: unlock the 5th augment slot',
        detail: 'One-time choice — pick before combat starts',
        reasons: [craftingLean(ctx)],
      },
      alternatives: [
        {
          title: 'Remove an augment for levels',
          detail: 'Trade a weak augment for immediate champion levels',
          reasons: ['Worth it if one augment has been dead weight'],
        },
        {
          title: 'Prismatic stat anvil',
          detail: 'Roll prismatic-tier stat bonuses',
          reasons: ['Raw stats now — strongest if your augments already fit'],
        },
      ],
      projection,
    });
  }

  const upcoming = round !== null ? nextIncome(round) : null;

  const rows: PlanRow[] = [
    {
      applies: round === 1,
      advice: () => ({
        title: 'Buy a starter item',
        detail: `${bestStarterName(ctx)} (${PRICES.starter}g)`,
        reasons: ['Round 1 opener — starter stats now beat banking gold'],
      }),
    },
    {
      applies: round !== null && round >= 6 && gold >= PRICES.prismaticAnvil,
      advice: () => ({
        title: 'Prismatic Anvil',
        detail: `Roll a prismatic item (${PRICES.prismaticAnvil}g)`,
        reasons: ['Largest power spike gold can buy right now'],
      }),
    },
    {
      applies: gold >= PRICES.directLegendary,
      advice: () => ({
        title: 'Buy a legendary directly',
        detail: `${bestCoreItemName(ctx)} (${PRICES.directLegendary}g)`,
        reasons: ['Direct purchase — guaranteed exact item'],
      }),
    },
    {
      applies:
        round !== null &&
        round >= 6 &&
        gold < PRICES.prismaticAnvil &&
        gold >= PRICES.prismaticAnvil - (upcoming?.amount ?? 0),
      altOnly: true,
      advice: () => ({
        title: 'Save for a Prismatic Anvil',
        detail: upcoming
          ? `R${upcoming.round} income (+${upcoming.amount}g) puts you at ${PRICES.prismaticAnvil}g`
          : `Bank toward ${PRICES.prismaticAnvil}g`,
        reasons: ['Prismatic items outscale a legendary bought now'],
      }),
    },
    {
      applies: gold >= PRICES.legendaryAnvil && gold < PRICES.directLegendary,
      advice: () => ({
        title: 'Legendary Anvil',
        detail: `Roll 3 legendary choices (${PRICES.legendaryAnvil}g)`,
        reasons: ['Cheaper than a direct buy — reroll if no offered item fits your build'],
      }),
    },
    {
      applies: gold >= PRICES.statAnvil && gold < PRICES.legendaryAnvil,
      advice: () => ({
        title: 'Stat Anvil',
        detail: `Roll stat bonuses (${PRICES.statAnvil}g)`,
        reasons: ['Stat anvils are non-rerollable — the roll is final'],
      }),
    },
    {
      applies: gold >= PRICES.juice && gold < PRICES.statAnvil,
      advice: () => {
        const ad = ctx.myStats?.attackDamage ?? 0;
        const ap = ctx.myStats?.abilityPower ?? 0;
        const flavor = ad >= ap ? 'AD' : 'AP';
        return {
          title: 'Buy a Juice',
          detail: `${flavor} juice to match your build (${PRICES.juice}g)`,
          reasons: ['Juices resell at 100% until consumed — zero-risk tempo'],
        };
      },
    },
    {
      applies: true,
      primaryOnly: true,
      advice: () => ({
        title: 'Hold your gold',
        detail: upcoming
          ? `Bank until R${upcoming.round} income (+${upcoming.amount}g)`
          : 'Bank until your next purchase window',
        reasons: ['Nothing efficient to buy at this gold level'],
      }),
    },
  ];

  const applicable = rows.filter((r) => r.applies);
  const primaryRow = applicable.find((r) => !r.altOnly) ?? rows[rows.length - 1]!;
  const alternatives = applicable
    .filter((r) => r !== primaryRow && !r.primaryOnly)
    .slice(0, 2)
    .map((r) => r.advice());

  return GoldPlanSchema.parse({
    primary: primaryRow.advice(),
    alternatives,
    projection,
  });
}
