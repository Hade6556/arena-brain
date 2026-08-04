import { EventEmitter } from 'node:events';
import { SHOP_PHASE_SECONDS } from '@arena-brain/shared';
import type { Clock, GameState, Phase } from '@arena-brain/shared';
import { GoldIncomeDetector } from './incomeDetector.js';
import type { IncomeEdge, IncomeWindowConfig } from './incomeDetector.js';

export type PhaseChangeCause = 'income-edge' | 'timeout' | 'hotkey' | 'ocr' | 'death' | 'respawn';

export interface PhaseChange {
  phase: Phase;
  cause: PhaseChangeCause;
}

/**
 * Phase inference for Arena. Two field-test regressions shaped this:
 *
 *  - Death used to LATCH: the first death moved UNKNOWN -> COMBAT and nothing ever
 *    moved it back, so the overlay spent the whole game in its combat styling.
 *    Death is now a *hint* that is undone on respawn.
 *  - Shop entry used to require an EXACT gold delta of 500/2500 between consecutive
 *    polls. It now goes through GoldIncomeDetector (tolerance windows + 2-tick
 *    stitching) and the recognized edge is re-emitted as 'income' so the round
 *    tracker can consume the same signal instead of re-deriving it.
 *
 * Events: 'phaseChange' (PhaseChange), 'income' (IncomeEdge).
 */
export class PhaseStateMachine extends EventEmitter {
  readonly #clock: Clock;
  readonly #income: GoldIncomeDetector;
  #phase: Phase = 'UNKNOWN';
  #shopEnteredAt = 0;

  constructor(clock: Clock, incomeCfg?: IncomeWindowConfig) {
    super();
    this.#clock = clock;
    this.#income = new GoldIncomeDetector(incomeCfg);
  }

  get phase(): Phase {
    return this.#phase;
  }

  /**
   * New game: back to UNKNOWN and drop the income detector's gold baseline —
   * it otherwise carries game 1's final gold into game 2 and misreads the
   * first delta.
   */
  reset(): void {
    this.#phase = 'UNKNOWN';
    this.#shopEnteredAt = 0;
    this.#income.reset();
  }

  observe(cur: GameState, prev: GameState | null): void {
    const gold = cur.activePlayer?.currentGold;
    if (gold !== undefined) {
      const edge = this.#income.observe(gold, this.#clock.now());
      if (edge !== null) {
        this.#emitIncome(edge);
        this.#enterShop('income-edge');
      }
    }

    this.#evaluateShopTimer();

    // Death only biases UNKNOWN -> COMBAT; it never interrupts SHOP, and respawn
    // releases the bias so the next income edge is free to open the shop again.
    if (cur.me?.isDead === true) {
      if (this.#phase === 'UNKNOWN') this.#transition('COMBAT', 'death');
    } else if (prev?.me?.isDead === true && this.#phase === 'COMBAT') {
      this.#transition('UNKNOWN', 'respawn');
    }
  }

  forceShop(): void {
    this.#enterShop('hotkey');
  }

  ocrShopEvidence(): void {
    this.#enterShop('ocr');
  }

  tick(): void {
    this.#evaluateShopTimer();
  }

  #enterShop(cause: PhaseChangeCause): void {
    this.#shopEnteredAt = this.#clock.now();
    if (this.#phase !== 'SHOP') this.#transition('SHOP', cause);
  }

  #evaluateShopTimer(): void {
    if (this.#phase !== 'SHOP') return;
    if (this.#clock.now() - this.#shopEnteredAt > SHOP_PHASE_SECONDS * 1000) {
      this.#transition('COMBAT', 'timeout');
    }
  }

  #transition(phase: Phase, cause: PhaseChangeCause): void {
    this.#phase = phase;
    const change: PhaseChange = { phase, cause };
    this.emit('phaseChange', change);
  }

  #emitIncome(edge: IncomeEdge): void {
    this.emit('income', edge);
  }
}
