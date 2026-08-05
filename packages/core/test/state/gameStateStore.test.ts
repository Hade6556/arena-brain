import { describe, expect, it } from 'vitest';
import { GameStateStore, meaningfulDiff } from '../../src/state/gameStateStore.js';
import type { GameStateChange } from '../../src/state/gameStateStore.js';
import { mkPlayer, mkState, withGold } from './helpers.js';

describe('meaningfulDiff', () => {
  it('is true when prev is null', () => {
    expect(meaningfulDiff(null, mkState())).toBe(true);
  });

  it('is false for identical snapshots', () => {
    expect(meaningfulDiff(mkState(), mkState())).toBe(false);
  });

  it('is false for a pure gameTime advance', () => {
    expect(meaningfulDiff(mkState({ gameTime: 10 }), mkState({ gameTime: 11, receivedAt: 1000 }))).toBe(false);
  });

  it('is true when activePlayer gold changed', () => {
    expect(meaningfulDiff(withGold(mkState(), 1000), withGold(mkState(), 1500))).toBe(true);
  });

  it('is true when an item is added', () => {
    const cur = mkState({
      players: [mkPlayer({ items: [{ itemId: 3031, slot: 0, count: 1, price: 2500 }] })],
    });
    expect(meaningfulDiff(mkState({ players: [mkPlayer()] }), cur)).toBe(true);
  });

  it('is true for an equal-length in-place item swap (anvil pick, no gold move)', () => {
    const prev = mkState({
      players: [mkPlayer({ items: [{ itemId: 3031, slot: 0, count: 1, price: 0 }] })],
    });
    const cur = mkState({
      players: [mkPlayer({ items: [{ itemId: 6672, slot: 0, count: 1, price: 0 }] })],
    });
    expect(meaningfulDiff(prev, cur)).toBe(true);
  });

  it('is true when a player level changed', () => {
    expect(
      meaningfulDiff(
        mkState({ players: [mkPlayer({ level: 3 })] }),
        mkState({ players: [mkPlayer({ level: 4 })] }),
      ),
    ).toBe(true);
  });

  it('is true when a player died', () => {
    expect(
      meaningfulDiff(
        mkState({ players: [mkPlayer({ isDead: false })] }),
        mkState({ players: [mkPlayer({ isDead: true })] }),
      ),
    ).toBe(true);
  });

  it('is true when kills or deaths changed', () => {
    const scores = { kills: 0, deaths: 0, assists: 0, creepScore: 0, wardScore: 0 };
    expect(
      meaningfulDiff(
        mkState({ players: [mkPlayer({ scores })] }),
        mkState({ players: [mkPlayer({ scores: { ...scores, kills: 1 } })] }),
      ),
    ).toBe(true);
    expect(
      meaningfulDiff(
        mkState({ players: [mkPlayer({ scores })] }),
        mkState({ players: [mkPlayer({ scores: { ...scores, deaths: 1 } })] }),
      ),
    ).toBe(true);
    expect(
      meaningfulDiff(
        mkState({ players: [mkPlayer({ scores })] }),
        mkState({ players: [mkPlayer({ scores: { ...scores, assists: 1 } })] }),
      ),
    ).toBe(false);
  });

  it('is true when player count changed', () => {
    expect(
      meaningfulDiff(mkState({ players: [mkPlayer()] }), mkState({ players: [mkPlayer(), mkPlayer()] })),
    ).toBe(true);
  });

  it('is true when gameMode changed', () => {
    expect(meaningfulDiff(mkState({ gameMode: 'CHERRY' }), mkState({ gameMode: 'CLASSIC' }))).toBe(true);
  });
});

describe('GameStateStore', () => {
  it('always stores but emits change only on meaningful diffs', () => {
    const store = new GameStateStore();
    const changes: GameStateChange[] = [];
    store.on('change', (c: GameStateChange) => changes.push(c));

    expect(store.current).toBeNull();
    expect(store.previous).toBeNull();

    const s1 = mkState();
    store.update(s1);
    expect(store.current).toBe(s1);
    expect(store.previous).toBeNull();
    expect(changes).toHaveLength(1);
    expect(changes[0]).toEqual({ current: s1, previous: null });

    const s2 = mkState({ gameTime: 20 });
    store.update(s2);
    expect(store.current).toBe(s2);
    expect(store.previous).toBe(s1);
    expect(changes).toHaveLength(1);

    const s3 = withGold(mkState({ gameTime: 21 }), 1500);
    store.update(s3);
    expect(store.current).toBe(s3);
    expect(store.previous).toBe(s2);
    expect(changes).toHaveLength(2);
    expect(changes[1]).toEqual({ current: s3, previous: s2 });
  });
});
