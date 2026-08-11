/**
 * Capability tokens — the join between augments that actually interact.
 *
 * The effect-tag vocabulary (types/tags.ts) answers "what kind of thing is
 * this" and drives demand-side ranking. It cannot express the thing that makes
 * Arena builds strong: that some augments MULTIPLY others. Vulnerability
 * ("your DoT effects can critically strike") and Firebrand ("attacks apply an
 * infinitely stacking burn") share the `dot` tag, but the relationship is not
 * similarity — one is an enabler and the other is its payload, and together
 * they are worth far more than apart.
 *
 * Pairwise augment->augment edges would be 225^2 to author and would rot on
 * every patch. Instead each augment declares the capabilities it PROVIDES,
 * the ones it WANTS, and the ones it is DEAD WITHOUT; the graph forms through
 * the tokens, so a new augment only has to describe itself.
 */

export const CAPABILITY_VOCABULARY = [
  // --- enablers / amplifiers: they multiply OTHER effects ------------------
  'dot-crits',
  'ability-crits',
  'heal-crits',
  'onhit-retrigger',
  'heal-amp',
  'dmg-amp',
  'resist-shred',
  'pen-source',

  // --- payloads: the damage/effect an enabler multiplies -------------------
  'dot-source',
  'onhit-effect',
  'ability-damage',
  'attack-damage-proc',
  'heal-shield-source',
  'pct-hp-damage',
  'cc-payoff',

  // --- resources: stats other things scale on ------------------------------
  'crit-chance',
  'ap-source',
  'ad-source',
  'attack-frequency',
  'ability-frequency',
  'movespeed-source',
  'cc-source',
  'tank-stats',
  'sustain-source',

  // --- converters: bridge one stat into another ----------------------------
  'ap-to-attack',
  'ad-to-ap',
  'ap-to-ad',
  'crit-to-damage',
  'movespeed-payoff',
] as const;

export type Capability = (typeof CAPABILITY_VOCABULARY)[number];

export const CAPABILITY_SET: ReadonlySet<string> = new Set(CAPABILITY_VOCABULARY);

export function isCapability(value: string): value is Capability {
  return CAPABILITY_SET.has(value);
}

/** What one augment gives, wants, and cannot function without. */
export interface CapabilityProfile {
  /** capabilities this augment GIVES the build */
  provides: Capability[];
  /** capabilities that multiply it — it still works alone */
  wants: Capability[];
  /**
   * Capabilities without which it is nearly inert (an amplifier with nothing
   * to amplify). Rare and deliberately so: a false entry here tanks a pick
   * that was actually fine.
   */
  deadWithout: Capability[];
}

/**
 * Player-facing phrasing for a capability, used to explain WHY two picks
 * combine ("makes your damage-over-time crit"). Kept beside the vocabulary so
 * a new token cannot ship without a sentence a human can read.
 */
export const CAPABILITY_PHRASE: Record<Capability, string> = {
  'dot-crits': 'lets damage-over-time crit',
  'ability-crits': 'lets abilities crit',
  'heal-crits': 'lets heals and shields crit',
  'onhit-retrigger': 're-procs on-hit effects',
  'heal-amp': 'amplifies healing',
  'dmg-amp': 'amplifies damage',
  'resist-shred': 'shreds resists',
  'pen-source': 'adds penetration',
  'dot-source': 'damage-over-time',
  'onhit-effect': 'on-hit effects',
  'ability-damage': 'ability damage',
  'attack-damage-proc': 'attack procs',
  'heal-shield-source': 'healing and shielding',
  'pct-hp-damage': '%HP damage',
  'cc-payoff': 'pays off your CC',
  'crit-chance': 'crit chance',
  'ap-source': 'ability power',
  'ad-source': 'attack damage',
  'attack-frequency': 'attack speed',
  'ability-frequency': 'ability haste',
  'movespeed-source': 'move speed',
  'cc-source': 'crowd control',
  'tank-stats': 'resists and health',
  'sustain-source': 'sustain',
  'ap-to-attack': 'makes your attacks scale with AP',
  'ad-to-ap': 'converts AD into AP',
  'ap-to-ad': 'converts AP into AD',
  'crit-to-damage': 'converts crit into raw damage',
  'movespeed-payoff': 'turns move speed into damage',
};
