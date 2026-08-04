/**
 * Arena hands out fixed gold income at the start of each round (500 on R1, 2500 on
 * payout rounds). v0.1 compared consecutive polls for an EXACT delta of 500/2500,
 * which the field test proved far too fragile: the Live Client API can split one
 * income grant across two polls, and passive/combat gold lands in the same tick.
 *
 * This detector matches income against tolerance WINDOWS instead, and can stitch two
 * consecutive positive deltas together when they arrive close in time.
 */

export interface IncomeEdge {
  /** The canonical income grant this edge represents. */
  amount: 500 | 2500;
  /** Actual observed gold gained across the matched window. */
  windowSum: number;
  /** How many polls the window spanned. */
  ticks: 1 | 2;
}

export interface IncomeWindowConfig {
  /** Inclusive [lo, hi] delta range that counts as the 500 round-1 grant. */
  r1: readonly [number, number];
  /** Inclusive [lo, hi] delta range that counts as a 2500 payout grant. */
  payout: readonly [number, number];
  /** Max wall-clock span between two deltas that may be summed into one edge. */
  maxSpanMs: number;
}

export const DEFAULT_INCOME_WINDOWS: IncomeWindowConfig = {
  r1: [450, 700],
  payout: [2400, 3000],
  maxSpanMs: 2500,
};

export class GoldIncomeDetector {
  readonly #cfg: IncomeWindowConfig;
  #lastGold: number | null = null;
  /** One-slot buffer holding the previous unmatched positive delta. */
  #pendingDelta: number | null = null;
  #pendingAt = 0;

  constructor(cfg: IncomeWindowConfig = DEFAULT_INCOME_WINDOWS) {
    this.#cfg = cfg;
  }

  /**
   * Feed one gold reading. Returns an edge on the tick the income is recognized,
   * otherwise null. The very first call only establishes a baseline.
   */
  observe(gold: number, atMs: number): IncomeEdge | null {
    const last = this.#lastGold;
    this.#lastGold = gold;
    if (last === null) return null;

    const delta = gold - last;
    // A purchase (or no movement) means whatever was buffered was not income.
    if (delta <= 0) {
      this.#pendingDelta = null;
      return null;
    }

    const single = this.#classify(delta);
    if (single !== null) {
      this.#pendingDelta = null;
      return { amount: single, windowSum: delta, ticks: 1 };
    }

    const pending = this.#pendingDelta;
    if (pending !== null && atMs - this.#pendingAt <= this.#cfg.maxSpanMs) {
      const windowSum = pending + delta;
      const split = this.#classify(windowSum);
      if (split !== null) {
        // Clearing the buffer is what stops the next tick from re-firing the
        // same grant by summing against a delta already accounted for.
        this.#pendingDelta = null;
        return { amount: split, windowSum, ticks: 2 };
      }
    }

    this.#pendingDelta = delta;
    this.#pendingAt = atMs;
    return null;
  }

  /** Drop the baseline and the pending window (new game / poller restart). */
  reset(): void {
    this.#lastGold = null;
    this.#pendingDelta = null;
    this.#pendingAt = 0;
  }

  #classify(delta: number): 500 | 2500 | null {
    const [r1Lo, r1Hi] = this.#cfg.r1;
    if (delta >= r1Lo && delta <= r1Hi) return 500;
    const [payLo, payHi] = this.#cfg.payout;
    if (delta >= payLo && delta <= payHi) return 2500;
    return null;
  }
}
