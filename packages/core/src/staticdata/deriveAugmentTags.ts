import { TAG_VOCABULARY_SET } from '@arena-brain/shared';
import type { EffectTag } from '@arena-brain/shared';

/**
 * Derive effect tags for augments straight from CDragon's own markup.
 *
 * CDragon `desc` strings are semi-structured: scaling and keyword spans are
 * wrapped in typed tags (`<scaleAP>`, `<status>Stunned</status>`,
 * `<keywordMajor>Grievous Wounds</keywordMajor>`, ...). Pass 1 maps those
 * spans deterministically. Pass 2 runs conservative keyword regexes over the
 * stripped text for concepts the markup does not encode (execute, dash,
 * on-hit, %HP damage...).
 *
 * Derived tags NEVER override the hand-curated YAML — buildCatalogs applies
 * `curated[apiName] ?? derived[apiName] ?? []`. This module exists to give the
 * ~60 uncurated augments a fighting chance in context scoring, not to replace
 * human review. Keep rules conservative: a false negative costs a missed
 * boost; a false positive costs a wrong recommendation.
 */

/** Markup span name -> tags. Only spans whose meaning is unambiguous. */
const SPAN_TAGS: Record<string, EffectTag[]> = {
  scaleAP: ['ap'],
  scaleAD: ['ad'],
  scaleArmor: ['armor'],
  scaleMR: ['mr'],
  scaleHealth: ['health'],
  scaleTenacity: ['tenacity'],
  scaleCrit: ['crit'],
  scaleLethality: ['armorpen'],
  shield: ['shield'],
  healing: ['heal'],
  // NOTE: `status` is deliberately NOT here — CDragon wraps ANY status effect
  // in it, including <status>Invulnerable</status>. Matched by inner text below.
  gold: ['gold'],
  spellName: ['summoner'],
};

/** `<status>` inner-text -> cc, only for actual crowd control. */
const STATUS_CC = /<status[^>]*>\s*(stun|root|snare|charm|fear|taunt|suppress|sleep|knock|airborne|slow|ground|polymorph)/i;

/** `<keywordMajor>`/`<keyword>` inner-text -> tags. */
const KEYWORD_TAGS: Array<{ pattern: RegExp; tags: EffectTag[] }> = [
  { pattern: /grievous wounds/i, tags: ['antiheal'] },
  { pattern: /stat anvil/i, tags: ['statanvil'] },
  { pattern: /energized/i, tags: ['energized'] },
];

/** Conservative keyword rules over stripped text. */
const TEXT_RULES: Array<{ pattern: RegExp; tags: EffectTag[] }> = [
  { pattern: /grievous wounds/i, tags: ['antiheal'] },
  { pattern: /\bexecut/i, tags: ['execute'] },
  { pattern: /missing health/i, tags: ['execute'] },
  { pattern: /\bcleanse/i, tags: ['cleanse'] },
  { pattern: /\bcritical/i, tags: ['crit'] },
  { pattern: /\bon-hit\b/i, tags: ['onhit'] },
  { pattern: /attack speed/i, tags: ['attackspeed'] },
  { pattern: /\b(dash(es)?|blink|leap)\b/i, tags: ['dash'] },
  { pattern: /move(ment)? speed/i, tags: ['movement'] },
  { pattern: /\bburn(s|ing)?\b/i, tags: ['burn', 'dot'] },
  { pattern: /damage over time|each second|per second/i, tags: ['dot'] },
  { pattern: /\btenacity\b/i, tags: ['tenacity'] },
  { pattern: /spell shield/i, tags: ['spellshield'] },
  { pattern: /armor penetration|lethality/i, tags: ['armorpen'] },
  { pattern: /magic penetration/i, tags: ['magicpen'] },
  { pattern: /magic resist/i, tags: ['mr'] },
  { pattern: /attack damage/i, tags: ['ad'] },
  { pattern: /ability power/i, tags: ['ap'] },
  { pattern: /summoner spell/i, tags: ['summoner'] },
  { pattern: /life ?steal|omnivamp|spell ?vamp/i, tags: ['sustain'] },
  {
    // No \w* on 'slow' — it expanded to the adverb 'slowly' and mis-tagged
    // movement descriptions as crowd control.
    pattern: /\b(stun|root|snare|charm|fear|taunt|knock(ed|s|ing)? ?(up|back)|suppress|slow(s|ed|ing)?)\b/i,
    tags: ['cc'],
  },
];

