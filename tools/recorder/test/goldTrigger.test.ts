import { describe, expect, it } from 'vitest';

import { extractGold, shouldShoot } from '../src/goldTrigger.js';
import type { ShotsMode } from '../src/goldTrigger.js';

describe('shouldShoot', () => {
  const cases: Array<[number | undefined, number | undefined, ShotsMode, boolean]> = [
    // off: never
    [undefined, undefined, 'off', false],
    [100, 200, 'off', false],
    [100, 100, 'off', false],
    // always: every tick
    [undefined, undefined, 'always', true],
    [100, 100, 'always', true],
    [100, 200, 'always', true],
    // auto: only when the last two gold values differ
    [undefined, undefined, 'auto', false],
    [undefined, 100, 'auto', false],
    [100, undefined, 'auto', false],
    [100, 100, 'auto', false],
    [100, 200, 'auto', true],
    [200, 100, 'auto', true],
    [0, 0, 'auto', false],
    [0, 500, 'auto', true],
  ];

  it.each(cases)('shouldShoot(%s, %s, %s) -> %s', (prev, cur, mode, expected) => {
    expect(shouldShoot(prev, cur, mode)).toBe(expected);
  });
});

describe('extractGold', () => {
  it('reads activePlayer.currentGold from an allgamedata body', () => {
    expect(extractGold({ activePlayer: { currentGold: 1234.5 } })).toBe(1234.5);
    expect(extractGold({ activePlayer: { currentGold: 0 } })).toBe(0);
  });

  it('returns undefined for missing or malformed shapes', () => {
    expect(extractGold(undefined)).toBeUndefined();
    expect(extractGold(null)).toBeUndefined();
    expect(extractGold('gold')).toBeUndefined();
    expect(extractGold({})).toBeUndefined();
    expect(extractGold({ activePlayer: null })).toBeUndefined();
    expect(extractGold({ activePlayer: { currentGold: 'lots' } })).toBeUndefined();
    expect(extractGold({ activePlayer: { currentGold: Number.NaN } })).toBeUndefined();
  });
});
