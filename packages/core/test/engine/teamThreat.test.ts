import { describe, expect, it } from 'vitest';
import type { DetectedOffer, EnemyIntel, TeamThreat } from '@arena-brain/shared';
import { CONTEXT_RULES, type EngineContext } from '../../src/engine/rules.js';
import { scoreOffer, tierFromScore } from '../../src/engine/scoring.js';
import { apexTeam, prevalence, teamHasShape } from '../../src/engine/teamThreat.js';
import { makeAxes, makeCatalogs, makeIntel, makeTeamThreat } from './fixtures.js';

const catalogs = makeCatalogs();

function team(
  teamKey: string,
  profile: Partial<TeamThreat['profile']>,
  extra: Partial<TeamThreat> = {},
): TeamThreat {
  return makeTeamThreat({
    teamKey,
    champions: [`${teamKey}a`, `${teamKey}b`, `${teamKey}c`],
    profile: { apShare: 0.3, adShare: 0.3, tankiness: 0.3, healing: 0.3, cc: 0.3, ...profile },
    ...extra,
  });
}

function ctxWith(intel: EnemyIntel): EngineContext {
  return { intel, priors: null, catalogs, round: 5 };
}

function grouped(teams: TeamThreat[], overallOverrides = {}): EnemyIntel {
  return makeIntel(overallOverrides, {
    teams,
    grouping: 'all',
    liveTeamCount: teams.filter((t) => !t.eliminated).length,
  });
}

const fired = (ctx: EngineContext): string[] =>
  CONTEXT_RULES.filter((r) => r.when(ctx)).map((r) => r.id);

describe('team shape thresholds', () => {
  it('a real 3-AD trio clears the damage threshold; a mixed one does not', () => {
    // Values taken from the real recording's final-tick per-trio profiles.
    expect(teamHasShape(team('T1', { adShare: 0.765 }), 'ad')).toBe(true);
    expect(teamHasShape(team('T2', { adShare: 0.478 }), 'ad')).toBe(false);
    expect(teamHasShape(team('T3', { adShare: 0.548 }), 'ad')).toBe(false);
  });

  /*
   * The property that stops per-team counters becoming a permanent
   * "+armor +MR on everything" wash — the failure mode a max-over-teams
   * aggregation produced when measured (ap fired on 1276/1360 ticks and ad on
   * 1360/1360, simultaneously).
   */
  it('no single team can be both ap-heavy and ad-heavy', () => {
    for (let ap = 0; ap <= 1.0001; ap += 0.05) {
      const t = team('T1', { apShare: ap, adShare: 1 - ap });
      expect(teamHasShape(t, 'ap') && teamHasShape(t, 'ad')).toBe(false);
    }
  });
});

describe('prevalence (layer 2)', () => {
  const lobby = grouped([
    team('T1', { adShare: 0.8 }),
    team('T2', { adShare: 0.8 }),
    team('T3', { apShare: 0.8 }),
    team('T4', { tankiness: 0.7 }),
    team('T5', { adShare: 0.4 }),
  ]);

  it('counts k of n live teams', () => {
    const p = prevalence(ctxWith(lobby), 'ad');
    expect(p).toEqual({ k: 2, n: 5, share: 0.4 });
  });

  it('fires at 2 of 5 and scales with the share', () => {
    const ctxLow = ctxWith(lobby);
    expect(fired(ctxLow)).toContain('teams-lean-ad');

    const heavy = grouped([
      team('T1', { adShare: 0.8 }),
      team('T2', { adShare: 0.8 }),
      team('T3', { adShare: 0.8 }),
      team('T4', { adShare: 0.8 }),
      team('T5', { adShare: 0.4 }),
    ]);
    const rule = CONTEXT_RULES.find((r) => r.id === 'teams-lean-ad')!;
    expect(rule.scaleBoosts!(ctxWith(heavy))).toBeGreaterThan(rule.scaleBoosts!(ctxLow));
  });

  it('does not fire on a single matching team', () => {
    const one = grouped([team('T1', { healing: 0.9 }), team('T2', {}), team('T3', {})]);
    expect(fired(ctxWith(one))).not.toContain('teams-heavy-heal');
  });

  it('ignores eliminated teams', () => {
    const withDead = grouped([
      team('T1', { adShare: 0.8 }, { eliminated: true }),
      team('T2', { adShare: 0.8 }, { eliminated: true }),
      team('T3', { apShare: 0.8 }),
      team('T4', { apShare: 0.8 }),
    ]);
    const p = prevalence(ctxWith(withDead), 'ad');
    expect(p).toEqual({ k: 0, n: 2, share: 0 });
    expect(fired(ctxWith(withDead))).toContain('teams-lean-ap');
  });

  /*
   * Everything per-team stays silent until the subteam tracker converges
   * (~round 3-4). Before that the engine must behave exactly as it did.
   */
  it('fires nothing when grouping is unresolved', () => {
    const ungrouped = makeIntel({}, {
      teams: [team('T1', { adShare: 0.9 }), team('T2', { adShare: 0.9 })],
      grouping: 'mine',
    });
    const ids = fired(ctxWith(ungrouped));
    expect(ids.filter((id) => id.startsWith('teams-') || id.startsWith('apex-'))).toEqual([]);
  });
});

