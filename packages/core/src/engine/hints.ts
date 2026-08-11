import type { DetectedOffer, EnemyIntel, RankedOption } from '@arena-brain/shared';

/**
 * The offer-panel footer carries exactly ONE hint line. Two producers compete
 * for it: the reroll advisor (actionable RIGHT NOW) and the archetype build
 * hint (ambient). This is the single arbiter — the orchestrator must never
 * pick between them inline.
 */

/** Below this best-score, a fully-scored augment board reads as weak. */
const WEAK_BOARD_SCORE = 55;

/**
 * "None of these" advice: the panel always ranks the least-bad card, but
 * rerolls exist precisely for boards where the right play is to refuse all
 * three. Augment offers only (that is where reroll charges apply), all slots
 * matched (an unread card might be the good one), and phrased conditionally —
 * charge count is not OCR'd yet, so the hint must not nag when charges are
 * spent.
 */
export function weakBoardHint(
  offer: DetectedOffer | null,
  options: RankedOption[] | null,
): string | null {
  if (offer === null || options === null) return null;
  if (offer.kind !== 'augment') return null;
  if (options.length < 3) return null;
  if (!offer.slots.every((s) => s.matchedId !== undefined)) return null;
  if (!options.every((o) => o.score < WEAK_BOARD_SCORE)) return null;
  return 'Weak board — reroll if you have charges';
}

/**
 * Who is left and what they are made of, for the footer.
 *
 * Lowest precedence on purpose: it is situational awareness, not a decision.
 * It only appears when nothing more actionable wants the single footer line —
 * which in practice means late rounds, once the build hint has said its piece.
 */
export function threatHint(intel: EnemyIntel | null): string | null {
  if (intel === null || intel.grouping !== 'all') return null;
  const live = intel.teams.filter((t) => !t.eliminated);
  if (live.length === 0) return null;

  const apex = [...live].sort((a, b) => b.kills - a.kills || b.aliveCount - a.aliveCount)[0]!;
  const ad = Math.round(apex.profile.adShare * 100);
  const ap = Math.round(apex.profile.apShare * 100);
  const lean = ad > ap ? `${ad}% AD` : ap > ad ? `${ap}% AP` : 'mixed damage';

  if (live.length === 1) return `Last team: ${apex.champions.join(' + ')} — ${lean}`;
  return `${live.length} teams left · top threat ${apex.champions.join(' + ')} — ${lean}`;
}

/**
 * Reroll advice outranks the ambient build label, which outranks threat
 * awareness. One line, three producers, one arbiter — the orchestrator must
 * never pick between them inline.
 */
export function chooseOfferHint(
  offer: DetectedOffer | null,
  options: RankedOption[] | null,
  buildHint: string | null,
  intel: EnemyIntel | null = null,
): string | null {
  return weakBoardHint(offer, options) ?? buildHint ?? threatHint(intel);
}
