import { describe, expect, it } from 'vitest';
import { PhaseStateMachine } from '../../src/state/phaseStateMachine.js';
import type { PhaseChange } from '../../src/state/phaseStateMachine.js';
import type { IncomeEdge } from '../../src/state/incomeDetector.js';
import { mkClock, mkPlayer, mkState, withGold } from './helpers.js';
import type { FakeClock } from './helpers.js';

function alive(gold: number): ReturnType<typeof mkState> {
  return withGold(mkState({ players: [mkPlayer({ isSelf: true, isDead: false })] }), gold);
}

function dead(gold: number): ReturnType<typeof mkState> {
  return withGold(mkState({ players: [mkPlayer({ isSelf: true, isDead: true })] }), gold);
}

interface Harness {
  clock: FakeClock;
  psm: PhaseStateMachine;
  phases: PhaseChange[];
  incomes: IncomeEdge[];
}

function mk(): Harness {
  const clock = mkClock(0);
  const psm = new PhaseStateMachine(clock);
  const phases: PhaseChange[] = [];
  const incomes: IncomeEdge[] = [];
  psm.on('phaseChange', (c: PhaseChange) => phases.push(c));
  psm.on('income', (e: IncomeEdge) => incomes.push(e));
  return { clock, psm, phases, incomes };
}

