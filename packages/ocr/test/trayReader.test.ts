import { describe, expect, it } from 'vitest';
import type { RawFrame, RegionFrac, RegionPreset } from '@arena-brain/shared';
import { dHashRaw } from '../src/iconHash.js';
import { cropRaw } from '../src/rawImage.js';
import { readTray } from '../src/trayReader.js';

/*
 * Plumbing tests with synthetic pixels: cell crops hashed into the index
 * match at distance 0, decoys stay far, empty cells match nothing. Real-asset
 * fidelity is pinned separately by the recordings fixtures + verify-tray.
 */

const W = 640;
const H = 360;

const TRAY: RegionFrac[] = [
  { x: 0.1, y: 0.5, w: 0.05, h: 0.08 },
  { x: 0.2, y: 0.5, w: 0.05, h: 0.08 },
  { x: 0.3, y: 0.5, w: 0.05, h: 0.08 },
];

const preset: RegionPreset = {
  name: 'test',
  aspect: '16:9',
  regions: { augmentTray: TRAY },
};

function mkFrame(): RawFrame {
  return { data: Buffer.alloc(W * H * 4, 12), width: W, height: H, channels: 4 };
}

/** Paint a deterministic per-seed gradient pattern into a region. */
function paint(frame: RawFrame, region: RegionFrac, seed: number): void {
  const left = Math.round(region.x * W);
  const top = Math.round(region.y * H);
  const w = Math.round(region.w * W);
  const h = Math.round(region.h * H);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const v = (x * (seed * 7 + 3) + y * (seed * 13 + 5)) % 256;
      const o = ((top + y) * W + (left + x)) * 4;
      frame.data[o] = v;
      frame.data[o + 1] = (v + seed * 31) % 256;
      frame.data[o + 2] = (v * 2 + seed) % 256;
      frame.data[o + 3] = 255;
    }
  }
}

describe('readTray', () => {
  it('matches painted cells against their own hashes and skips the empty cell', async () => {
    const frame = mkFrame();
    paint(frame, TRAY[0]!, 1);
    paint(frame, TRAY[1]!, 2);
    // TRAY[2] stays flat = empty cell

    const entries = [
      { id: 501, hash: await dHashRaw(cropRaw(frame, TRAY[0]!)) },
      { id: 502, hash: await dHashRaw(cropRaw(frame, TRAY[1]!)) },
      { id: 503, hash: 'ffffffffffffffff' },
    ];

    const read = await readTray(frame, preset, entries);
    expect(read).not.toBeNull();
    expect(read!.ownedIds.sort()).toEqual([501, 502]);
    const cell2 = read!.cells.find((c) => c.cell === 2)!;
    expect(cell2.id).toBeNull();
  });

  it('rejects an ambiguous match (two entries equally close)', async () => {
    const frame = mkFrame();
    paint(frame, TRAY[0]!, 1);
    const hash = await dHashRaw(cropRaw(frame, TRAY[0]!));
    const read = await readTray(frame, preset, [
      { id: 501, hash },
      { id: 502, hash }, // identical — margin 0 must reject
    ]);
    expect(read!.cells[0]!.id).toBeNull();
    expect(read!.ownedIds).toEqual([]);
  });

  it('returns null without tray regions or hash entries', async () => {
    const frame = mkFrame();
    expect(
      await readTray(frame, { name: 'x', aspect: '16:9', regions: {} }, [
        { id: 1, hash: '0'.repeat(16) },
      ]),
    ).toBeNull();
    expect(await readTray(frame, preset, [])).toBeNull();
  });
});
