import { describe, expect, it } from 'vitest';
import { RoundTracker } from '../../src/state/roundTracker.js';
import { mkClock } from './helpers.js';

describe('RoundTracker', () => {
  it('starts with no estimate', () => {
    const rt = new RoundTracker(mkClock());
    expect(rt.estimate).toEqual({ round: null, confidence: 'low' });
  });

  it('tracks the scripted rounds 1..9 with augment snap to 10', () => {
    const clock = mkClock(0);
    const rt = new RoundTracker(clock);

    rt.observeGoldIncome(500);
    expect(rt.estimate).toEqual({ round: 1, confidence: 'high' });

    clock.advance(30_000);
    rt.observeShopEntered();
    expect(rt.estimate).toEqual({ round: 2, confidence: 'medium' });

    clock.advance(30_000);
    rt.observeShopEntered();
    expect(rt.estimate).toEqual({ round: 3, confidence: 'medium' });

    clock.advance(30_000);
    rt.observeGoldIncome(2500);
    expect(rt.estimate).toEqual({ round: 4, confidence: 'high' });

    clock.advance(30_000);
    rt.observeShopEntered();
    expect(rt.estimate.round).toBe(5);

    clock.advance(30_000);
    rt.observeGoldIncome(2500);
    expect(rt.estimate).toEqual({ round: 6, confidence: 'high' });

    clock.advance(30_000);
    rt.observeShopEntered();
    expect(rt.estimate).toEqual({ round: 7, confidence: 'medium' });

    clock.advance(30_000);
    rt.observeShopEntered();
    expect(rt.estimate).toEqual({ round: 8, confidence: 'low' });

    clock.advance(30_000);
    rt.observeGoldIncome(2500);
    expect(rt.estimate).toEqual({ round: 9, confidence: 'high' });

    rt.observeAugmentOffer();
    expect(rt.estimate.round).toBeGreaterThanOrEqual(9);
    expect(rt.estimate).toEqual({ round: 10, confidence: 'high' });
  });

  it('ignores shopEntered in the same tick window as an income edge', () => {
    const clock = mkClock(0);
    const rt = new RoundTracker(clock);
    rt.observeGoldIncome(500);
    rt.observeShopEntered();
    expect(rt.estimate).toEqual({ round: 1, confidence: 'high' });

    clock.advance(1_000);
    rt.observeShopEntered();
    expect(rt.estimate).toEqual({ round: 1, confidence: 'high' });

    clock.advance(30_000);
    rt.observeShopEntered();
    expect(rt.estimate).toEqual({ round: 2, confidence: 'medium' });
  });

  it('assumes round 4 on a cold-start 2500 edge, but only at LOW confidence', () => {
    // A mid-game app start sees the same edge at round 9+ — the guess must
    // not read as trustworthy until a banner confirms it.
    const clock = mkClock(0);
    const rt = new RoundTracker(clock);
    rt.observeGoldIncome(2500);
    expect(rt.estimate).toEqual({ round: 4, confidence: 'low' });
    clock.advance(35_000);
    rt.observeBanner(11);
    expect(rt.estimate).toEqual({ round: 11, confidence: 'high' });
  });

  it('keeps a null estimate on shopEntered when nothing is known yet', () => {
    const clock = mkClock(0);
    const rt = new RoundTracker(clock);
    rt.observeShopEntered();
    expect(rt.estimate).toEqual({ round: null, confidence: 'low' });
  });

  it('snaps augment rounds from any estimate', () => {
    const clock = mkClock(0);
    const rt = new RoundTracker(clock);
    rt.observeGoldIncome(500);
    rt.observeAugmentOffer();
    expect(rt.estimate).toEqual({ round: 1, confidence: 'high' });

    clock.advance(30_000);
    rt.observeShopEntered();
    expect(rt.estimate.round).toBe(2);
    rt.observeAugmentOffer();
    expect(rt.estimate).toEqual({ round: 3, confidence: 'high' });
  });

  it('advances through the 2500 income schedule strictly beyond the estimate', () => {
    const clock = mkClock(0);
    const rt = new RoundTracker(clock);
    rt.observeGoldIncome(2500); // 4
    clock.advance(30_000);
    rt.observeGoldIncome(2500); // 6
    expect(rt.estimate).toEqual({ round: 6, confidence: 'high' });
    clock.advance(30_000);
    rt.observeGoldIncome(2500); // 9
    clock.advance(30_000);
    rt.observeGoldIncome(2500); // 11
    clock.advance(30_000);
    rt.observeGoldIncome(2500); // 13
    clock.advance(30_000);
    rt.observeGoldIncome(2500); // 15
    expect(rt.estimate).toEqual({ round: 15, confidence: 'high' });
    clock.advance(30_000);
    rt.observeGoldIncome(2500); // schedule exhausted: hold
    expect(rt.estimate).toEqual({ round: 15, confidence: 'high' });
  });

  it('a 500 edge NEVER resets an existing estimate (v0.2.1 freeze regression)', () => {
    const clock = mkClock(0);
    const rt = new RoundTracker(clock);
    rt.observeGoldIncome(500);
    clock.advance(60_000);
    rt.observeGoldIncome(2500); // -> 4
    clock.advance(60_000);
    // Stray ~500g delta mid-game (kill echo / stipend) — the old tracker
    // snapped straight back to round 1 here, freezing the estimate forever.
    rt.observeGoldIncome(500);
    expect(rt.estimate).toEqual({ round: 4, confidence: 'high' });
  });

  it('debounces repeat payout classifications inside one shop phase', () => {
    const clock = mkClock(0);
    const rt = new RoundTracker(clock);
    rt.observeGoldIncome(2500); // -> 4 (cold start: low confidence until confirmed)
    clock.advance(17_000);
    // Observed in the real recording: +780/+1040 fires, then +2000 seventeen
    // seconds later classifies again. Same grant — must not advance to 6.
    rt.observeGoldIncome(2500);
    expect(rt.estimate).toEqual({ round: 4, confidence: 'low' });
    clock.advance(90_000);
    rt.observeGoldIncome(2500);
    expect(rt.estimate).toEqual({ round: 6, confidence: 'high' });
  });

  it('the OCR banner is authoritative over every inferred signal', () => {
    const clock = mkClock(0);
    const rt = new RoundTracker(clock);
    rt.observeGoldIncome(500); // 1
    clock.advance(60_000);
    rt.observeBanner(7);
    expect(rt.estimate).toEqual({ round: 7, confidence: 'high' });
    // A BACKWARDS read needs a confirming second read — OCR can truncate
    // "ROUND 11" into "ROUND 1", and one glitched frame must never reset.
    rt.observeBanner(6);
    expect(rt.estimate).toEqual({ round: 7, confidence: 'high' });
    rt.observeBanner(6);
    expect(rt.estimate).toEqual({ round: 6, confidence: 'high' });
    // Garbage reads are rejected.
    rt.observeBanner(0);
    rt.observeBanner(99);
    rt.observeBanner(6.5);
    expect(rt.estimate).toEqual({ round: 6, confidence: 'high' });
  });

  it('a single truncated backwards read cannot reset the round (11 -> "1")', () => {
    const clock = mkClock(0);
    const rt = new RoundTracker(clock);
    rt.observeBanner(11);
    rt.observeBanner(1); // truncated read of "ROUND 11"
    expect(rt.estimate.round).toBe(11);
    rt.observeBanner(11); // next clean read; the pending 1 is discarded
    rt.observeBanner(1);
    expect(rt.estimate.round).toBe(11);
  });

  it('a banner anchor absorbs the same transition\'s income and shop signals', () => {
    const clock = mkClock(0);
    const rt = new RoundTracker(clock);
    rt.observeGoldIncome(2500); // -> 4
    clock.advance(120_000);
    rt.observeBanner(6); // banner reads the new round FIRST
    expect(rt.estimate).toEqual({ round: 6, confidence: 'high' });
    // The payout edge of the SAME round-6 transition arrives moments later —
    // it must confirm 6, not advance to 9.
    clock.advance(5_000);
    rt.observeGoldIncome(2500);
    expect(rt.estimate).toEqual({ round: 6, confidence: 'high' });
    // Shop-entered from the same transition must not increment either.
    clock.advance(2_000);
    rt.observeShopEntered();
    expect(rt.estimate).toEqual({ round: 6, confidence: 'high' });
    // Well after the transition, inference works normally again.
    clock.advance(100_000);
    rt.observeShopEntered();
    expect(rt.estimate.round).toBe(7);
  });

  it('reset() drops everything for a new game (game-2 staleness regression)', () => {
    const clock = mkClock(0);
    const rt = new RoundTracker(clock);
    rt.observeGoldIncome(2500);
    clock.advance(60_000);
    rt.observeGoldIncome(2500);
    rt.observeAugmentOffer();
    expect(rt.estimate.round).toBeGreaterThanOrEqual(6);
    rt.reset();
    expect(rt.estimate).toEqual({ round: null, confidence: 'low' });
    // Game 2's R1 grant re-establishes round 1 (the old accidental self-heal,
    // now explicit).
    clock.advance(30_000);
    rt.observeGoldIncome(500);
    expect(rt.estimate).toEqual({ round: 1, confidence: 'high' });
  });

  it('replays the REAL recorded income sequence without freezing at round 1', () => {
    // Condensed from recordings/20260804-055957/game.jsonl (gameTime ms, gold
    // deltas as observed). The old tracker+detector ended this game at round 1.
    const clock = mkClock(6_000);
    const rt = new RoundTracker(clock);

    rt.observeGoldIncome(500); // t=6s   +400 (R1 grant)
    expect(rt.estimate.round).toBe(1);

    clock.advance(386_000); // t=392s  +1040+1040 stitched => payout (R4)
    rt.observeGoldIncome(2500);
    expect(rt.estimate.round).toBe(4);

    clock.advance(235_000); // t=627s  +780+1040 => payout (R6)
    rt.observeGoldIncome(2500);
    expect(rt.estimate.round).toBe(6);

    clock.advance(18_000); // t=645s  +2000 echo of the SAME grant
    rt.observeGoldIncome(2500);
    expect(rt.estimate.round).toBe(6);

    clock.advance(337_000); // t=982s  +1040+1040 => payout (R9)
    rt.observeGoldIncome(2500);
    expect(rt.estimate.round).toBe(9);

    clock.advance(210_000); // t=1192s +1040+1040 => payout (R11)
    rt.observeGoldIncome(2500);
    expect(rt.estimate.round).toBe(11);

    clock.advance(117_000); // t=1309s stray +575 => 500-class; must NOT reset
    rt.observeGoldIncome(500);
    expect(rt.estimate.round).toBe(11);

    // Banner scan mid-R12 corrects the estimate exactly.
    clock.advance(120_000);
    rt.observeBanner(12);
    expect(rt.estimate).toEqual({ round: 12, confidence: 'high' });
  });
});
