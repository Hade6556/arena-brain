import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_16X9_PRESET, loadRegionPreset } from '../src/regions.js';

describe('DEFAULT_16X9_PRESET', () => {
  it('has 3 name regions per layout, 3+3 probe rects and 6 tray cells within [0,1]', () => {
    expect(DEFAULT_16X9_PRESET.name).toBe('16x9');
    expect(DEFAULT_16X9_PRESET.aspect).toBe('16:9');
    expect(DEFAULT_16X9_PRESET.regions.augmentName).toHaveLength(3);
    expect(DEFAULT_16X9_PRESET.regions.anvilName).toHaveLength(3);
    expect(DEFAULT_16X9_PRESET.regions.cardFrame).toHaveLength(3);
    expect(DEFAULT_16X9_PRESET.regions.cardInterior).toHaveLength(3);
    // 3 columns x 2 rows of picked-augment tiles, reading order.
    expect(DEFAULT_16X9_PRESET.regions.augmentTray).toHaveLength(6);
    for (const list of Object.values(DEFAULT_16X9_PRESET.regions)) {
      for (const r of list) {
        expect(r.x).toBeGreaterThanOrEqual(0);
        expect(r.y).toBeGreaterThanOrEqual(0);
        expect(r.x + r.w).toBeLessThanOrEqual(1);
        expect(r.y + r.h).toBeLessThanOrEqual(1);
      }
    }
  });

  it('augmentTray cells share one size and form a 3x2 grid', () => {
    const tray = DEFAULT_16X9_PRESET.regions.augmentTray ?? [];
    const first = tray[0];
    expect(first).toBeDefined();
    for (const r of tray) {
      expect(r.w).toBe(first?.w);
      expect(r.h).toBe(first?.h);
    }
    // rows: 0..2 share y, 3..5 share y; columns repeat across rows
    expect(tray[1]?.y).toBe(tray[0]?.y);
    expect(tray[2]?.y).toBe(tray[0]?.y);
    expect(tray[4]?.y).toBe(tray[3]?.y);
    expect(tray[5]?.y).toBe(tray[3]?.y);
    expect(tray[3]?.x).toBe(tray[0]?.x);
    expect(tray[4]?.x).toBe(tray[1]?.x);
    expect(tray[5]?.x).toBe(tray[2]?.x);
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
