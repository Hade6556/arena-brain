import type { ChampionBaseline, ChampionStatPriors, PlayerState } from '@arena-brain/shared';
import { clamp01, mean } from './util.js';
import weights from './weights.json';

/**
 * Real duo synergy from OP.GG's per-champion `synergies` table (avg placement
 * when paired with each teammate champion). This data was fetched and parsed
 * from day one and never consumed — `scoring.ts` hardcoded `synergy01 = 0.5`.
 *
 * Group-relative placement, shrunk toward neutral by play count with the same
 * shrinkage constant `priorComponent` uses. Measured on real data (Garen,
 * avgPlace spread 3.27..3.86, plays 681..1284) the output spans ~0.40..0.64 —
 * at weight 0.10 that is a deliberate max ±1.4pt swing: teammate-pairing is a
 * per-round constant and must never crowd out prior/context, which actually
 * differentiate the three offered options.
 *
 * No teammate / no priors / no matching synergy entry => exactly 0.5, which is
 * bit-for-bit the pre-duo behaviour.
 */
export function duoFit01(teammates: PlayerState[], priors: ChampionStatPriors | null): number {
  if (priors === null || teammates.length === 0 || priors.synergies.length === 0) return 0.5;
  const groupMeanPlace = mean(priors.synergies.map((s) => s.avgPlace));
  if (!Number.isFinite(groupMeanPlace)) return 0.5;
  const values: number[] = [];
  for (const teammate of teammates) {
    if (teammate.championId === undefined) continue;
    const entry = priors.synergies.find((s) => s.championId === teammate.championId);
    if (entry === undefined) continue;
    const raw = clamp01((groupMeanPlace - entry.avgPlace + 1) / 2);
    values.push(0.5 + (raw - 0.5) * (entry.plays / (entry.plays + weights.shrinkageK)));
  }
  return values.length > 0 ? mean(values) : 0.5;
}

export interface DuoCandidateFit {
  /** synergy component 0..1 for THIS candidate (base track record + role fit) */
  value: number;
  /** the partner role the candidate complements; null = no role fit fired */
  role: 'frontline' | 'carry' | 'enchanter' | null;
}

/**
 * Per-CANDIDATE duo fit on top of the track-record base — the piece that lets
 * the duo actually prefer one card over another (the base is a per-offer
 * constant). Role mapping is deliberately coarse (the closed EffectTag
 * vocabulary has no 'peel'/'follow-up' tags) and the delta small: at synergy
 * weight 0.10, +0.06 is +0.6pt — a tiebreaker, never a verdict.
 *   frontline partner -> your damage output is protected: damage tags fit
 *   squishy-carry partner -> they need peel: cc/shield/defensive tags fit
 *   enchanter partner -> they amplify sustained output: onhit/as/damage fit
 */
export function duoCandidateFit01(
  base: number,
  partner: ChampionBaseline | undefined,
  tagSet: ReadonlySet<string>,
): DuoCandidateFit {
  if (partner === undefined) return { value: base, role: null };
  const classes = partner.classes ?? [];
  const frontline =
    partner.engage === 'tank-frontline' || classes.includes('Tank') || partner.tank >= 0.6;
  const enchanter = partner.engage === 'enchanter';
  const squishyCarry =
    !frontline &&
    !enchanter &&
    (classes.includes('Marksman') ||
      partner.engage === 'assassin' ||
      partner.engage === 'artillery');

  if (frontline && ['ad', 'ap', 'crit', 'onhit', 'attackspeed'].some((t) => tagSet.has(t))) {
    return { value: clamp01(base + 0.06), role: 'frontline' };
  }
  if (squishyCarry && ['cc', 'shield', 'tank', 'armor', 'mr', 'health'].some((t) => tagSet.has(t))) {
    return { value: clamp01(base + 0.06), role: 'carry' };
  }
  if (enchanter && ['onhit', 'attackspeed', 'ad', 'ap', 'sustain'].some((t) => tagSet.has(t))) {
    return { value: clamp01(base + 0.05), role: 'enchanter' };
  }
  return { value: base, role: null };
}
