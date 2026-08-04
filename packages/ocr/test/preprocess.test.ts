import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { preprocessForOcr } from '../src/preprocess.js';
import { renderLine } from './fixtures.js';

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

describe('preprocessForOcr', () => {
  it('flips dark-background text to mostly-light output at 3x size', async () => {
    const input = await renderLine('Warmup Routine', 600, 40);
    const out = await preprocessForOcr(input);

    expect(out.subarray(0, 4).equals(PNG_MAGIC)).toBe(true);
    const meta = await sharp(out).metadata();
    expect(meta.format).toBe('png');
    expect(meta.width).toBe(1800);
    expect(meta.height).toBe(120);

    const stats = await sharp(out).stats();
    expect(stats.channels[0]?.mean ?? 0).toBeGreaterThan(128);
  });

  it('keeps polarity for already light backgrounds', async () => {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="40">' +
      '<rect width="600" height="40" fill="#f0f0f0"/>' +
      '<text x="12" y="28" font-family="sans-serif" font-size="22" fill="#000000">Vanish</text>' +
      '</svg>';
    const input = await sharp(Buffer.from(svg)).png().toBuffer();
    const out = await preprocessForOcr(input);

    const stats = await sharp(out).stats();
    expect(stats.channels[0]?.mean ?? 0).toBeGreaterThan(128);
  });

  it('rejects undecodable input', async () => {
    await expect(preprocessForOcr(Buffer.from('not a png'))).rejects.toThrow();
  });
});
