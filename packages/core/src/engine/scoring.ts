import {
  RankedOptionSchema,
  findShard,
  type ChampionBaseline,
  type DetectedOffer,
  type OfferSlot,
  type RankedOption,
} from '@arena-brain/shared';
import { TANK_RESISTS_THRESHOLD, detectArchetype } from './archetype.js';
import { findAugment, findChampionById, findItem } from './catalogIndex.js';
import { championFit, damageAxis } from './championFit.js';
import { CONTEXT_RULES, type ContextRule, type EngineContext } from './rules.js';
import { duoCandidateFit01, duoFit01 } from './synergy.js';
import { synergyVerdict } from './synergyGraph.js';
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
    const info = findAugment(ctx.catalogs, id);
    const group = ctx.priors?.augments ?? [];
    return {
      name: slot.matchedName ?? info?.name ?? slot.rawText,
      tags: info?.tags ?? [],
      prior: group.find((p) => p.id === id),
      group,
    };
  }
  const info = findItem(ctx.catalogs, id);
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
  /** A champion-fit reason — eligible for the composition below. */
  champion?: boolean;
}

/**
 * Longest composed line that still fits the panel's resting layout. `.pick-why`
 * wraps rather than ellipsizing, and today's ~48-character counter reasons
 * already wrap at the panel's min-width, so two lines is the existing normal.
 */
const COMPOSED_MAX = 72;

/**
 * The panel renders ONLY reasons[0], and champion-fit reasons sit at priority
 * 2 — below every lobby aggregate (3) and every named counter (4). So in any
 * lobby where an aggregate fired, the player watched the tool explain its pick
 * purely in terms of the lobby, every single round, and reasonably concluded
 * it did not know their champion. It did; it never said so.
 *
 * Fix: when the winning line is a lobby/counter reason, PREFIX it with the
 * champion clause rather than replacing it. Both facts are true and both are
 * worth the three seconds the player has. Deliberately narrow:
 *
 *  - only when `lead.priority >= 3`, i.e. only against the reasons that were
 *    actually crowding champion fit out. A priority-<=2 lead already has the
 *    champion reason at or near the top on magnitude.
 *  - only when the result fits one line; otherwise fall back to today's exact
 *    output, with a guarantee pass that keeps the champion reason at index <=2
 *    so it still lands inside the hover window (OptionDetail renders [1..2]).
 *
 * Re-ranking purely by per-candidate magnitude was the alternative, and it is
 * worse: it inverts the deliberate priority ladder and demotes the named-threat
 * lines, which are the most actionable thing the panel can show.
 */
