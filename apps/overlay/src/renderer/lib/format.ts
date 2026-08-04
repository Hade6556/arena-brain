import type { OverlayViewModel } from '@arena-brain/shared';

type RoundVm = OverlayViewModel['round'];
type OfferKindVm = NonNullable<OverlayViewModel['offerPanel']>['kind'];

/** 'R7' (high), 'R7?' (medium), 'R7~' (low), 'R?' (unknown). */
export function formatRoundChip(round: RoundVm): string {
  if (round.estimate === null) return 'R?';
  if (round.confidence === 'high') return `R${round.estimate}`;
  if (round.confidence === 'medium') return `R${round.estimate}?`;
  return `R${round.estimate}~`;
}

export function formatAvgPlacement(avgPlacement: number): string {
  return `Avg #${avgPlacement.toFixed(1)}`;
}

export function formatPickRate(pickRatePct: number): string {
  return `${pickRatePct.toFixed(1)}%`;
}

export function formatGold(gold: number): string {
  return `${Math.round(gold).toLocaleString('en-US')}g`;
}

export function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

export function clampScore(score: number): number {
  return Math.min(100, Math.max(0, score));
}

/** Number of filled pips (0..max) for a 0..1 intensity. */
export function pipCount(value01: number, max = 5): number {
  return Math.round(clamp01(value01) * max);
}

const OFFER_KIND_LABELS: Record<OfferKindVm, string> = {
  augment: 'Augment Offer',
  'legendary-anvil': 'Legendary Anvil',
  'prismatic-anvil': 'Prismatic Anvil',
  'stat-anvil': 'Stat Anvil',
  crafting: 'Crafting Round',
  unknown: 'Offer',
};

export function formatOfferKind(kind: OfferKindVm): string {
  return OFFER_KIND_LABELS[kind];
}
