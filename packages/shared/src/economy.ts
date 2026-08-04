/**
 * Arena economy constants — patch 26.9+ ruleset (Season 2 / 3x6 era).
 * Single source of truth for the gold advisor and round tracker.
 */

export const PRICES = {
  statAnvil: 750,
  legendaryAnvil: 2250,
  directLegendary: 2500,
  prismaticAnvil: 4000,
  juice: 500,
  starter: 500,
  boots: 500,
} as const;

export const RESALE = {
  /** legendary items resell at 50% */
  legendary: 0.5,
  /** juices resell at 100% until consumed */
  juice: 1.0,
} as const;

/** Rounds granting a gold payout, and the amount. R1=500; R4/6/9/11/13/15=2500. */
export const INCOME_BY_ROUND: Record<number, number> = {
  1: 500,
  4: 2500,
  6: 2500,
  9: 2500,
  11: 2500,
  13: 2500,
  15: 2500,
};

/** Augment selection rounds: 1,3,5,7,10,12,14 then every round from 16. */
export function isAugmentRound(round: number): boolean {
  return [1, 3, 5, 7, 10, 12, 14].includes(round) || round >= 16;
}

/** Round 2: Guest of Honor vote + free Prismatic Item anvil. */
export const FREE_PRISMATIC_ROUND = 2;
/** Round 8: Guest of Honor vote 2 + Crafting Round (one-time choice). */
export const CRAFTING_ROUND = 8;

export const SHOP_PHASE_SECONDS = 45;

/** Next income event at or after `round`, or null if none scheduled. */
export function nextIncome(round: number): { round: number; amount: number } | null {
  const rounds = Object.keys(INCOME_BY_ROUND)
    .map(Number)
    .sort((a, b) => a - b);
  for (const r of rounds) {
    if (r >= round) return { round: r, amount: INCOME_BY_ROUND[r] ?? 0 };
  }
  return null;
}

/** Gold-income edge amounts that identify a round transition (see phase state machine). */
export const INCOME_EDGE_AMOUNTS = [500, 2500] as const;
