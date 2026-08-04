import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import type { RawFrame } from '@arena-brain/shared';
import {
  preprocessBanner,
  preprocessBannerRaw,
  preprocessForOcr,
  preprocessRawForOcr,
} from '../src/preprocess.js';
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

async function toRawFrame(png: Buffer): Promise<RawFrame> {
  const { data, info } = await sharp(png)
    .toColourspace('srgb')
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height, channels: 4 };
}

/**
 * The raw-input variants must be pixel-identical to the PNG-input paths: they
 * run the same ops in the same sequential order and differ only in skipping
 * the intermediate PNG encodes.
 */
describe('raw-input preprocess parity', () => {
  it('preprocessRawForOcr matches preprocessForOcr pixel-for-pixel', async () => {
    const png = await renderLine('Warmup Routine', 600, 40);
    const viaPng = await sharp(await preprocessForOcr(png)).raw().toBuffer();
    const viaRaw = await sharp(await preprocessRawForOcr(await toRawFrame(png)))
      .raw()
      .toBuffer();
    expect(viaRaw.equals(viaPng)).toBe(true);
  });

  it('preprocessBannerRaw matches preprocessBanner pixel-for-pixel', async () => {
    const png = await renderLine('ROUND 11', 250, 32);
    const viaPng = await sharp(await preprocessBanner(png)).raw().toBuffer();
    const viaRaw = await sharp(await preprocessBannerRaw(await toRawFrame(png)))
      .raw()
      .toBuffer();
    expect(viaRaw.equals(viaPng)).toBe(true);
  });
});
