import {
  RankedOptionSchema,
  type DetectedOffer,
  type OfferSlot,
  type RankedOption,
} from '@arena-brain/shared';
import { CONTEXT_RULES, type ContextRule, type EngineContext } from './rules.js';
import { clamp01, mean, round1 } from './util.js';
import weights from './weights.json';

export function tierFromScore(score: number): 'S' | 'A' | 'B' | 'C' {
  if (score >= 80) return 'S';
  if (score >= 65) return 'A';
  if (score >= 50) return 'B';
  return 'C';
}

/** Common shape of AugmentPrior/ItemPrior used by the scorer. */
interface PriorLike {
  id: number;
  plays: number;
  pickRate: number;
  avgPlace: number;
  top1Rate?: number;
  winInternal?: number;
}

interface Candidate {
  name: string;
  tags: string[];
  prior?: PriorLike;
  group: PriorLike[];
}

function lookupCandidate(offer: DetectedOffer, slot: OfferSlot, ctx: EngineContext): Candidate {
  const id = slot.matchedId!;
  if (offer.kind === 'augment') {
    const info = ctx.catalogs.augments.find((a) => a.id === id);
    const group = ctx.priors?.augments ?? [];
    return {
      name: slot.matchedName ?? info?.name ?? slot.rawText,
      tags: info?.tags ?? [],
      prior: group.find((p) => p.id === id),
      group,
    };
  }
  const info = ctx.catalogs.items.find((i) => i.id === id);
  const name = slot.matchedName ?? info?.name ?? slot.rawText;
  const tags = info?.tags ?? [];
  if (offer.kind === 'prismatic-anvil') {
    const group = ctx.priors?.prismItems ?? [];
    return { name, tags, prior: group.find((p) => p.id === id), group };
  }
  // legendary-anvil / unknown / other item-shaped offers: coreItems then prismItems
  const core = ctx.priors?.coreItems ?? [];
  const inCore = core.find((p) => p.id === id);
  if (inCore) return { name, tags, prior: inCore, group: core };
  const prism = ctx.priors?.prismItems ?? [];
  const inPrism = prism.find((p) => p.id === id);
  if (inPrism) return { name, tags, prior: inPrism, group: prism };
  return { name, tags, prior: undefined, group: core.length > 0 ? core : prism };
}

/**
 * Prior component 0..1, group-relative and shrunk toward 0.5 by play count.
 * winInternal may fold 50/50 into the top1 component but never leaves this function.
 */
function priorComponent(prior: PriorLike, group: PriorLike[]): number {
  const groupMeanTop1 = mean(
    group.filter((g) => g.top1Rate !== undefined).map((g) => g.top1Rate!),
  );
  const groupMeanPlace = mean(group.map((g) => g.avgPlace));
  const groupMeanWin = mean(
    group.filter((g) => g.winInternal !== undefined).map((g) => g.winInternal!),
  );

  let top1Component = prior.top1Rate !== undefined && groupMeanTop1 > 0
    ? clamp01(prior.top1Rate / (2 * groupMeanTop1))
    : 0.5;
  if (prior.winInternal !== undefined && groupMeanWin > 0) {
    const winComponent = clamp01(prior.winInternal / (2 * groupMeanWin));
    top1Component = (top1Component + winComponent) / 2;
  }

  const placeComponent = clamp01((groupMeanPlace - prior.avgPlace + 1) / 2);
  const raw = 0.6 * top1Component + 0.4 * placeComponent;
  return 0.5 + (raw - 0.5) * (prior.plays / (prior.plays + weights.shrinkageK));
}

function ruleFired(firing: ContextRule[], id: string): boolean {
  return firing.some((r) => r.id === id);
}

export function scoreOffer(offer: DetectedOffer, ctx: EngineContext): RankedOption[] {
  const firing = CONTEXT_RULES.filter((r) => r.when(ctx));
  const options: RankedOption[] = [];

  for (const slot of offer.slots) {
    if (slot.matchedId === undefined) {
      options.push(
        RankedOptionSchema.parse({
          slot: slot.slot,
          name: slot.rawText,
          tier: 'C',
          score: 0,
          reasons: ['Unrecognized — trust your gut'],
          badges: [],
        }),
      );
      continue;
    }

    const candidate = lookupCandidate(offer, slot, ctx);
    const tagSet = new Set(candidate.tags.map((t) => t.toLowerCase()));
    const reasons: string[] = [];
    const badges: string[] = [];

    let prior01 = 0.5;
    if (candidate.prior) {
      prior01 = priorComponent(candidate.prior, candidate.group);
    } else {
      reasons.push('No stats for this option');
      badges.push('No data');
    }

    let boostSum = 0;
    for (const rule of firing) {
      let ruleHit = 0;
      for (const [tag, boost] of Object.entries(rule.tagBoosts)) {
        if (tagSet.has(tag.toLowerCase())) ruleHit += boost;
      }
      if (ruleHit > 0) {
        boostSum += ruleHit;
        reasons.push(rule.reason(ctx));
      }
    }
    const context01 = clamp01(0.5 + boostSum / 40);

    if (tagSet.has('antiheal') && ruleFired(firing, 'heavy-healing')) badges.push('Anti-heal');
    if (tagSet.has('mr') && ruleFired(firing, 'ap-threat')) badges.push('Counters AP');
    if (tagSet.has('armor') && ruleFired(firing, 'ad-threat')) badges.push('Counters AD');

    // Synergy v1: teammates are not carried on EngineContext, hardcode the neutral baseline.
    const synergy01 = 0.5;

    const score = round1(
      100 * (weights.prior * prior01 + weights.context * context01 + weights.synergy * synergy01),
    );

    options.push(
      RankedOptionSchema.parse({
        slot: slot.slot,
        name: candidate.name,
        tier: tierFromScore(score),
        score,
        ...(candidate.prior
          ? {
              avgPlacement: round1(candidate.prior.avgPlace),
              pickRatePct: round1(candidate.prior.pickRate * 100),
            }
          : {}),
        reasons,
        badges,
      }),
    );
  }

  return options.sort((a, b) => b.score - a.score);
}
