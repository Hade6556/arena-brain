import type { ChampionStatPriors, PlayerState } from '@arena-brain/shared';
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
