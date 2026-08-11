import {
  OverlayViewModelSchema,
  type DetectedOffer,
  type EnemyIntel,
  type GameState,
  type GoldPlanVm,
  type LiveClientStatus,
  type OverlayViewModel,
  type Phase,
  type RankedOption,
  type RoundEstimate,
  type StatsSource,
} from '@arena-brain/shared';
import { round1 } from './util.js';

export interface VmInputs {
  liveStatus: LiveClientStatus;
  statsSource: StatsSource;
  ocrStatus: 'off' | 'killed' | 'idle' | 'ok' | 'degraded';
  /** Human line for non-scanning OCR states, rendered in place of "Scanning…". */
  ocrHint?: string;
  patch?: string;
  phase: Phase;
  round: RoundEstimate;
  gs: GameState | null;
  intel: EnemyIntel | null;
  offer: DetectedOffer | null;
  rankedOptions: RankedOption[] | null;
  /** Build-direction label from archetype detection (engine/archetype.ts). */
  buildHint?: string | null;
  goldPlan: GoldPlanVm | null;
  toasts: string[];
  now: number;
}

function intelSummary(intel: EnemyIntel): string {
  const ap = Math.round(intel.overall.apShare * 100);
  const ad = Math.round(intel.overall.adShare * 100);
  const base =
    ap > ad ? `Lobby leans AP (${ap}%)` : ad > ap ? `Lobby leans AD (${ad}%)` : 'Mixed damage lobby';
  const notes: string[] = [];
  if (intel.overall.healing > 0.5) notes.push('heavy healing');
  if (intel.overall.tankiness > 0.6) notes.push('tanky');
  if (intel.overall.cc > 0.6) notes.push('high CC');
  // How many teams are left is the single most orienting fact late in a game,
  // and it is free now that grouping is recovered.
  const lead = intel.liveTeamCount > 0 ? [`${intel.liveTeamCount} teams left`] : [];
  return [...lead, base, ...notes].join(' · ');
}

/** "77% AD · sustained · anti-heal" — composition, never a win rate. */
function threatShape(team: EnemyIntel['teams'][number]): string | undefined {
  const parts: string[] = [];
  const ad = Math.round(team.profile.adShare * 100);
  const ap = Math.round(team.profile.apShare * 100);
  if (ad > ap) parts.push(`${ad}% AD`);
  else if (ap > ad) parts.push(`${ap}% AP`);
  if (team.profile.tankiness > 0.6) parts.push('tanky');
  if (team.axes.burstiness >= 0.65) parts.push('burst');
  else if (team.axes.burstiness <= 0.35) parts.push('sustained');
  if (team.axes.antiheal >= 0.34) parts.push('anti-heal');
  return parts.length > 0 ? parts.join(' · ') : undefined;
}

export function buildViewModel(i: VmInputs): OverlayViewModel {
  const me = i.gs?.me
    ? {
        championName: i.gs.me.championName,
        gold: i.gs.activePlayer?.currentGold ?? 0,
        level: i.gs.me.level,
        kda: `${i.gs.me.scores.kills}/${i.gs.me.scores.deaths}/${i.gs.me.scores.assists}`,
      }
    : null;

  const enemyIntel = i.intel
    ? {
        summary: intelSummary(i.intel),
        apSharePct: Math.round(i.intel.overall.apShare * 100),
        adSharePct: Math.round(i.intel.overall.adShare * 100),
        tankiness01: i.intel.overall.tankiness,
        healing01: i.intel.overall.healing,
        cc01: i.intel.overall.cc,
        liveTeams: i.intel.liveTeamCount,
        grouping: i.intel.grouping,
        // Live teams first, then by kills: an eliminated trio is history, and
        // pushing it above a live one wastes the three visible rows.
        topThreats: [...i.intel.teams]
          .sort((a, b) => Number(a.eliminated) - Number(b.eliminated) || b.kills - a.kills)
          .slice(0, 3)
          .map((t) => {
            const shape = threatShape(t);
            return {
              teamLabel: t.teamKey,
              champions: t.champions,
              kills: t.kills,
              eliminated: t.eliminated,
              ...(shape !== undefined ? { shape } : {}),
            };
          }),
      }
    : null;

  const offerPanel = i.offer
    ? {
        kind: i.offer.kind,
        ...(i.offer.rarity !== undefined ? { rarity: i.offer.rarity } : {}),
        options: i.rankedOptions ?? [],
        detectedAgo: round1((i.now - i.offer.firstSeenAt) / 1000),
        ...(i.buildHint != null && i.buildHint !== '' ? { buildHint: i.buildHint } : {}),
      }
    : null;

  return OverlayViewModelSchema.parse({
    status: {
      liveClient: i.liveStatus,
      statsSource: i.statsSource,
      ocr: i.ocrStatus,
      ...(i.ocrHint !== undefined ? { ocrHint: i.ocrHint } : {}),
      ...(i.patch !== undefined ? { patch: i.patch } : {}),
    },
    phase: i.phase,
    round: { estimate: i.round.round, confidence: i.round.confidence },
    me,
    enemyIntel,
    offerPanel,
    goldPlan: i.goldPlan,
    toasts: i.toasts,
  });
}