function flattenReasons(collected: ReasonCandidate[]): string[] {
  const sorted = [...collected].sort(
    (a, b) => b.priority - a.priority || b.magnitude - a.magnitude,
  );
  const lead = sorted[0];
  const champ = sorted.find((r) => r.champion === true);
  if (lead === undefined || champ === undefined || lead === champ) {
    return sorted.map((r) => r.text);
  }

  if (lead.priority >= 3) {
    const composed = `${champ.text} · ${lead.text}`;
    if (composed.length <= COMPOSED_MAX) {
      return [composed, ...sorted.filter((r) => r !== champ && r !== lead).map((r) => r.text)];
    }
  }

  const rest = sorted.filter((r) => r !== champ);
  const at = Math.min(2, rest.length);
  return [...rest.slice(0, at).map((r) => r.text), champ.text, ...rest.slice(at).map((r) => r.text)];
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

/**
 * Champion-fit divisor and penalty cap. 36/18 keeps the context term's 2:1
 * boost-range-to-penalty-cap shape, so the component behaves the same way the
 * player has already learned context behaves. At weight 0.14 the term is worth
 * about +7 / -4.3 points — roughly 11 points of separation on one offer,
 * against a prior term that typically spreads three cards by 3-6. Decisive,
 * without overriding the statistics.
 */
const CHAMP_DIVISOR = 36;
const CHAMP_MAX_PENALTY = 18;

interface ShardAdjustment {
  text: string;
  boost: number;
  penalty: number;
}

/**
 * Stat-shard marginal value from LIVE champion stats — the part of shard
 * ranking CONTEXT_RULES cannot see. Rules already boost shard tags from the
 * lobby (mr into an AP lobby, etc.); this adds what the shard is worth to
 * THIS champion RIGHT NOW: off-scaling damage stats, the attack-speed cap,
 * and current resist saturation/deficit.
 */
function shardAdjustments(ctx: EngineContext, tagSet: ReadonlySet<string>): ShardAdjustment[] {
  const out: ShardAdjustment[] = [];
  const profile = ctx.champProfile;
  // damageAxis, not damageType: 'mixed' covers 84 of 233 champions, and on a
  // Stat Anvil there are no priors at all, so a blind damage axis meant a
  // third of the roster got shard advice with nothing champion-specific in it.
  const axis = damageAxis(profile);
  const name = profile?.name ?? 'your kit';
  if (tagSet.has('ad') && axis === 'AP') {
    out.push({ text: `AD doesn't scale ${name}'s kit`, boost: 0, penalty: 8 });
  }
  if (tagSet.has('ap') && axis === 'AD') {
    out.push({ text: `AP doesn't scale ${name}'s kit`, boost: 0, penalty: 8 });
  }
  if (tagSet.has('crit') && axis === 'AP') {
    out.push({ text: `${name} can't convert crit`, boost: 0, penalty: 8 });
  }
  if (
    tagSet.has('movement') &&
    profile?.hasDash === false &&
    profile.attackRange !== undefined &&
    profile.attackRange < 350
  ) {
    out.push({ text: `${name} has no dash — move speed closes the gap`, boost: 6, penalty: 0 });
  }
  const stats = ctx.myStats;
  if (stats === undefined) return out;
  const attackSpeed = stats['attackSpeed'];
  if (tagSet.has('attackspeed') && typeof attackSpeed === 'number' && attackSpeed >= 2.0) {
    out.push({
      text: `Attack speed ${round1(attackSpeed)} — near the 2.5 cap`,
      boost: 0,
      penalty: 6,
    });
  }
  const armor = stats['armor'];
  const mr = stats['magicResist'];
  if (
    (tagSet.has('armor') || tagSet.has('mr')) &&
    typeof armor === 'number' &&
    typeof mr === 'number'
  ) {
    const total = armor + mr;
    if (total >= 300) {
      out.push({
        text: `Resists already ${Math.round(armor)}/${Math.round(mr)} — diminishing returns`,
        boost: 0,
        penalty: 5,
      });
    } else if (total < TANK_RESISTS_THRESHOLD && detectArchetype(ctx)?.key === 'tank') {
      out.push({
        text: `At ${Math.round(armor)}/${Math.round(mr)} resists — this shard shores you up`,
        boost: 6,
        penalty: 0,
      });
    }
  }
  return out;
}

export function scoreOffer(offer: DetectedOffer, ctx: EngineContext): RankedOption[] {
  const firing = CONTEXT_RULES.filter((r) => r.when(ctx));
  const options: RankedOption[] = [];

  // Track-record base is per-offer (0.5 with no duo/priors — legacy); the
  // PER-CANDIDATE role fit on top is what lets the duo prefer one card.
  const synergyBase01 = duoFit01(ctx.roster?.teammates ?? [], ctx.priors);
  const duo = ctx.roster?.teammates[0];
  const duoName = duo?.championName;
  const duoProfile: ChampionBaseline | undefined =
    duo?.championId !== undefined
      ? findChampionById(ctx.catalogs, duo.championId)
      : undefined;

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
      // Prevalence rules scale with the share of live teams that match; every
      // other rule leaves this at 1.
      const scale = rule.scaleBoosts?.(ctx) ?? 1;
      for (const [tag, boost] of Object.entries(rule.tagBoosts ?? {})) {
        if (boost !== undefined && tagSet.has(tag.toLowerCase())) boostHit += boost * scale;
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
     * Conditional build logic (engine/synergyGraph.ts). Tag rules above say
     * "this looks like your build"; this says "this MULTIPLIES your build" —
     * or "this is inert without a piece you don't have". Priority 3 puts a
     * named combo above own-build/kit reasons but below a lobby aggregate,
     * and the magnitude keeps it at the top of its tier.
     */
    if (offer.kind !== 'stat-anvil') {
      const synergy = synergyVerdict(ctx, slot.matchedId);
      boostSum += synergy.boost;
      penaltySum += synergy.penalty;
      for (const text of synergy.reasons) {
        collected.push({ text, priority: 3, magnitude: 15 });
      }
    }

    // Live-stats shard valuation (see shardAdjustments): shard rounds used to
    // score almost blind — no priors, context rules only.
    if (offer.kind === 'stat-anvil') {
      for (const adj of shardAdjustments(ctx, tagSet)) {
        boostSum += adj.boost;
        penaltySum += adj.penalty;
        collected.push({
          text: adj.text,
          priority: 2,
          magnitude: Math.max(adj.boost, adj.penalty),
          // Shard adjustments are champion reasoning: on a Stat Anvil no
          // option has priors, so these ARE the ranking.
          champion: true,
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

    const duoFitResult = duoCandidateFit01(synergyBase01, duoProfile, tagSet);
    if (duoFitResult.role !== null && duoName !== undefined) {
      const roleReason = {
        frontline: `${duoName} frontlines — your damage gets room`,
        carry: `Peel for ${duoName}`,
        enchanter: `${duoName}'s support amplifies this`,
      }[duoFitResult.role];
      collected.push({ text: roleReason, priority: 2, magnitude: 3 });
    } else if (synergyBase01 >= 0.55 && duoName !== undefined) {
      collected.push({
        text: `Strong duo track record with ${duoName}`,
        priority: 2,
        magnitude: 1,
      });
    }
    const synergy01 = duoFitResult.value;

    /*
     * Champion fit is its OWN component, not more boosts in the context sum.
     *
     * boostSum saturates at 20 (a single lobby rule contributes 15-20:
     * ap-threat mr+15, heavy-healing antiheal+20), after which every further
     * boost is worth exactly zero — so kit fit at 4-6 points was absorbed by
     * the clamp precisely in the lobbies where it fired. A separate term is
     * the only structure that cannot be swallowed by another term's clamp.
     *
     * Same clamp ORDER as context — boosts clamp first, penalty subtracts
     * after — so an off-kit penalty always lowers the score even on a
     * saturated card. Neutral (no champProfile, or no matching tags) is
     * exactly 0.5, and the four weights sum to exactly 1.0, so a card where
     * nothing fires still scores exactly 50.0 and tierFromScore's 80/65/50
     * cutoffs keep their meaning.
     */
    const fit = championFit(ctx, candidate.tags);
    const champion01 = clamp01(
      clamp01(0.5 + fit.boost / CHAMP_DIVISOR) -
        Math.min(fit.penalty, CHAMP_MAX_PENALTY) / CHAMP_DIVISOR,
    );
    for (const hit of fit.hits) {
      collected.push({
        text: hit.text,
        priority: 2,
        magnitude: Math.max(hit.boost, hit.penalty),
        champion: true,
      });
    }

    const score = round1(
      100 *
        (weights.prior * prior01 +
          weights.context * context01 +
          weights.champion * champion01 +
          weights.synergy * synergy01),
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
