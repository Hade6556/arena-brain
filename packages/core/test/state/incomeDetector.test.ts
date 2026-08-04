import { describe, expect, it } from 'vitest';
import {
  DEFAULT_INCOME_WINDOWS,
  GoldIncomeDetector,
} from '../../src/state/incomeDetector.js';
import type { IncomeEdge } from '../../src/state/incomeDetector.js';

/** Feed a single delta on top of a fresh baseline of 1000 gold. */
function singleDelta(delta: number): IncomeEdge | null {
  const d = new GoldIncomeDetector();
  expect(d.observe(1000, 0)).toBeNull();
  return d.observe(1000 + delta, 1000);
}

describe('GoldIncomeDetector', () => {
  it('exposes the documented default windows', () => {
    expect(DEFAULT_INCOME_WINDOWS).toEqual({
      r1: [450, 700],
      payout: [2400, 3000],
      maxSpanMs: 2500,
    });
  });

  it('records a baseline on the first observe and never fires on it', () => {
    const d = new GoldIncomeDetector();
    // Even a value that would be a perfect edge as a delta is only a baseline.
    expect(d.observe(2500, 0)).toBeNull();
    // ...and the next tick measures against it.
    expect(d.observe(2500, 500)).toBeNull();
  });

  describe('single-tick window boundaries', () => {
    const cases: Array<[number, 500 | 2500 | null]> = [
      [449, null],
      [450, 500],
      [700, 500],
      [701, null],
      [2399, null],
      [2400, 2500],
      [3000, 2500],
      [3001, null],
    ];
    for (const [delta, expected] of cases) {
      it(`delta ${delta} => ${expected ?? 'no edge'}`, () => {
        const edge = singleDelta(delta);
        if (expected === null) {
          expect(edge).toBeNull();
        } else {
          expect(edge).toEqual({ amount: expected, windowSum: delta, ticks: 1 });
        }
      });
    }
  });

  it('exact 500 and 2500 still classify (v0.1 behavior preserved)', () => {
    expect(singleDelta(500)).toEqual({ amount: 500, windowSum: 500, ticks: 1 });
    expect(singleDelta(2500)).toEqual({ amount: 2500, windowSum: 2500, ticks: 1 });
  });

  it('stitches a 300 + 250 split into one 500 edge within the span', () => {
    const d = new GoldIncomeDetector();
    expect(d.observe(1000, 0)).toBeNull();
    expect(d.observe(1300, 500)).toBeNull();
    expect(d.observe(1550, 1200)).toEqual({ amount: 500, windowSum: 550, ticks: 2 });
  });

  it('stitches a split payout into one 2500 edge', () => {
    const d = new GoldIncomeDetector();
    expect(d.observe(0, 0)).toBeNull();
    expect(d.observe(1200, 400)).toBeNull();
    expect(d.observe(2500, 900)).toEqual({ amount: 2500, windowSum: 2500, ticks: 2 });
  });

  it('does not stitch the same split once it exceeds maxSpanMs', () => {
    const d = new GoldIncomeDetector();
    expect(d.observe(1000, 0)).toBeNull();
    expect(d.observe(1300, 500)).toBeNull();
    // 2501ms after the first half — one millisecond past the window.
    expect(d.observe(1550, 3001)).toBeNull();
  });

  it('stitches exactly at maxSpanMs (inclusive boundary)', () => {
    const d = new GoldIncomeDetector();
    expect(d.observe(1000, 0)).toBeNull();
    expect(d.observe(1300, 500)).toBeNull();
    expect(d.observe(1550, 3000)).toEqual({ amount: 500, windowSum: 550, ticks: 2 });
  });

  it('clears the pending window on a purchase (negative delta)', () => {
    const d = new GoldIncomeDetector();
    expect(d.observe(1000, 0)).toBeNull();
    expect(d.observe(1300, 200)).toBeNull();
    // Bought something for 100 — the buffered 300 is no longer income evidence.
    expect(d.observe(1200, 400)).toBeNull();
    // 250 more would have summed to 550 with the discarded 300; it must not fire.
    expect(d.observe(1450, 600)).toBeNull();
  });

  it('clears the pending window on a flat tick (zero delta)', () => {
    const d = new GoldIncomeDetector();
    expect(d.observe(1000, 0)).toBeNull();
    expect(d.observe(1300, 200)).toBeNull();
    expect(d.observe(1300, 400)).toBeNull();
    expect(d.observe(1550, 600)).toBeNull();
  });

  it('does not double-fire on the tick after a stitched edge', () => {
    const d = new GoldIncomeDetector();
    expect(d.observe(1000, 0)).toBeNull();
    expect(d.observe(1300, 500)).toBeNull();
    expect(d.observe(1550, 1000)).toEqual({ amount: 500, windowSum: 550, ticks: 2 });
    // 250 + the just-consumed 250 would be 500 if the buffer had survived.
    expect(d.observe(1800, 1500)).toBeNull();
  });

  it('does not double-fire on the tick after a single-tick edge', () => {
    const d = new GoldIncomeDetector();
    expect(d.observe(1000, 0)).toBeNull();
    expect(d.observe(1500, 500)).toEqual({ amount: 500, windowSum: 500, ticks: 1 });
    // Combat gold that alone is below the window must not sum with the 500.
    expect(d.observe(1560, 1000)).toBeNull();
    expect(d.observe(1620, 1500)).toBeNull();
  });

  it('ignores small combat trickle and still catches the next real grant', () => {
    const d = new GoldIncomeDetector();
    expect(d.observe(0, 0)).toBeNull();
    expect(d.observe(25, 500)).toBeNull();
    expect(d.observe(60, 1000)).toBeNull();
    expect(d.observe(95, 1500)).toBeNull();
    expect(d.observe(2595, 2000)).toEqual({ amount: 2500, windowSum: 2500, ticks: 1 });
  });

  it('reset() drops the baseline and the pending window', () => {
    const d = new GoldIncomeDetector();
    expect(d.observe(1000, 0)).toBeNull();
    expect(d.observe(1300, 200)).toBeNull();
    d.reset();
    // First observe after reset is a baseline again, so no 250-completes-550 edge.
    expect(d.observe(1550, 400)).toBeNull();
    expect(d.observe(2050, 600)).toEqual({ amount: 500, windowSum: 500, ticks: 1 });
  });

  it('honours a custom window config', () => {
    const d = new GoldIncomeDetector({ r1: [500, 500], payout: [2500, 2500], maxSpanMs: 0 });
    expect(d.observe(0, 0)).toBeNull();
    expect(d.observe(450, 100)).toBeNull();
    const strict = new GoldIncomeDetector({ r1: [500, 500], payout: [2500, 2500], maxSpanMs: 0 });
    expect(strict.observe(0, 0)).toBeNull();
    expect(strict.observe(500, 100)).toEqual({ amount: 500, windowSum: 500, ticks: 1 });
  });

  it('a three-tick trickle is never stitched (one-slot buffer only)', () => {
    const d = new GoldIncomeDetector();
    expect(d.observe(0, 0)).toBeNull();
    expect(d.observe(200, 200)).toBeNull();
    expect(d.observe(400, 400)).toBeNull();
    // 200+200 = 400 (below r1), so the third 200 only pairs with the second.
    expect(d.observe(600, 600)).toBeNull();
  });
});
