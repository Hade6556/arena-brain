import {
  RankedOptionSchema,
  findShard,
  type DetectedOffer,
  type OfferSlot,
  type RankedOption,
} from '@arena-brain/shared';
import { CONTEXT_RULES, type ContextRule, type EngineContext } from './rules.js';
import { duoFit01 } from './synergy.js';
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
  /*
   * Stat shards have no OP.GG priors — there is no per-shard placement data to
   * fetch — so they carry no `prior` and score purely on context. That is the
   * right behaviour here: which shard is best is almost entirely a function of
   * lobby composition (resistances) and your own build, which CONTEXT_RULES
   * already encodes via the mr/armor/ad/ap/attackspeed tag boosts.
   */
  if (offer.kind === 'stat-anvil') {
    const shard = findShard(id);
    return {
      name: slot.matchedName ?? shard?.name ?? slot.rawText,
      tags: shard?.tags ?? [],
      prior: undefined,
      group: [],
    };
  }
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

/** 1-based rank of a prior within its group by top1 rate, then placement. */
function metaRank(prior: PriorLike, group: PriorLike[]): number {
  const sorted = [...group].sort(
    (a, b) => (b.top1Rate ?? 0) - (a.top1Rate ?? 0) || a.avgPlace - b.avgPlace,
  );
  return sorted.indexOf(prior) + 1;
}

/**
 * Reason with explicit priority — the overlay renders ONLY reasons[0], so
 * push-order must not decide what the player sees. Sorted by priority tier
 * (counter > aggregate > own-build/duo > tempo > caveat), ties broken by the
 * candidate's actual rule-hit magnitude.
 */
interface ReasonCandidate {
  text: string;
  priority: number;
  magnitude: number;
}

function flattenReasons(collected: ReasonCandidate[]): string[] {
  return [...collected]
    .sort((a, b) => b.priority - a.priority || b.magnitude - a.magnitude)
    .map((r) => r.text);
}

/** Live tier letters are the least trustworthy input — a nudge, never a verdict. */
const TIER_NUDGE: Record<'S' | 'A' | 'B' | 'C', number> = {
  S: 0.05,
  A: 0.02,
  B: 0,
  C: -0.05,
};

/** Penalties can trim at most half the boost range — bad picks sink, never crater. */
const MAX_PENALTY = 20;