describe('apex team (layer 3)', () => {
  it('names the kill-leading LIVE team, not a higher-kill dead one', () => {
    const intel = grouped([
      team('T1', { adShare: 0.8 }, { kills: 40, eliminated: true }),
      team('T2', { adShare: 0.8 }, { kills: 12 }),
      team('T3', { apShare: 0.8 }, { kills: 5 }),
    ]);
    expect(apexTeam(ctxWith(intel))?.teamKey).toBe('T2');
  });

  it('reasons name real champions', () => {
    const intel = grouped([
      makeTeamThreat({
        teamKey: 'T4',
        champions: ['Jhin', 'Urgot', 'Yorick'],
        kills: 37,
        profile: { apShare: 0.235, adShare: 0.765, tankiness: 0.3, healing: 0.3, cc: 0.3 },
      }),
      team('T5', { apShare: 0.5 }, { kills: 4 }),
    ]);
    const ctx = ctxWith(intel);
    const rule = CONTEXT_RULES.find((r) => r.id === 'apex-team-ad')!;
    expect(rule.when(ctx)).toBe(true);
    expect(rule.reason(ctx)).toBe('Jhin + Urgot + Yorick (37 kills) are 77% AD — armor pays');
  });

  it('drops the probabilistic framing when only one team is left', () => {
    const intel = grouped([
      makeTeamThreat({
        teamKey: 'T4',
        champions: ['Jhin', 'Urgot', 'Yorick'],
        kills: 37,
        profile: { apShare: 0.2, adShare: 0.8, tankiness: 0.3, healing: 0.3, cc: 0.3 },
      }),
    ]);
    const rule = CONTEXT_RULES.find((r) => r.id === 'apex-team-ad')!;
    expect(rule.reason(ctxWith(intel))).toMatch(/^Last team standing: Jhin \+ Urgot \+ Yorick/);
  });
});

describe('enemy build counters', () => {
  it('anti-heal in the pool penalises sustain picks', () => {
    const ctx = ctxWith(makeIntel({}, { overallAxes: makeAxes({ antiheal: 0.5 }) }));
    expect(fired(ctx)).toContain('enemy-antiheal');
  });

  it('penetration penalises resist picks and boosts raw HP', () => {
    const rule = CONTEXT_RULES.find((r) => r.id === 'enemy-penetration')!;
    expect(rule.tagPenalties).toMatchObject({ armor: 5, mr: 5 });
    expect(rule.when(ctxWith(makeIntel({}, { overallAxes: makeAxes({ penetration: 0.8 }) })))).toBe(
      true,
    );
  });

  it('burst and sustained are mutually exclusive', () => {
    for (let b = 0; b <= 1.0001; b += 0.05) {
      const ids = fired(ctxWith(makeIntel({}, { overallAxes: makeAxes({ burstiness: b }) })));
      expect(ids.includes('enemy-burst') && ids.includes('enemy-sustained')).toBe(false);
    }
  });
});

/*
 * context01 = clamp01(0.5 + boostSum/40), so boostSum >= 20 saturates. Ten new
 * rules could easily push every card past that and flatten the board into one
 * tier — which would make the panel useless in exactly the lobbies where the
 * new signal is strongest. This is the guard against that.
 */
describe('saturation guard', () => {
  it('three differently-tagged cards still rank distinctly under a full rule set', () => {
    const offer: DetectedOffer = {
      kind: 'augment',
      slots: [
        { slot: 0, rawText: 'Null Orb', matchedId: 107, matchedName: 'Null Orb', confidence: 1 },
        { slot: 1, rawText: 'Blood Pact', matchedId: 115, matchedName: 'Blood Pact', confidence: 1 },
        { slot: 2, rawText: 'Plain Buff', matchedId: 102, matchedName: 'Plain Buff', confidence: 1 },
      ],
      frames: 3,
      firstSeenAt: 0,
    };
    // Everything that can fire, fires: heavy AP + heavy heal + tanky + CC
    // lobby, all five teams matching every shape, and hostile counter axes.
    const hostile = grouped(
      [
        team('T1', { apShare: 0.9, tankiness: 0.8, cc: 0.8, healing: 0.9 }),
        team('T2', { apShare: 0.9, tankiness: 0.8, cc: 0.8, healing: 0.9 }),
        team('T3', { apShare: 0.9, tankiness: 0.8, cc: 0.8, healing: 0.9 }),
      ],
      { apShare: 0.9, tankiness: 0.9, healing: 0.9, cc: 0.9 },
    );
    hostile.overallAxes = makeAxes({ antiheal: 1, penetration: 1, burstiness: 1 });

    const ranked = scoreOffer(offer, ctxWith(hostile));
    const scores = ranked.map((r) => r.score);
    expect(new Set(scores).size).toBeGreaterThan(1);
    expect(new Set(ranked.map((r) => tierFromScore(r.score))).size).toBeGreaterThan(1);
    // The MR card must win an all-AP lobby; the sustain card must lose an
    // anti-heal one. If saturation flattened everything this would not hold.
    expect(ranked[0]!.name).toBe('Null Orb');
    expect(ranked[ranked.length - 1]!.name).toBe('Blood Pact');
  });
});
