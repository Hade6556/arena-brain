import { describe, expect, it } from 'vitest';
import { OverlayViewModelSchema } from '@arena-brain/shared';
import { SCENARIOS } from '../src/renderer/lib/scenarios.js';
import { EMPTY_VM } from '../src/renderer/lib/store.js';

describe('canned scenario view-models', () => {
  it('covers the four dev scenarios', () => {
    expect(SCENARIOS.map((s) => s.label)).toEqual([
      'Augment offer R5',
      'Shop 3200g',
      'Combat',
      'Waiting for game',
    ]);
  });

  for (const scenario of SCENARIOS) {
    it(`"${scenario.label}" satisfies OverlayViewModelSchema (strict)`, () => {
      const parsed = OverlayViewModelSchema.parse(scenario.vm);
      expect(parsed).toEqual(scenario.vm);
    });
  }

  it('EMPTY_VM satisfies OverlayViewModelSchema (strict)', () => {
    expect(() => OverlayViewModelSchema.parse(EMPTY_VM)).not.toThrow();
  });

  it('never contains a win-rate-shaped field (policy firewall)', () => {
    for (const scenario of SCENARIOS) {
      const json = JSON.stringify(scenario.vm).toLowerCase();
      expect(json).not.toContain('winrate');
      expect(json).not.toContain('win_rate');
      expect(json).not.toContain('wininternal');
    }
  });
});