export function scoreOffer(offer: DetectedOffer, ctx: EngineContext): RankedOption[] {
  const firing = CONTEXT_RULES.filter((r) => r.when(ctx));
  const options: RankedOption[] = [];

  // Duo synergy is a per-offer constant (it does not differentiate slots), so
  // compute it once. 0.5 exactly when no duo/priors — the legacy behaviour.
  const synergy01 = duoFit01(ctx.roster?.teammates ?? [], ctx.priors);
  const duoName = ctx.roster?.teammates[0]?.championName;

  for (const slot of offer.slots) {
    if (slot.matchedId === undefined) {
      // Tell the user WHAT failed instead of shrugging: a clean-looking read
      // that matched nothing usually means the catalog is behind the live
      // patch; an empty/garbled read means the card wasn't legible this frame
      // (occlusion, animation) and the next 900ms re-scan will retry.
      const raw = slot.rawText.replace(/\s+/g, ' ').trim();
      const legible = raw.length >= 3;
      options.push(
        RankedOptionSchema.parse({
          slot: slot.slot,
          name: legible ? raw : '(unreadable)',
          tier: 'C',
          score: 0,
          reasons: [
            legible
              ? `Read "${raw}" but it's not in the catalog — judge this one yourself`
              : 'Could not read this card yet — rescanning',
          ],
          badges: [],
        }),
      );
      continue;
    }

    const candidate = lookupCandidate(offer, slot, ctx);
    const tagSet = new Set(candidate.tags.map((t) => t.toLowerCase()));
    const collected: ReasonCandidate[] = [];
    const badges: string[] = [];

    let prior01 = 0.5;
    if (candidate.prior) {
      prior01 = priorComponent(candidate.prior, candidate.group);
    } else if (offer.kind !== 'stat-anvil') {
      /*
       * Worth saying when an option is missing stats its neighbours have. On a
       * Stat Anvil NO shard has priors by design, so flagging all three adds
       * noise to the one panel that must be read fastest. Priority 0: this
       * caveat must never displace a real reason from the rendered slot.
       */
      collected.push({ text: 'No stats for this option', priority: 0, magnitude: 0 });
      badges.push('No data');
    }

    // Live tier top-up nudges the prior only for augment-shaped offers.
    if (offer.kind === 'augment' && ctx.augmentTiers !== undefined) {
      const tier = ctx.augmentTiers[slot.matchedId];
      if (tier !== undefined) {
        prior01 = clamp01(prior01 + TIER_NUDGE[tier]);
        if (tier === 'S') {
          collected.push({ text: 'Community top-tier this patch', priority: 2, magnitude: 2 });
        }
      }
    }

    // PER-CHAMPION tier letters are the stronger community signal — they rank
    // this augment/item on YOUR champion, not globally. Augments get a second
    // nudge on top of the global one; items get their only tier signal here.
    if (ctx.champTiers !== undefined) {
      const champTier =
        offer.kind === 'augment'
          ? ctx.champTiers.augments[slot.matchedId]
          : offer.kind !== 'stat-anvil'
            ? ctx.champTiers.items[slot.matchedId]
            : undefined;
      if (champTier !== undefined) {
        prior01 = clamp01(prior01 + TIER_NUDGE[champTier]);
        if (champTier === 'S') {
          collected.push({
            text: 'Top-tier on your champion this patch',
            priority: 2,
            magnitude: 5,
          });
        }
      }
    }

    // Per-champion meta signal: the scraped priors for MY champion rank this
    // option near the top of its group. The number already moves the score;
    // this makes it a visible reason instead of an invisible component.
    if (
      candidate.prior !== undefined &&
      candidate.prior.plays >= 100 &&
      candidate.group.length >= 8 &&
      metaRank(candidate.prior, candidate.group) <=
        Math.max(3, Math.ceil(candidate.group.length * 0.2))
    ) {
      collected.push({ text: 'Meta pick for your champion', priority: 2, magnitude: 9 });
    }

    let boostSum = 0;
    let penaltySum = 0;
    for (const rule of firing) {
      let boostHit = 0;
      let penaltyHit = 0;
      for (const [tag, boost] of Object.entries(rule.tagBoosts ?? {})) {
        if (boost !== undefined && tagSet.has(tag.toLowerCase())) boostHit += boost;
      }
      for (const [tag, penalty] of Object.entries(rule.tagPenalties ?? {})) {
        if (penalty !== undefined && tagSet.has(tag.toLowerCase())) penaltyHit += penalty;
      }
      if (boostHit > 0 || penaltyHit > 0) {
        boostSum += boostHit;
        penaltySum += penaltyHit;
        collected.push({
          text: rule.reason(ctx),
          priority: rule.priority,
          magnitude: Math.max(boostHit, penaltyHit),
        });
      }
    }

    // Meta build completion: the offered item appears in one of the champion's
    // top full 3-item builds (coreCombos, kept intact from the scraped stats).
    // Much stronger when the player already owns other pieces of that exact
    // build — that is the item to click.
    if (offer.kind !== 'augment' && offer.kind !== 'stat-anvil') {
      const owned = new Set((ctx.me?.items ?? []).map((it) => it.itemId));
      let bestOwned = -1;
      for (const combo of ctx.priors?.coreCombos ?? []) {
        if (!combo.ids.includes(slot.matchedId)) continue;
        const have = combo.ids.filter((id) => id !== slot.matchedId && owned.has(id)).length;
        if (have > bestOwned) bestOwned = have;
      }
      if (bestOwned >= 0) {
        const started = bestOwned > 0;
        const magnitude = started ? 14 : 6;
        boostSum += magnitude;
        collected.push({
          text: started ? 'Completes your meta core build' : "In your champion's meta core build",
          priority: 2,
          magnitude,
        });
      }
    }
    /*
     * Boosts clamp FIRST, penalties subtract AFTER: boostSum routinely
     * saturates under the aggregate rules alone (ap-threat + heavy-cc = 53),
     * and a net-then-clamp formula lets a saturated pick absorb its penalty
     * invisibly (53-6=47 still clamps to the same 1.0). Subtracting after the
     * boost clamp guarantees a penalty ALWAYS lowers the score. Neutral
     * (nothing fired) stays exactly 0.5 => overall score exactly 50.
     */
    const context01 = clamp01(
      clamp01(0.5 + boostSum / 40) - Math.min(penaltySum, MAX_PENALTY) / 40,
    );

    if (tagSet.has('antiheal') && ruleFired(firing, 'heavy-healing')) badges.push('Anti-heal');
    if (tagSet.has('mr') && ruleFired(firing, 'ap-threat')) badges.push('Counters AP');
    if (tagSet.has('armor') && ruleFired(firing, 'ad-threat')) badges.push('Counters AD');

    if (synergy01 >= 0.55 && duoName !== undefined) {
      collected.push({
        text: `Strong duo track record with ${duoName}`,
        priority: 2,
        magnitude: 1,
      });
    }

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
        reasons: flattenReasons(collected),
        badges,
      }),
    );
  }

  return options.sort((a, b) => b.score - a.score);
}
