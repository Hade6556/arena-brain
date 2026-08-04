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
  /** How many polls the window spanned (payout grants arrive split up to 3 ways). */
  ticks: 1 | 2 | 3;
}

export interface IncomeWindowConfig {
  /** Inclusive [lo, hi] delta range that counts as the 500 round-1 grant. */
  r1: readonly [number, number];
  /** Inclusive [lo, hi] delta range that counts as a 2500 payout grant. */
  payout: readonly [number, number];
  /** Max wall-clock span across the deltas that may be summed into one edge. */
  maxSpanMs: number;
}

/**
 * Windows recalibrated against a REAL recorded game
 * (recordings/20260804-055957/game.jsonl). Observed payout grants arrive split
 * across 1-3 ticks: +1040+1040 (=2080), +780+1040+780 (fires at 1820),
 * +2000 single, +1000+1250 (=2250). The old [2400,3000] two-tick window
 * matched almost none of them, which — combined with the tracker's round-1
 * snap — froze the round estimate at 1 for entire games. The R1 grant was
 * observed as +400, below the old 450 floor.
 */
export const DEFAULT_INCOME_WINDOWS: IncomeWindowConfig = {
  r1: [350, 700],
  payout: [1800, 3400],
  maxSpanMs: 2500,
};

interface PendingDelta {
  delta: number;
  at: number;
}

export class GoldIncomeDetector {
  readonly #cfg: IncomeWindowConfig;
  #lastGold: number | null = null;
  /** Recent unmatched positive deltas, oldest first (bounded to 2 entries). */
  #pending: PendingDelta[] = [];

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
      this.#pending = [];
      return null;
    }

    const single = this.#classify(delta);
    if (single !== null) {
      this.#pending = [];
      return { amount: single, windowSum: delta, ticks: 1 };
    }

    // Try stitching with the buffered deltas: newest-first pairs, then triples.
    this.#pending = this.#pending.filter((p) => atMs - p.at <= this.#cfg.maxSpanMs);
    for (let take = this.#pending.length; take >= 1; take--) {
      const window = this.#pending.slice(-take);
      const windowSum = window.reduce((s, p) => s + p.delta, 0) + delta;
      const split = this.#classify(windowSum);
      if (split !== null) {
        // Clearing the buffer is what stops the next tick from re-firing the
        // same grant by summing against deltas already accounted for.
        this.#pending = [];
        return { amount: split, windowSum, ticks: (take + 1) as 2 | 3 };
      }
    }

    this.#pending.push({ delta, at: atMs });
    if (this.#pending.length > 2) this.#pending.shift();
    return null;
  }

  /** Drop the baseline and the pending window (new game / poller restart). */
  reset(): void {
    this.#lastGold = null;
    this.#pending = [];
  }

  #classify(delta: number): 500 | 2500 | null {
    const [r1Lo, r1Hi] = this.#cfg.r1;
    if (delta >= r1Lo && delta <= r1Hi) return 500;
    const [payLo, payHi] = this.#cfg.payout;
    if (delta >= payLo && delta <= payHi) return 2500;
    return null;
  }
}