describe('PhaseStateMachine', () => {
  it('FIELD REGRESSION: death no longer latches — respawn releases it and the next income edge opens SHOP', () => {
    const h = mk();
    expect(h.psm.phase).toBe('UNKNOWN');

    const s0 = alive(1000);
    h.psm.observe(s0, null);
    expect(h.psm.phase).toBe('UNKNOWN');

    // Death biases UNKNOWN -> COMBAT.
    h.clock.advance(1000);
    const s1 = dead(1000);
    h.psm.observe(s1, s0);
    expect(h.psm.phase).toBe('COMBAT');

    // Still dead: no repeat transition.
    h.clock.advance(1000);
    const s2 = dead(1000);
    h.psm.observe(s2, s1);
    expect(h.psm.phase).toBe('COMBAT');

    // Respawn releases the bias. In v0.1 the machine stayed COMBAT for the rest of
    // the game, which is what pinned the overlay at .phase-combat{opacity:.15}.
    h.clock.advance(1000);
    const s3 = alive(1000);
    h.psm.observe(s3, s2);
    expect(h.psm.phase).toBe('UNKNOWN');

    // Next round's income now opens the shop instead of being ignored.
    h.clock.advance(3000);
    const s4 = alive(1600);
    h.psm.observe(s4, s3);
    expect(h.psm.phase).toBe('SHOP');

    expect(h.phases).toEqual([
      { phase: 'COMBAT', cause: 'death' },
      { phase: 'UNKNOWN', cause: 'respawn' },
      { phase: 'SHOP', cause: 'income-edge' },
    ]);
    expect(h.incomes).toEqual([{ amount: 500, windowSum: 600, ticks: 1 }]);
  });

  it('runs the scripted phase sequence exactly', () => {
    const h = mk();

    const s1 = alive(0);
    h.psm.observe(s1, null);
    expect(h.psm.phase).toBe('UNKNOWN');

    // ~500 income edge => SHOP
    const s2 = alive(520);
    h.psm.observe(s2, s1);
    expect(h.psm.phase).toBe('SHOP');

    // 46s later => timer expiry => COMBAT
    h.clock.advance(46_000);
    h.psm.tick();
    expect(h.psm.phase).toBe('COMBAT');

    // ~2500 income edge => SHOP
    const s3 = alive(3020);
    h.psm.observe(s3, s2);
    expect(h.psm.phase).toBe('SHOP');

    // forceShop 10s in refreshes the timer without a transition
    h.clock.advance(10_000);
    h.psm.forceShop();
    expect(h.psm.phase).toBe('SHOP');

    // 40s after the refresh (50s after entering) still SHOP — proof the refresh took
    h.clock.advance(40_000);
    h.psm.tick();
    expect(h.psm.phase).toBe('SHOP');

    // 46s after the refresh => COMBAT
    h.clock.advance(6_000);
    h.psm.tick();
    expect(h.psm.phase).toBe('COMBAT');

    // OCR shop evidence while in COMBAT => SHOP
    h.psm.ocrShopEvidence();
    expect(h.psm.phase).toBe('SHOP');

    expect(h.phases).toEqual([
      { phase: 'SHOP', cause: 'income-edge' },
      { phase: 'COMBAT', cause: 'timeout' },
      { phase: 'SHOP', cause: 'income-edge' },
      { phase: 'COMBAT', cause: 'timeout' },
      { phase: 'SHOP', cause: 'ocr' },
    ]);
    expect(h.incomes).toEqual([
      { amount: 500, windowSum: 520, ticks: 1 },
      { amount: 2500, windowSum: 2500, ticks: 1 },
    ]);
  });

  it('enters SHOP from a split income grant spread over two polls', () => {
    const h = mk();
    const s0 = alive(100);
    h.psm.observe(s0, null);
    h.clock.advance(500);
    const s1 = alive(400);
    h.psm.observe(s1, s0);
    expect(h.psm.phase).toBe('UNKNOWN');
    h.clock.advance(700);
    const s2 = alive(650);
    h.psm.observe(s2, s1);
    expect(h.psm.phase).toBe('SHOP');
    expect(h.incomes).toEqual([{ amount: 500, windowSum: 550, ticks: 2 }]);
    expect(h.phases).toEqual([{ phase: 'SHOP', cause: 'income-edge' }]);
  });

  it('does not treat combat gold or purchases as shop entry', () => {
    const h = mk();
    const s0 = alive(1000);
    h.psm.observe(s0, null);
    h.clock.advance(500);
    const s1 = alive(1200); // +200 combat gold
    h.psm.observe(s1, s0);
    h.clock.advance(500);
    const s2 = alive(350); // big purchase
    h.psm.observe(s2, s1);
    h.clock.advance(500);
    const s3 = alive(1350); // +1000, between the windows
    h.psm.observe(s3, s2);
    h.clock.advance(500);
    const s4 = alive(4850); // +3500, above the payout window
    h.psm.observe(s4, s3);
    expect(h.psm.phase).toBe('UNKNOWN');
    expect(h.phases).toEqual([]);
    expect(h.incomes).toEqual([]);
  });

  it('death never interrupts SHOP', () => {
    const h = mk();
    h.psm.forceShop();
    expect(h.psm.phase).toBe('SHOP');

    const d1 = dead(1000);
    h.clock.advance(1000);
    h.psm.observe(d1, null);
    expect(h.psm.phase).toBe('SHOP');

    // Respawning inside SHOP must not knock it back to UNKNOWN either.
    h.clock.advance(1000);
    h.psm.observe(alive(1000), d1);
    expect(h.psm.phase).toBe('SHOP');

    expect(h.phases).toEqual([{ phase: 'SHOP', cause: 'hotkey' }]);
  });

  it('respawn only fires from COMBAT, and only once', () => {
    const h = mk();
    const d1 = dead(1000);
    h.psm.observe(d1, null);
    expect(h.psm.phase).toBe('COMBAT');
    const a1 = alive(1000);
    h.psm.observe(a1, d1);
    expect(h.psm.phase).toBe('UNKNOWN');
    // Still alive on the next tick: no second respawn transition, but the death
    // bias is free to re-arm if the player dies again.
    const a2 = alive(1000);
    h.psm.observe(a2, a1);
    expect(h.psm.phase).toBe('UNKNOWN');
    const d2 = dead(1000);
    h.psm.observe(d2, a2);
    expect(h.psm.phase).toBe('COMBAT');
    expect(h.phases).toEqual([
      { phase: 'COMBAT', cause: 'death' },
      { phase: 'UNKNOWN', cause: 'respawn' },
      { phase: 'COMBAT', cause: 'death' },
    ]);
  });

  it('respawn does not fire out of a timed-out COMBAT with no prior death', () => {
    const h = mk();
    h.psm.forceShop();
    h.clock.advance(46_000);
    h.psm.tick();
    expect(h.psm.phase).toBe('COMBAT');
    h.psm.observe(alive(1000), alive(1000));
    expect(h.psm.phase).toBe('COMBAT');
  });

  it('SHOP times out to COMBAT at 46s via tick()', () => {
    const h = mk();
    h.psm.forceShop();
    h.clock.advance(45_000);
    h.psm.tick();
    expect(h.psm.phase).toBe('SHOP');
    h.clock.advance(1_000);
    h.psm.tick();
    expect(h.psm.phase).toBe('COMBAT');
    expect(h.phases).toEqual([
      { phase: 'SHOP', cause: 'hotkey' },
      { phase: 'COMBAT', cause: 'timeout' },
    ]);
  });

  it('ocrShopEvidence from COMBAT enters SHOP', () => {
    const h = mk();
    h.psm.forceShop();
    h.clock.advance(46_000);
    h.psm.tick();
    expect(h.psm.phase).toBe('COMBAT');
    h.psm.ocrShopEvidence();
    expect(h.psm.phase).toBe('SHOP');
    expect(h.phases.at(-1)).toEqual({ phase: 'SHOP', cause: 'ocr' });
  });

  it('ocrShopEvidence refreshes the timer when already in SHOP', () => {
    const h = mk();
    h.psm.forceShop();
    h.clock.advance(30_000);
    h.psm.ocrShopEvidence();
    h.clock.advance(30_000);
    h.psm.tick();
    expect(h.psm.phase).toBe('SHOP');
    h.clock.advance(16_000);
    h.psm.tick();
    expect(h.psm.phase).toBe('COMBAT');
    expect(h.phases).toEqual([
      { phase: 'SHOP', cause: 'hotkey' },
      { phase: 'COMBAT', cause: 'timeout' },
    ]);
  });

  it('emits income while already in SHOP without a duplicate phaseChange', () => {
    const h = mk();
    const s0 = alive(0);
    h.psm.observe(s0, null);
    h.psm.forceShop();
    h.clock.advance(1000);
    const s1 = alive(2600);
    h.psm.observe(s1, s0);
    expect(h.psm.phase).toBe('SHOP');
    expect(h.incomes).toEqual([{ amount: 2500, windowSum: 2600, ticks: 1 }]);
    expect(h.phases).toEqual([{ phase: 'SHOP', cause: 'hotkey' }]);
  });

  it('accepts a custom income window config', () => {
    const clock = mkClock(0);
    const psm = new PhaseStateMachine(clock, { r1: [500, 500], payout: [2500, 2500], maxSpanMs: 0 });
    const s0 = alive(0);
    psm.observe(s0, null);
    clock.advance(500);
    const s1 = alive(600);
    psm.observe(s1, s0);
    expect(psm.phase).toBe('UNKNOWN');
    clock.advance(500);
    const s2 = alive(1100);
    psm.observe(s2, s1);
    expect(psm.phase).toBe('SHOP');
  });

  it('tolerates snapshots without an activePlayer', () => {
    const h = mk();
    const noActive = { ...alive(1000), activePlayer: undefined };
    h.psm.observe(noActive, null);
    expect(h.psm.phase).toBe('UNKNOWN');
    expect(h.incomes).toEqual([]);
  });
});
