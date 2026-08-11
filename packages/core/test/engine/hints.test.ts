import { describe, expect, it } from 'vitest';
import type { DetectedOffer, RankedOption } from '@arena-brain/shared';
import { chooseOfferHint, threatHint, weakBoardHint } from '../../src/engine/hints.js';
import { makeIntel, makeTeamThreat } from './fixtures.js';

function offer(kind: DetectedOffer['kind'], matched: Array<number | undefined>): DetectedOffer {
  return {
    kind,
    slots: matched.map((id, i) => ({
      slot: i,
      rawText: `slot-${i}`,
      ...(id !== undefined ? { matchedId: id } : {}),
      confidence: 0.9,
    })),
    frames: 3,
    firstSeenAt: 0,
  };
}

function option(name: string, score: number): RankedOption {
  return { slot: 0, name, tier: score >= 65 ? 'A' : score >= 50 ? 'B' : 'C', score, reasons: [], badges: [] };
}

describe('weakBoardHint', () => {
  const weak = [option('a', 48), option('b', 51), option('c', 44)];

  it('flags a fully-matched, uniformly weak augment board', () => {
    expect(weakBoardHint(offer('augment', [1, 2, 3]), weak)).toBe(
      'Weak board — reroll if you have charges',
    );
  });

  it('stays quiet when any option clears the bar', () => {
    expect(weakBoardHint(offer('augment', [1, 2, 3]), [option('a', 48), option('b', 70), option('c', 44)])).toBeNull();
  });

  it('stays quiet on anvils (rerolls are for augment rounds)', () => {
    expect(weakBoardHint(offer('legendary-anvil', [1, 2, 3]), weak)).toBeNull();
  });

  it('stays quiet while a slot is unmatched — the unread card might be the good one', () => {
    expect(weakBoardHint(offer('augment', [1, undefined, 3]), weak)).toBeNull();
  });
});

describe('chooseOfferHint', () => {
  it('reroll advice outranks the ambient build label', () => {
    const weak = [option('a', 40), option('b', 41), option('c', 42)];
    expect(chooseOfferHint(offer('augment', [1, 2, 3]), weak, 'Your build: Unkillable')).toBe(
      'Weak board — reroll if you have charges',
    );
    expect(chooseOfferHint(offer('augment', [1, 2, 3]), [option('a', 80), option('b', 60), option('c', 55)], 'Your build: Unkillable')).toBe(
      'Your build: Unkillable',
    );
    expect(chooseOfferHint(null, null, null)).toBeNull();
  });
});

describe('threatHint', () => {
  const teams = (over: Partial<Parameters<typeof makeTeamThreat>[0]>[] = []) =>
    over.map((o) => makeTeamThreat({ teamKey: 'T?', ...o } as Parameters<typeof makeTeamThreat>[0]));

  it('stays silent until grouping resolves', () => {
    expect(threatHint(null)).toBeNull();
    expect(
      threatHint(makeIntel({}, { grouping: 'mine', teams: teams([{ teamKey: 'T1' }]) })),
    ).toBeNull();
  });

  it('names the top remaining threat and its damage lean', () => {
    const intel = makeIntel({}, {
      grouping: 'all',
      teams: teams([
        {
          teamKey: 'T4',
          champions: ['Jhin', 'Urgot', 'Yorick'],
          kills: 37,
          profile: { apShare: 0.23, adShare: 0.77, tankiness: 0.3, healing: 0.3, cc: 0.3 },
        },
        { teamKey: 'T5', champions: ['Ahri', 'Lux', 'Zed'], kills: 4 },
      ]),
    });
    expect(threatHint(intel)).toBe('2 teams left · top threat Jhin + Urgot + Yorick — 77% AD');
  });

  it('switches phrasing when one team remains', () => {
    const intel = makeIntel({}, {
      grouping: 'all',
      teams: teams([
        {
          teamKey: 'T4',
          champions: ['Jhin', 'Urgot', 'Yorick'],
          kills: 37,
          profile: { apShare: 0.23, adShare: 0.77, tankiness: 0.3, healing: 0.3, cc: 0.3 },
        },
        { teamKey: 'T5', champions: ['Ahri'], kills: 4, eliminated: true },
      ]),
    });
    expect(threatHint(intel)).toBe('Last team: Jhin + Urgot + Yorick — 77% AD');
  });

  /*
   * Lowest precedence of the three footer producers: it is awareness, not a
   * decision, so anything actionable takes the line first.
   */
  it('yields the footer to both reroll advice and the build label', () => {
    const intel = makeIntel({}, {
      grouping: 'all',
      teams: teams([{ teamKey: 'T4', champions: ['Jhin'], kills: 9 }]),
    });
    const weak = [option('a', 40), option('b', 41), option('c', 42)];
    expect(chooseOfferHint(offer('augment', [1, 2, 3]), weak, null, intel)).toBe(
      'Weak board — reroll if you have charges',
    );
    const strong = [option('a', 80), option('b', 60), option('c', 55)];
    expect(chooseOfferHint(offer('augment', [1, 2, 3]), strong, "Maokai's kit: Unkillable", intel)).toBe(
      "Maokai's kit: Unkillable",
    );
    expect(chooseOfferHint(offer('augment', [1, 2, 3]), strong, null, intel)).toContain('Jhin');
  });
});
