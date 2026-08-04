import { isAugmentRound } from '@arena-brain/shared';
import type { Clock, RoundConfidence, RoundEstimate } from '@arena-brain/shared';

const INCOME_2500_ROUNDS = [4, 6, 9, 11, 13, 15];
/** Shop-entered signals arriving this close to a gold-income signal belong to the same transition. */
const SAME_TICK_WINDOW_MS = 1500;

export class RoundTracker {
  readonly #clock: Clock;
  #round: number | null = null;
  #confidence: RoundConfidence = 'low';
  #lastSnapRound: number | null = null;
  /** Unsnapped shop-entered increments since the estimate was last anchored. */
  #drift = 0;
  #lastIncomeAt = Number.NEGATIVE_INFINITY;

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  get estimate(): RoundEstimate {
    return { round: this.#round, confidence: this.#confidence };
  }

  observeGoldIncome(amount: 500 | 2500): void {
    this.#lastIncomeAt = this.#clock.now();
    if (amount === 500) {
      this.#round = 1;
      this.#drift = 0;
    } else {
      const base = this.#round;
      this.#round = base === null ? 4 : (INCOME_2500_ROUNDS.find((r) => r > base) ?? base);
      // A 2500 edge anchors relative to the running estimate, so it repays one
      // unit of drift instead of fully resetting it (unlike the R1/augment snaps).
      this.#drift = Math.max(0, this.#drift - 1);
    }
    this.#lastSnapRound = this.#round;
    this.#confidence = 'high';
  }

  observeShopEntered(): void {
    if (this.#clock.now() - this.#lastIncomeAt <= SAME_TICK_WINDOW_MS) return;
    if (this.#round === null) {
      this.#confidence = 'low';
      return;
    }
    this.#round += 1;
    this.#drift += 1;
    this.#confidence = this.#drift <= 2 ? 'medium' : 'low';
  }

  observeAugmentOffer(): void {
    let round = this.#round ?? 1;
    while (!isAugmentRound(round)) round += 1;
    this.#round = round;
    this.#lastSnapRound = round;
    this.#drift = 0;
    this.#confidence = 'high';
  }
}
