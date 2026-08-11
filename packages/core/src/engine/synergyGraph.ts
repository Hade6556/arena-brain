import { CAPABILITY_PHRASE, findShard } from '@arena-brain/shared';
import type { Capability, CapabilityProfile } from '@arena-brain/shared';
import type { EngineContext } from './rules.js';
import { findAugment, findItem } from './catalogIndex.js';

/*
 * Conditional build logic — the part tag-matching cannot express.
 *
 * Tag overlap says "these are both burn augments, +10". It says the same thing
 * about two burn augments that never interact as it does about Vulnerability
 * ("your DoT can crit") landing on top of Firebrand ("infinitely stacking
 * burn"), which is one of the strongest lines in the mode. Value here is
 * CONDITIONAL on what the player already owns:
 *
 *   offer PROVIDES what an owned pick WANTS   -> the offer multiplies your build
 *   offer WANTS what an owned pick PROVIDES   -> your build multiplies the offer
 *   offer is DEAD WITHOUT something unowned   -> a trap, and we say so
 *
 * Only RESOLVED picks count as owned: a 1-in-3 guess must never be quoted back
 * at the player as the reason they clicked a card.
 */

/** Resolution certainty at/above which a pick counts as definitely owned. */
const OWNED_CERTAINTY = 0.85;

/** Score magnitudes — an enabled combo is the strongest signal the engine has. */
const COMBO_BOOST = 16;
const DEAD_PENALTY = 14;

export interface SynergyVerdict {
  boost: number;
  penalty: number;
  /** rendered reason lines, strongest first */
  reasons: string[];
}

const EMPTY: SynergyVerdict = { boost: 0, penalty: 0, reasons: [] };

interface OwnedPick {
  name: string;
  round: number | null;
  profile: CapabilityProfile;
}

/**
 * Stat shards are pure RESOURCES, so their capabilities derive from their tags
 * rather than needing curation — a Critical Shard is crit chance, and that is
 * exactly what an owned Jeweled Gauntlet or Infinity Edge is waiting for.
 *
 * Only stat-shaped tags map. `onhit` is deliberately absent: the Attack Speed
 * Shard carries that tag because it HELPS on-hit builds, but it grants no
 * on-hit EFFECT — mapping it would let a shard falsely satisfy the
 * prerequisite of something that re-procs on-hit effects.
 */
const SHARD_TAG_CAPABILITY: Record<string, Capability> = {
  ad: 'ad-source',
  ap: 'ap-source',
  crit: 'crit-chance',
  attackspeed: 'attack-frequency',
  armor: 'tank-stats',
  mr: 'tank-stats',
  health: 'tank-stats',
  tank: 'tank-stats',
  movement: 'movespeed-source',
  magicpen: 'pen-source',
  armorpen: 'pen-source',
  sustain: 'sustain-source',
};

function shardProfile(id: number): CapabilityProfile | undefined {
  const shard = findShard(id);
  if (shard === undefined) return undefined;
  const provides = [
    ...new Set(
      shard.tags
        .map((t) => SHARD_TAG_CAPABILITY[t])
        .filter((c): c is Capability => c !== undefined),
    ),
  ];
  return provides.length > 0 ? { provides, wants: [], deadWithout: [] } : undefined;
}

/**
 * Capabilities are KIND-AGNOSTIC: an ITEM that applies on-hit damage is the
 * payload for an AUGMENT that re-procs on-hit effects, and Vulnerability's own
 * text ("your ITEM and damage-over-time effects can critically strike") makes
 * the cross-kind case explicit. So the lookup spans augments, items and shards.
 */
function profileFor(ctx: EngineContext, id: number): CapabilityProfile | undefined {
  const augment = findAugment(ctx.catalogs, id);
  if (augment !== undefined) return augment.capabilities;
  const item = findItem(ctx.catalogs, id);
  if (item !== undefined) return item.capabilities;
  // shards live in the private 9_000_000+ range, in no catalog
  return shardProfile(id);
}

/**
 * Everything the player definitely holds, with capability profiles.
 *
 * Two sources, deliberately different: augments are INFERRED (elimination /
 * tray hashing), so only resolved high-certainty picks count and a 1-in-3
 * guess is never quoted back as fact. Items are OBSERVED — the Live Client
 * API reports the inventory outright — so they need no certainty gate and
 * count whether they were bought in the shop or won from an anvil.
 */
/**
 * The champion's KIT as a capability provider.
 *
 * Without this the graph asked "does your BUILD provide X" and answered no at
 * round 1 for everything — so a CC-payoff augment offered to Maokai, whose kit
 * is almost entirely crowd control, was marked dead-without-CC and took the
 * full DEAD_PENALTY along with the reason line "you have none yet". That is
 * exactly backwards, and it is the same blind spot as the rest of the champion
 * work: the player's own champion was not an input.
 *
 * Deliberately narrow — only capabilities a kit intrinsically and permanently
 * supplies. Anything broader would neuter deadWithout, which exists to catch
 * genuine amplifier-with-nothing-to-amplify picks.
 */
