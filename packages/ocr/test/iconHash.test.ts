import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { dHash, hamming } from '../src/iconHash.js';

async function svgPng(body: string, size = 64): Promise<Buffer> {
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">` +
    body +
    '</svg>';
  return sharp(Buffer.from(svg)).png().toBuffer();
}

describe('dHash / hamming', () => {
  it('produces a 16-char hex hash', async () => {
    const png = await svgPng(
      '<defs><linearGradient id="g"><stop offset="0" stop-color="#fff"/>' +
        '<stop offset="1" stop-color="#000"/></linearGradient></defs>' +
        '<rect width="64" height="64" fill="url(#g)"/>',
    );
    const hash = await dHash(png);
    expect(hash).toMatch(/^[0-9a-f]{16}$/);
  });

  it('same image hashes to hamming distance 0', async () => {
    const png = await svgPng(
      '<rect width="32" height="64" fill="#fff"/><rect x="32" width="32" height="64" fill="#000"/>',
    );
    expect(hamming(await dHash(png), await dHash(png))).toBe(0);
  });

  it('different images hash to hamming distance > 10', async () => {
    const leftToRight = await svgPng(
      '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="0">' +
        '<stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#000"/>' +
        '</linearGradient></defs><rect width="64" height="64" fill="url(#g)"/>',
    );
    const rightToLeft = await svgPng(
      '<defs><linearGradient id="g" x1="1" y1="0" x2="0" y2="0">' +
        '<stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#000"/>' +
        '</linearGradient></defs><rect width="64" height="64" fill="url(#g)"/>',
    );
    const dist = hamming(await dHash(leftToRight), await dHash(rightToLeft));
    expect(dist).toBeGreaterThan(10);
  });

  it('hamming handles unequal hashes symmetrically', () => {
    expect(hamming('ffffffffffffffff', '0000000000000000')).toBe(64);
    expect(hamming('0000000000000000', 'ffffffffffffffff')).toBe(64);
    expect(hamming('00000000000000ff', '0000000000000000')).toBe(8);
  });
});
