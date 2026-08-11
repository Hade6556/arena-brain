import { describe, expect, it } from 'vitest';
import { OverlayViewModelSchema, type EnemyIntel, type RankedOption } from '@arena-brain/shared';
import { buildViewModel, type VmInputs } from '../../src/engine/viewModel.js';
import { makeAxes, makeGameState, makePlayer, makeTeamThreat } from './fixtures.js';

function makeIntelVmFixture(): EnemyIntel {
  return {
    overall: { apShare: 0.62, adShare: 0.3, tankiness: 0.4, healing: 0.6, cc: 0.3 },
    overallAxes: makeAxes(),
    liveTeamCount: 4,
    grouping: 'all',
    teams: [
      makeTeamThreat({
        teamKey: 'T2',
        champions: ['Ahri', 'Darius'],
        kills: 6,
        profile: { apShare: 0.5, adShare: 0.4, tankiness: 0.4, healing: 0.3, cc: 0.4 },
      }),
      makeTeamThreat({
        teamKey: 'T3',
        champions: ['Soraka'],
        kills: 1,
        profile: { apShare: 0.7, adShare: 0.1, tankiness: 0.2, healing: 0.9, cc: 0.4 },
      }),
      makeTeamThreat({
        teamKey: 'T4',
        champions: ['Garen', 'Garen'],
        kills: 9,
        profile: { apShare: 0.0, adShare: 0.6, tankiness: 0.8, healing: 0.3, cc: 0.2 },
      }),
      makeTeamThreat({
        teamKey: 'T5',
        champions: ['Ahri'],
        kills: 3,
        profile: { apShare: 0.9, adShare: 0.1, tankiness: 0.2, healing: 0.1, cc: 0.5 },
      }),
    ],
  };
}

function validOption(): RankedOption {
  return {
    slot: 0,
    name: 'Heal Hater',
    tier: 'A',
    score: 66.2,
    avgPlacement: 3,
    pickRatePct: 20,
    reasons: ['Heavy healing in lobby — anti-heal is valuable'],
    badges: ['Anti-heal'],
  };
}

function makeInputs(overrides: Partial<VmInputs> = {}): VmInputs {
  const me = makePlayer({
    championName: 'Garen',
    championId: 86,
    team: '1',
    isSelf: true,
    scores: { kills: 3, deaths: 1, assists: 2, creepScore: 0, wardScore: 0 },
  });
  return {
    liveStatus: 'live',
    statsSource: 'opgg',
    ocrStatus: 'ok',
    patch: '26.9',
    phase: 'SHOP',
    round: { round: 5, confidence: 'high' },
    gs: makeGameState([me]),
    intel: makeIntelVmFixture(),
    offer: {
      kind: 'augment',
      rarity: 'gold',
      slots: [{ slot: 0, rawText: 'Heal Hater', matchedId: 101, confidence: 0.9 }],
      frames: 3,
      firstSeenAt: 3000,
    },
    rankedOptions: [validOption()],
    goldPlan: {
      primary: { title: 'Hold your gold', detail: 'Bank until R6 income (+2500g)', reasons: [] },
      alternatives: [],
      projection: ['R6 income +2500 -> afford Deathcap (2500g)'],
    },
    toasts: ['Offer detected'],
    now: 5000,
    ...overrides,
  };
}

describe('buildViewModel', () => {
  it('produces a schema-valid view model', () => {
    const vm = buildViewModel(makeInputs());
    expect(() => OverlayViewModelSchema.parse(vm)).not.toThrow();
    expect(vm.status).toEqual({ liveClient: 'live', statsSource: 'opgg', ocr: 'ok', patch: '26.9' });
    expect(vm.phase).toBe('SHOP');
    expect(vm.round).toEqual({ estimate: 5, confidence: 'high' });
  });

  it('assembles me from game state with K/D/A and active-player gold', () => {
    const vm = buildViewModel(makeInputs());
    expect(vm.me).toEqual({ championName: 'Garen', gold: 1200, level: 5, kda: '3/1/2' });
  });

  it('summarizes enemy intel and picks top 3 teams by kills', () => {
    const vm = buildViewModel(makeInputs());
    // How many teams remain leads the summary — the single most orienting fact
    // late in a game, and free now that subteam grouping is recovered.
    expect(vm.enemyIntel!.summary).toBe('4 teams left · Lobby leans AP (62%) · heavy healing');
    expect(vm.enemyIntel!.apSharePct).toBe(62);
    expect(vm.enemyIntel!.adSharePct).toBe(30);
    expect(vm.enemyIntel!.topThreats).toHaveLength(3);
    expect(vm.enemyIntel!.liveTeams).toBe(4);
    expect(vm.enemyIntel!.grouping).toBe('all');
    expect(vm.enemyIntel!.topThreats.map((t) => t.teamLabel)).toEqual(['T4', 'T2', 'T5']);
    expect(vm.enemyIntel!.topThreats[0]!.kills).toBe(9);
  });

  it('computes detectedAgo in seconds from firstSeenAt', () => {
    const vm = buildViewModel(makeInputs());
    expect(vm.offerPanel!.detectedAgo).toBe(2);
    expect(vm.offerPanel!.kind).toBe('augment');
    expect(vm.offerPanel!.rarity).toBe('gold');
    expect(vm.offerPanel!.options).toHaveLength(1);
  });

  it('handles missing game state, intel and offer with nulls', () => {
    const vm = buildViewModel(makeInputs({
      gs: null,
      intel: null,
      offer: null,
      rankedOptions: null,
      goldPlan: null,
      liveStatus: 'waiting',
    }));
    expect(vm.me).toBeNull();
    expect(vm.enemyIntel).toBeNull();
    expect(vm.offerPanel).toBeNull();
    expect(vm.goldPlan).toBeNull();
    expect(vm.status.liveClient).toBe('waiting');
  });

  it('throws when a win rate is smuggled into a ranked option', () => {
    const smuggled = { ...validOption(), winRate: 0.61 } as unknown as RankedOption;
    expect(() => buildViewModel(makeInputs({ rankedOptions: [smuggled] }))).toThrow();
  });
});
