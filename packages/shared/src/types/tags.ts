/**
 * Canonical effect-tag vocabulary — the SINGLE source of truth.
 *
 * This list previously existed as three drifting copies: a comment block atop
 * data/tags/augments.yaml, the VOCABULARY set in
 * tools/fetch-static/test/tags.test.ts, and (implicitly) the tagBoosts keys in
 * packages/core/src/engine/rules.ts. The drift was real: STAT_SHARDS shipped
 * with 'movespeed' (vocabulary says 'movement') and 'random' (in no copy at
 * all). Everything now imports from here; `ContextRule.tagBoosts` is typed as
 * Partial<Record<EffectTag, number>> so a rule referencing a tag outside this
 * vocabulary is a compile error, not silent dead weight.
 */

export const TAG_VOCABULARY = [
  'ap',
  'ad',
  'crit',
  'onhit',
  'attackspeed',
  'tank',
  'armor',
  'mr',
  'health',
  'sustain',
  'heal',
  'antiheal',
  'shield',
  'spellshield',
  'cc',
  'tenacity',
  'cleanse',
  'movement',
  'dash',
  'execute',
  'percentdmg',
  'armorpen',
  'magicpen',
  'dot',
  'burn',
  'gold',
  'statanvil',
  'earlygame',
  'scaling',
  'energized',
  'summoner',
  // Formalized late: "Two Random Shards" legitimately needs it. No rule boosts
  // it (randomness is not a strategy), but it must not be vocabulary drift.
  'random',
] as const;

export type EffectTag = (typeof TAG_VOCABULARY)[number];

/**
 * Tags valid on items only (never on augments or shards).
 * `allysupport` marks the enchanter item line (Ardent, Moonstone, ...) —
 * every one of those carries DDragon's SpellDamage, so without a curated tag
 * an enchanter inventory is indistinguishable from an AP-burst one.
 */
export const ITEM_ONLY_TAGS = ['consumable', 'allysupport'] as const;

export const TAG_VOCABULARY_SET: ReadonlySet<string> = new Set(TAG_VOCABULARY);

export const ITEM_TAG_VOCABULARY_SET: ReadonlySet<string> = new Set([
  ...TAG_VOCABULARY,
  ...ITEM_ONLY_TAGS,
]);

export function isEffectTag(value: string): value is EffectTag {
  return TAG_VOCABULARY_SET.has(value);
}