function championProfile(ctx: EngineContext): CapabilityProfile | undefined {
  const p = ctx.champProfile;
  if (p === undefined) return undefined;
  const provides: Capability[] = [];
  if (p.hasHardCc === true) provides.push('cc-source');
  if (p.hasHeal === true || p.hasShield === true) provides.push('heal-shield-source');
  if (p.hasSustainVamp === true) provides.push('sustain-source');
  // Every champion has damaging abilities and auto-attacks, so an amplifier
  // for either always has a payload — it can never be dead on the kit alone.
  provides.push('ability-damage', 'attack-damage-proc');
  return { provides, wants: [], deadWithout: [] };
}

function ownedPicks(ctx: EngineContext): OwnedPick[] {
  const out: OwnedPick[] = [];
  const kit = championProfile(ctx);
  if (kit !== undefined && ctx.champProfile !== undefined) {
    out.push({ name: `${ctx.champProfile.name}'s kit`, round: null, profile: kit });
  }
  for (const pick of ctx.pickHistory?.picks ?? []) {
    if (pick.kind !== 'augment' && pick.kind !== 'stat-anvil') continue;
    if (pick.resolvedId === undefined || pick.resolvedName === undefined) continue;
    if (pick.certainty < OWNED_CERTAINTY) continue;
    const profile = profileFor(ctx, pick.resolvedId);
    if (profile === undefined) continue;
    out.push({ name: pick.resolvedName, round: pick.round, profile });
  }
  for (const held of ctx.me?.items ?? []) {
    const info = findItem(ctx.catalogs, held.itemId);
    if (info?.capabilities === undefined) continue;
    // no round: an item's reason reads "Nashor's Tooth already gives you ..."
    out.push({ name: info.name, round: null, profile: info.capabilities });
  }
  return out;
}

function anchorText(pick: OwnedPick): string {
  return pick.round !== null ? `${pick.name} (R${pick.round})` : pick.name;
}

/**
 * Score an offered augment against the build the player already owns.
 * Returns 0/0/[] whenever either side has no capability data, so an
 * uncurated augment behaves exactly as it did before the graph existed.
 */
export function synergyVerdict(ctx: EngineContext, offeredId: number): SynergyVerdict {
  const offer = profileFor(ctx, offeredId);
  if (offer === undefined) return EMPTY;
  const owned = ownedPicks(ctx);

  const ownedProvides = new Map<Capability, OwnedPick>();
  const ownedWants = new Map<Capability, OwnedPick>();
  for (const pick of owned) {
    // first owner of a capability wins the naming rights — reasons stay short
    for (const cap of pick.profile.provides) if (!ownedProvides.has(cap)) ownedProvides.set(cap, pick);
    for (const cap of pick.profile.wants) if (!ownedWants.has(cap)) ownedWants.set(cap, pick);
  }

  const reasons: string[] = [];
  let boost = 0;
  let penalty = 0;

  // 1. The offer supplies something an owned pick was waiting for. This is the
  //    "Vulnerability on top of Firebrand" case and the strongest thing we can
  //    tell the player, so it is checked (and named) first.
  for (const cap of offer.provides) {
    const wanter = ownedWants.get(cap);
    if (wanter === undefined) continue;
    boost += COMBO_BOOST;
    reasons.push(`${CAPABILITY_PHRASE[cap]} — powers up ${anchorText(wanter)}`);
    break;
  }

  // 2. The offer wants something already in the build: the build multiplies it.
  for (const cap of offer.wants) {
    const provider = ownedProvides.get(cap);
    if (provider === undefined) continue;
    boost += COMBO_BOOST;
    reasons.push(`${anchorText(provider)} already gives you ${CAPABILITY_PHRASE[cap]}`);
    break;
  }

  // 3. A prerequisite the build cannot satisfy. An augment that supplies its
  //    own prerequisite (Jeweled Gauntlet grants the crit it needs) is not a
  //    trap, so the offer's own `provides` counts as coverage.
  const selfCovered = new Set<Capability>(offer.provides);
  const missing = offer.deadWithout.filter(
    (cap) => !selfCovered.has(cap) && !ownedProvides.has(cap),
  );
  if (missing.length > 0) {
    penalty += DEAD_PENALTY;
    const first = missing[0]!;
    reasons.push(`Needs ${CAPABILITY_PHRASE[first]} — you have none yet`);
  }

  return { boost, penalty, reasons };
}
