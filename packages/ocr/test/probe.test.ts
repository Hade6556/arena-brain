import { describe, expect, it } from 'vitest';
import type { RawFrame, RegionFrac } from '@arena-brain/shared';
import { probeOffer } from '../src/probe.js';
import { cropRaw, grayStats } from '../src/rawImage.js';
import { DEFAULT_16X9_PRESET } from '../src/regions.js';

const W = 1920;
const H = 1080;

function makeFrame(fill: number): RawFrame {
  return { data: Buffer.alloc(W * H * 4, fill), width: W, height: H, channels: 4 };
}

/**
 * Paint a region with per-pixel gray values using the same rounding as
 * cropRaw, so the probe reads exactly the painted statistics. An alternating
 * two-value fill gives mean (a+b)/2 and sd |a-b|/2 exactly.
 */
function paint(frame: RawFrame, region: RegionFrac, value: (i: number) => number): void {
  const left = Math.round(region.x * frame.width);
  const top = Math.round(region.y * frame.height);
  const w = Math.max(1, Math.round(region.w * frame.width));
  const h = Math.max(1, Math.round(region.h * frame.height));
  let i = 0;
  for (let y = top; y < top + h; y++) {
    for (let x = left; x < left + w; x++) {
      const v = value(i++);
      const o = (y * frame.width + x) * 4;
      frame.data[o] = v;
      frame.data[o + 1] = v;
      frame.data[o + 2] = v;
      frame.data[o + 3] = 255;
    }
  }
}

const flat = (v: number) => () => v;
const noisy = (a: number, b: number) => (i: number) => (i % 2 === 0 ? a : b);

const interiors = DEFAULT_16X9_PRESET.regions.cardInterior ?? [];
const strips = DEFAULT_16X9_PRESET.regions.cardFrame ?? [];

describe('grayStats / cropRaw', () => {
  it('computes exact stats for an alternating fill', () => {
    const frame = makeFrame(0);
    const region = interiors[0]!;
    paint(frame, region, noisy(150, 206));
    const stats = grayStats(cropRaw(frame, region));
    expect(stats.mean).toBeCloseTo(178, 0);
    expect(stats.sd).toBeCloseTo(28, 0);
  });

  it('crops to the rounded region geometry', () => {
    const frame = makeFrame(0);
    const region = strips[1]!;
    const crop = cropRaw(frame, region);
    expect(crop.width).toBe(Math.round(region.w * W));
    expect(crop.height).toBe(Math.round(region.h * H));
    expect(crop.data.length).toBe(crop.width * crop.height * 4);
  });
});

describe('probeOffer', () => {
  it('detects an opaque-card offer (augment variant)', () => {
    // measured: frame strips mean 225-249 sd<=8, interiors mean 15-21 sd<=1.5
    const frame = makeFrame(90);
    for (const r of interiors) paint(frame, r, flat(18));
    for (const r of strips) paint(frame, r, flat(240));
    expect(probeOffer(frame, DEFAULT_16X9_PRESET).visible).toBe(true);
  });

  it('detects a translucent-card offer (stat anvil variant, shot-758117)', () => {
    // measured: frame strips mean ~178 sd ~28, interiors mean 23-29 sd<=5.7
    const frame = makeFrame(90);
    for (const r of interiors) paint(frame, r, noisy(21, 31));
    for (const r of strips) paint(frame, r, noisy(150, 206));
    expect(probeOffer(frame, DEFAULT_16X9_PRESET).visible).toBe(true);
  });

  it('rejects a pure-black loading screen on the frame strips alone', () => {
    // measured shot-1014608: interiors mean 26 sd 0 PASS, strips mean 26 FAIL
    const frame = makeFrame(26);
    const result = probeOffer(frame, DEFAULT_16X9_PRESET);
    expect(result.interiors.every((s) => s.mean < 45 && s.sd < 10)).toBe(true);
    expect(result.visible).toBe(false);
  });

  it('rejects a uniformly bright frame on the interiors alone', () => {
    const frame = makeFrame(200);
    expect(probeOffer(frame, DEFAULT_16X9_PRESET).visible).toBe(false);
  });

  it('survives the advice panel occluding card 3 (2/3 + 1/3 quorum)', () => {
    const frame = makeFrame(90);
    for (const r of interiors.slice(0, 2)) paint(frame, r, flat(18));
    for (const r of strips.slice(0, 2)) paint(frame, r, flat(240));
    // card 3 corrupted by the overlay panel: bright noisy interior, high-sd strip
    paint(frame, interiors[2]!, noisy(60, 200));
    paint(frame, strips[2]!, noisy(40, 220));
    expect(probeOffer(frame, DEFAULT_16X9_PRESET).visible).toBe(true);
  });

  it('rejects when only one interior passes', () => {
    const frame = makeFrame(90);
    paint(frame, interiors[0]!, flat(18));
    for (const r of strips) paint(frame, r, flat(240));
    expect(probeOffer(frame, DEFAULT_16X9_PRESET).visible).toBe(false);
  });

  it('never reports visible for a preset without probe regions', () => {
    const frame = makeFrame(18);
    const preset = { name: 'x', aspect: '16:9', regions: {} };
    expect(probeOffer(frame, preset).visible).toBe(false);
  });
});
