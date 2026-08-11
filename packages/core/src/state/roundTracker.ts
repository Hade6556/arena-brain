import { isAugmentRound } from '@arena-brain/shared';
import type { Clock, RoundConfidence, RoundEstimate } from '@arena-brain/shared';

const INCOME_2500_ROUNDS = [4, 6, 9, 11, 13, 15];
/** Shop-entered signals arriving this close to a gold-income signal belong to the same transition. */
const SAME_TICK_WINDOW_MS = 1500;
/**
 * Signals arriving this close to a banner anchor describe the SAME round
 * transition the banner already told us about. Matches the banner scan
 * cadence (8s) plus slack for split income classification.
 */
const BANNER_ABSORB_MS = 12_000;

export class RoundTracker {
  readonly #clock: Clock;
  #round: number | null = null;
  #confidence: RoundConfidence = 'low';
  #lastSnapRound: number | null = null;
  /** Unsnapped shop-entered increments since the estimate was last anchored. */
  #drift = 0;
  #lastIncomeAt = Number.NEGATIVE_INFINITY;
  #lastPayoutAt = Number.NEGATIVE_INFINITY;
  #lastBannerAt = Number.NEGATIVE_INFINITY;
  /** A backwards banner value awaiting a confirming second read. */
  #pendingBannerRound: number | null = null;

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  get estimate(): RoundEstimate {
    return { round: this.#round, confidence: this.#confidence };
  }

  /**
   * New game: drop everything. Without this, game 2 in one app session starts
   * at game 1's final round and every inferred signal only ratchets it UP —
   * the pre-banner code accidentally self-healed via the unconditional
   * round-1 snap this class deliberately no longer performs.
   */
  reset(): void {
    this.#round = null;
    this.#confidence = 'low';
    this.#lastSnapRound = null;
    this.#drift = 0;
    this.#lastIncomeAt = Number.NEGATIVE_INFINITY;
    this.#lastPayoutAt = Number.NEGATIVE_INFINITY;
    this.#lastBannerAt = Number.NEGATIVE_INFINITY;
    this.#pendingBannerRound = null;
  }

  observeGoldIncome(amount: 500 | 2500): void {
    const now = this.#clock.now();
    this.#lastIncomeAt = now;
    if (amount === 500) {
      // 500-sized grants recur ALL GAME (kill-gold echoes, round stipends), so
      // they may only ever establish round 1 — never reset an existing
      // estimate. The unconditional `#round = 1` here is what froze the round
      // at 1 for entire real games (v0.2.1 field data).
      if (this.#round === null) {
        this.#round = 1;
        this.#drift = 0;
        this.#lastSnapRound = this.#round;
        this.#confidence = 'high';
      }
      return;
    }
    // Real payout grants can arrive as several classified bursts inside one
    // shop phase (observed: +780/+1040 then a +2000 seventeen seconds later).
    // Payout rounds are >=90s apart, so a repeat classification within 30s is
    // the SAME grant echoing — advancing again would skip a round.
    if (now - this.#lastPayoutAt < 30_000) return;
    this.#lastPayoutAt = now;
    // A recent banner anchor already NAMES this round; the payout edge merely
    // confirms it. Advancing past a banner-anchored round double-counts the
    // same transition (banner "ROUND 6" + its own payout edge -> 9).
    if (now - this.#lastBannerAt <= 30_000) {
      this.#confidence = 'high';
      return;
    }
    const base = this.#round;
    this.#round = base === null ? 4 : (INCOME_2500_ROUNDS.find((r) => r > base) ?? base);
    // A 2500 edge anchors relative to the running estimate, so it repays one
    // unit of drift instead of fully resetting it (unlike the R1/augment snaps).
    this.#drift = Math.max(0, this.#drift - 1);
    this.#lastSnapRound = this.#round;
    // Cold start (app launched mid-game): a 2500 payout with no prior estimate
    // only proves "some payout round" — round 9+ produces the same edge. Stamp
    // it LOW so downstream consumers (gold plan, augment-schedule snapping)
    // don't trust the guess until a banner read confirms it.
    this.#confidence = base === null ? 'low' : 'high';
  }

  /**
   * Authoritative round from OCR of the HUD's "ROUND N" banner. Beats every
   * inferred signal — but a BACKWARDS value needs a confirming second read:
   * OCR can truncate "ROUND 11" into "ROUND 1", and one glitched frame must
   * never reset the round. Forward/equal values commit immediately.
   */
  observeBanner(round: number): void {
    if (!Number.isInteger(round) || round < 1 || round > 40) return;
    const now = this.#clock.now();
    if (this.#round !== null && round < this.#round) {
      if (this.#pendingBannerRound === round) {
        this.#pendingBannerRound = null; // confirmed by a second identical read
      } else {
        this.#pendingBannerRound = round;
        return;
      }
    } else {
      this.#pendingBannerRound = null;
    }
    this.#round = round;
    this.#lastSnapRound = round;
    this.#drift = 0;
    this.#confidence = 'high';
    this.#lastBannerAt = now;
  }

  observeShopEntered(): void {
    const now = this.#clock.now();
    if (now - this.#lastIncomeAt <= SAME_TICK_WINDOW_MS) return;
    // The banner just told us which round this shop belongs to — incrementing
    // on top of it counts the same transition twice.
    if (now - this.#lastBannerAt <= BANNER_ABSORB_MS) return;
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
