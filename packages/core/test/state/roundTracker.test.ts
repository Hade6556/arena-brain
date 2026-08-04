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

  it('assumes round 4 on a 2500 edge with no prior estimate', () => {
    const clock = mkClock(0);
    const rt = new RoundTracker(clock);
    rt.observeGoldIncome(2500);
    expect(rt.estimate).toEqual({ round: 4, confidence: 'high' });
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
});
