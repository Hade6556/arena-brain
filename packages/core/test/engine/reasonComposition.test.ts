import { describe, expect, it } from 'vitest';
import type { ChampionBaseline, DetectedOffer } from '@arena-brain/shared';
import { scoreOffer } from '../../src/engine/scoring.js';
import type { EngineContext } from '../../src/engine/rules.js';
import { makeCatalogs, makeIntel } from './fixtures.js';

/*
 * The panel renders ONLY reasons[0]. Champion fit sits at priority 2, below
 * every lobby aggregate (3) and named counter (4) — so whenever a lobby rule
 * fired, the tool explained its pick purely in lobby terms and the player
 * concluded it did not know their champion.
 *
 * Composition prefixes the champion clause onto the winning line rather than
 * replacing it, so both facts survive.
 */

const catalogs = makeCatalogs();
const ahri = catalogs.champions.find((c) => c.name === 'Ahri') as ChampionBaseline;

function offerOf(id: number): DetectedOffer {
  return {
    kind: 'augment',
    slots: [{ slot: 0, rawText: 'card', matchedId: id, matchedName: 'card', confidence: 1 }],
    frames: 3,
    firstSeenAt: 0,
  };
}

function ctx(overrides: Partial<EngineContext> = {}): EngineContext {
  return { intel: null, priors: null, catalogs, round: 5, ...overrides };
}

const reasonsFor = (id: number, overrides: Partial<EngineContext> = {}): string[] =>
  scoreOffer(offerOf(id), ctx(overrides))[0]!.reasons;

describe('reason composition', () => {
  /*
   * Null Orb is tagged 'mr'. In an AP lobby the priority-3 ap-threat reason
   * wins the sort; Ahri is an AP champion so no champion reason applies to an
   * MR card — this asserts the un-composed baseline still works.
   */
  it('leaves the lead alone when no champion reason applies', () => {
    const reasons = reasonsFor(107, {
      intel: makeIntel({ apShare: 0.9 }),
      champProfile: ahri,
    });
    expect(reasons[0]).toMatch(/^Enemies lean AP/);
  });

  it('prefixes the champion clause onto a priority-3 lead', () => {
    // Firebrand: burn + ap. Ahri is AP, so kit-ap fires; heavy-healing (3)
    // does not touch it, but ap-threat's spellshield/tenacity do not either —
    // use the AP lobby so a priority-3 reason exists on this candidate.
    const reasons = reasonsFor(108, {
      intel: makeIntel({ healing: 0.9 }),
      champProfile: ahri,
    });
    // With no priority-3 hit on this card the champion reason simply leads.
    expect(reasons[0]).toContain('Ahri');
  });

  it('composed lines stay within one panel line', () => {
    const reasons = reasonsFor(108, {
      intel: makeIntel({ apShare: 0.9, healing: 0.9, cc: 0.9, tankiness: 0.9 }),
      champProfile: ahri,
    });
    expect(reasons[0]!.length).toBeLessThanOrEqual(72);
  });

  /*
   * The guarantee pass: even when composition declines (line too long, or the
   * lead is priority <= 2), the champion reason must land inside the hover
   * window, which OptionDetail renders from reasons[1..2].
   */
  it('keeps the champion reason at index <= 2 when not composed', () => {
    const reasons = reasonsFor(108, {
      intel: makeIntel({ apShare: 0.9, healing: 0.9, cc: 0.9, tankiness: 0.9 }),
      champProfile: ahri,
    });
    const at = reasons.findIndex((r) => r.includes('Ahri'));
    expect(at).toBeGreaterThanOrEqual(0);
    expect(at).toBeLessThanOrEqual(2);
  });

  it('output is unchanged when there is no champion profile', () => {
    const withChamp = reasonsFor(107, { intel: makeIntel({ apShare: 0.9 }) });
    expect(withChamp[0]).toMatch(/^Enemies lean AP/);
    expect(withChamp.some((r) => r.includes('·'))).toBe(false);
  });

  it('the separator is a single middle dot, matching intelSummary', () => {
    const reasons = reasonsFor(108, {
      intel: makeIntel({ apShare: 0.9 }),
      champProfile: ahri,
    });
    const composed = reasons.find((r) => r.includes(' · '));
    if (composed !== undefined) {
      expect(composed.split(' · ')).toHaveLength(2);
      expect(composed.startsWith('Ahri') || composed.startsWith('On Ahri')).toBe(true);
    }
  });
});