/**
 * %-of-health DAMAGE: percent, health qualifier and a damage word must share
 * one clause. The old decoupled `includes('%') && /max health/` tagged pure
 * defensive effects ("Gain 20% max health") as percent damage.
 */
const PERCENT_HP =
  /%[^.<]{0,40}\b(maximum|max|missing|current)\s+health\b[^.]{0,40}\bdamage\b|\bdamage\b[^.]{0,40}%[^.<]{0,20}\b(maximum|max|missing|current)\s+health\b/i;

/**
 * Healing is special-cased: "reduces healing received" style text must not
 * yield `heal`. The `<healing>` span (pass 1) still applies — CDragon only
 * wraps actual healing values in it.
 */
const HEAL_POSITIVE = /\bheal(s|ing)?\b/i;
const HEAL_NEGATIVE = /(reduc\w+|less|cut)\s+(\w+\s+){0,3}healing|healing\s+reduc/i;

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

function stripAllMarkup(desc: string): string {
  return desc.replace(/<[^>]*>/g, ' ');
}

export function deriveTagsForDescription(rawDesc: string): EffectTag[] {
  const found = new Set<EffectTag>();

  // Pass 1a: typed spans by presence of the opening tag.
  for (const [span, tags] of Object.entries(SPAN_TAGS)) {
    if (new RegExp(`<${span}[\\s>]`, 'i').test(rawDesc)) {
      for (const t of tags) found.add(t);
    }
  }

  // Pass 1b: keyword spans by their inner text.
  const keywordSpans = rawDesc.match(/<keyword[^>]*>([^<]*)<\/keyword[^>]*>/gi) ?? [];
  for (const span of keywordSpans) {
    for (const rule of KEYWORD_TAGS) {
      if (rule.pattern.test(span)) for (const t of rule.tags) found.add(t);
    }
  }

  // Pass 1c: <status> spans, gated on the effect actually being crowd control.
  if (STATUS_CC.test(rawDesc)) found.add('cc');

  // Pass 2: conservative keywords over stripped text.
  const text = stripAllMarkup(rawDesc);
  for (const rule of TEXT_RULES) {
    if (rule.pattern.test(text)) for (const t of rule.tags) found.add(t);
  }
  if (PERCENT_HP.test(text)) found.add('percentdmg');
  if (HEAL_POSITIVE.test(text) && !HEAL_NEGATIVE.test(text)) found.add('heal');

  // Defensive: never emit anything outside the vocabulary.
  return [...found].filter((t) => TAG_VOCABULARY_SET.has(t));
}

/** Derive tags for every augment in a CDragon arena payload, keyed by apiName. */
export function deriveAugmentTags(cdragonArena: unknown): Record<string, EffectTag[]> {
  const out: Record<string, EffectTag[]> = {};
  if (!isRecord(cdragonArena) || !Array.isArray(cdragonArena['augments'])) return out;
  for (const entry of cdragonArena['augments']) {
    if (!isRecord(entry)) continue;
    const apiName = entry['apiName'];
    if (typeof apiName !== 'string') continue;
    const desc = typeof entry['desc'] === 'string' ? entry['desc'] : '';
    const tooltip = typeof entry['tooltip'] === 'string' ? entry['tooltip'] : '';
    const tags = deriveTagsForDescription(`${desc}\n${tooltip}`);
    if (tags.length > 0) out[apiName] = tags;
  }
  return out;
}
