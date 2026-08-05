import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';

import type { RegionPreset } from '@arena-brain/shared';

const FIXTURE = fileURLToPath(new URL('../../../data/regions/16x9.json', import.meta.url));

let preset: RegionPreset;

beforeAll(async () => {
  preset = JSON.parse(await readFile(FIXTURE, 'utf8')) as RegionPreset;
});

describe('data/regions/16x9.json', () => {
  it('matches the RegionPreset shape', () => {
    expect(preset.name).toBe('16x9');
    expect(preset.aspect).toBe('16:9');
    expect(preset.regions.augmentName).toHaveLength(3);
    expect(preset.regions.anvilName).toHaveLength(3);
    expect(preset.regions.cardFrame).toHaveLength(3);
    expect(preset.regions.cardInterior).toHaveLength(3);
    expect(preset.regions.roundBanner).toHaveLength(1);
    expect(preset.regions.augmentTray).toHaveLength(6);
  });

  it('all fractions are within 0..1 and rects stay on screen', () => {
    for (const [key, rects] of Object.entries(preset.regions)) {
      for (const r of rects) {
        for (const value of [r.x, r.y, r.w, r.h]) {
          expect(value, `${key}: fraction out of range`).toBeGreaterThanOrEqual(0);
          expect(value, `${key}: fraction out of range`).toBeLessThanOrEqual(1);
        }
        expect(r.x + r.w, `${key}: overflows right edge`).toBeLessThanOrEqual(1);
        expect(r.y + r.h, `${key}: overflows bottom edge`).toBeLessThanOrEqual(1);
      }
    }
  });
});
