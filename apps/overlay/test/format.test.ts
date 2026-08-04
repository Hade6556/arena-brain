import { describe, expect, it } from 'vitest';
import {
  clamp01,
  clampScore,
  formatAvgPlacement,
  formatGold,
  formatOfferKind,
  formatPickRate,
  formatRoundChip,
  pipCount,
} from '../src/renderer/lib/format.js';

describe('formatRoundChip', () => {
  it('renders plain round on high confidence', () => {
    expect(formatRoundChip({ estimate: 7, confidence: 'high' })).toBe('R7');
  });

  it('appends ? on medium confidence', () => {
    expect(formatRoundChip({ estimate: 7, confidence: 'medium' })).toBe('R7?');
  });

  it('appends ~ on low confidence', () => {
    expect(formatRoundChip({ estimate: 7, confidence: 'low' })).toBe('R7~');
  });

  it('renders R? when the estimate is null', () => {
    expect(formatRoundChip({ estimate: null, confidence: 'low' })).toBe('R?');
    expect(formatRoundChip({ estimate: null, confidence: 'high' })).toBe('R?');
  });
});

describe('stat formatters', () => {
  it('formats average placement to one decimal', () => {
    expect(formatAvgPlacement(2.34)).toBe('Avg #2.3');
    expect(formatAvgPlacement(4)).toBe('Avg #4.0');
  });

  it('formats pick rate percentage', () => {
    expect(formatPickRate(18.44)).toBe('18.4%');
    expect(formatPickRate(6)).toBe('6.0%');
  });

  it('formats gold with thousands separator and suffix', () => {
    expect(formatGold(3200)).toBe('3,200g');
    expect(formatGold(950.4)).toBe('950g');
  });
});

describe('clamps and pips', () => {
  it('clamps 0..1', () => {
    expect(clamp01(-0.5)).toBe(0);
    expect(clamp01(0.4)).toBe(0.4);
    expect(clamp01(1.7)).toBe(1);
  });

  it('clamps scores to 0..100', () => {
    expect(clampScore(-3)).toBe(0);
    expect(clampScore(55)).toBe(55);
    expect(clampScore(140)).toBe(100);
  });

  it('maps 0..1 to filled pip counts', () => {
    expect(pipCount(0)).toBe(0);
    expect(pipCount(0.5)).toBe(3);
    expect(pipCount(1)).toBe(5);
    expect(pipCount(2)).toBe(5);
  });
});

describe('formatOfferKind', () => {
  it('labels each offer kind', () => {
    expect(formatOfferKind('augment')).toBe('Augment Offer');
    expect(formatOfferKind('legendary-anvil')).toBe('Legendary Anvil');
    expect(formatOfferKind('prismatic-anvil')).toBe('Prismatic Anvil');
    expect(formatOfferKind('stat-anvil')).toBe('Stat Anvil');
    expect(formatOfferKind('crafting')).toBe('Crafting Round');
    expect(formatOfferKind('unknown')).toBe('Offer');
  });
});
