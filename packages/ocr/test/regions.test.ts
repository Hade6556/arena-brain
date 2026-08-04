import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_16X9_PRESET, loadRegionPreset } from '../src/regions.js';

describe('DEFAULT_16X9_PRESET', () => {
  it('has 3 name regions per layout and 3+3 probe rects within [0,1]', () => {
    expect(DEFAULT_16X9_PRESET.name).toBe('16x9');
    expect(DEFAULT_16X9_PRESET.aspect).toBe('16:9');
    expect(DEFAULT_16X9_PRESET.regions.augmentName).toHaveLength(3);
    expect(DEFAULT_16X9_PRESET.regions.anvilName).toHaveLength(3);
    expect(DEFAULT_16X9_PRESET.regions.cardFrame).toHaveLength(3);
    expect(DEFAULT_16X9_PRESET.regions.cardInterior).toHaveLength(3);
    for (const list of Object.values(DEFAULT_16X9_PRESET.regions)) {
      for (const r of list) {
        expect(r.x).toBeGreaterThanOrEqual(0);
        expect(r.y).toBeGreaterThanOrEqual(0);
        expect(r.x + r.w).toBeLessThanOrEqual(1);
        expect(r.y + r.h).toBeLessThanOrEqual(1);
      }
    }
  });
});

describe('loadRegionPreset', () => {
  const dir = mkdtempSync(join(tmpdir(), 'arena-brain-regions-'));

  it('round-trips a valid preset', () => {
    const file = join(dir, 'valid.json');
    writeFileSync(file, JSON.stringify(DEFAULT_16X9_PRESET));
    expect(loadRegionPreset(file)).toEqual(DEFAULT_16X9_PRESET);
  });

  it('returns null for a missing file', () => {
    expect(loadRegionPreset(join(dir, 'nope.json'))).toBeNull();
  });

  it('returns null for malformed JSON', () => {
    const file = join(dir, 'broken.json');
    writeFileSync(file, '{ not json');
    expect(loadRegionPreset(file)).toBeNull();
  });

  it('returns null for wrong shapes', () => {
    const cases: unknown[] = [
      null,
      [],
      { name: '16x9' },
      { name: '16x9', aspect: '16:9', regions: [] },
      { name: '16x9', aspect: '16:9', regions: { a: [{ x: 0, y: 0, w: 'wide', h: 0.1 }] } },
      { name: '16x9', aspect: '16:9', regions: { a: [{ x: 0, y: 0 }] } },
    ];
    cases.forEach((c, i) => {
      const file = join(dir, `bad-${i}.json`);
      writeFileSync(file, JSON.stringify(c));
      expect(loadRegionPreset(file), `case ${i}`).toBeNull();
    });
  });
});
