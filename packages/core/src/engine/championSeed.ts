import type { ChampionBaseline, EffectTag } from '@arena-brain/shared';
import type { ArchetypeKey } from './archetype.js';

/**
 * What this champion's KIT wants, before any build evidence exists.
 *
 * In Arena you are handed a random champion, and at round 1 you own no items
 * and have made no picks — so archetype detection, which counts owned item
 * tags and resolved pick tags against a commitment threshold, returns null and
 * every archetype rule goes silent. That is the exact moment the player has
 * least information of their own and most needs a direction.
 *
 * This ladder is the direction. It was already written, as prose, inside
 * `buildHint` — factored out here so the footer text and the scorer read the
 * SAME ladder instead of drifting apart.
 *
 * Ladder ORDER is load-bearing and matches the original exactly:
 *   - Marksman first: the crit/on-hit shape is unambiguous.
 *   - True enchanters BEFORE tank, or a Karma/Renata (engage 'enchanter' but
 *     often tank >= 0.6) gets swallowed by the defensive bucket.
 *   - Tank-frontline supports (Leona, Nautilus, Braum) must FALL THROUGH to
 *     tank: in Arena they build unkillable, not enchanter.
 *   - hasSustainVamp only inside row 4, where damageType and class already
 *     gate it — the flag is noisy on its own (18 of 233; Jinx true,
 *     Aatrox false), so it is never used as a standalone rule.
 */
export interface ChampionSeed {
  /** The ARCHETYPE_TABLE row this kit points at, when one corresponds. */
  key: ArchetypeKey | null;
  /** Player-facing direction label ("Unkillable", "On-hit / Crit carry"). */
  label: string;
  /**
   * Tag boosts the kit alone justifies. Deliberately EXCLUDES the ap/ad axis:
   * the kit-ap / kit-ad fit rules own that and must fire independently of
   * where a champion lands in this ladder, or an AP tank (Malphite: tank 0.9,
   * ap 0.7) would lose its AP boost to the tank branch.
   */
  tagBoosts: Partial<Record<EffectTag, number>>;
}

interface SeedRow {
  when(p: ChampionBaseline): boolean;
  key: ArchetypeKey | null;
  label: string;
  tagBoosts: Partial<Record<EffectTag, number>>;
}

const SEED_LADDER: readonly SeedRow[] = [
  {
    // Maps to 'crit' because that row's ['crit','ad'] tags cover the marksman
    // shape most broadly; the on-hit half rides in these boosts.
    when: (p) => (p.classes ?? []).includes('Marksman'),
    key: 'crit',
    label: 'On-hit / Crit carry',
    tagBoosts: { crit: 5, onhit: 5, attackspeed: 4 },
  },
  {
    when: (p) =>
      p.engage === 'enchanter' ||
      ((p.classes ?? []).includes('Support') &&
        !(p.classes ?? []).includes('Tank') &&
        p.engage !== 'tank-frontline' &&
        (p.hasHeal === true || p.hasShield === true || p.heal >= 0.7)),
    key: 'enchanter',
    label: 'Shield & heal support',
    tagBoosts: { heal: 6, shield: 6, cc: 3 },
  },
  {
    when: (p) => (p.classes ?? []).includes('Tank') || p.tank >= 0.6 || p.engage === 'tank-frontline',
    key: 'tank',
    label: 'Unkillable',
    tagBoosts: { tank: 6, armor: 4, mr: 4, health: 4 },
  },
  {
    // hasSustainVamp text-mines explicit lifesteal/omnivamp wording only and
    // misses kit-heal fighters (Aatrox) — hasHeal + Fighter covers those.
    when: (p) =>
      (p.hasSustainVamp === true || (p.hasHeal === true && (p.classes ?? []).includes('Fighter'))) &&
      p.damageType !== 'AP',
    key: 'drain',
    label: 'Drain fighter',
    tagBoosts: { sustain: 6, heal: 3, health: 2 },
  },
  // Rows 5-8 carry no boosts: kit-ap / kit-ad own the damage axis. Their job
  // here is the LABEL and the archetype key.
  { when: (p) => p.damageType === 'AP', key: 'ap', label: 'AP burst', tagBoosts: {} },
  {
    // ARCHETYPE_TABLE has no plain-AD/bruiser row, and adding one is unsafe:
    // DDragon's `Damage` tag sits on 76 of 232 items, so a new 'ad' row would
    // re-shuffle item-based detection for the whole roster. A null key just
    // means "no archetype row corresponds" — the label and kit-ad still land.
    when: (p) => p.damageType === 'AD',
    key: null,
    label: 'AD carry',
    tagBoosts: {},
  },
  // 'mixed' covers 84 of 233 champions, so the raw float gap is the fallback
  // that keeps a third of the roster from having no direction at all.
  { when: (p) => p.ap - p.ad >= 0.25, key: 'ap', label: 'AP burst', tagBoosts: {} },
  { when: (p) => p.ad - p.ap >= 0.25, key: null, label: 'AD carry', tagBoosts: {} },
  {
    when: (p) =>
      p.hasDash === true &&
      (p.engage === 'skirmisher' || p.engage === 'assassin' || p.engage === 'diver'),
    key: 'move',
    label: 'Mobile skirmisher',
    tagBoosts: { movement: 5, dash: 4 },
  },
];

const seedMemo = new WeakMap<ChampionBaseline, ChampionSeed | null>();

export function championSeed(profile: ChampionBaseline | undefined): ChampionSeed | null {
  if (profile === undefined) return null;
  const cached = seedMemo.get(profile);
  if (cached !== undefined) return cached;

  let result: ChampionSeed | null = null;
  for (const row of SEED_LADDER) {
    if (!row.when(profile)) continue;
    result = { key: row.key, label: row.label, tagBoosts: row.tagBoosts };
    break;
  }
  seedMemo.set(profile, result);
  return result;
}
