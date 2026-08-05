import sharp from 'sharp';
import type { RawFrame } from '@arena-brain/shared';

const HASH_W = 9;
const HASH_H = 8;

function bitsFromGray(data: Buffer): string {
  let bits = 0n;
  for (let row = 0; row < HASH_H; row++) {
    for (let col = 0; col < HASH_W - 1; col++) {
      const left = data[row * HASH_W + col] ?? 0;
      const right = data[row * HASH_W + col + 1] ?? 0;
      bits = (bits << 1n) | (left > right ? 1n : 0n);
    }
  }
  return bits.toString(16).padStart(16, '0');
}

/** 64-bit difference hash (row gradients) as a 16-char hex string. */
export async function dHash(png: Buffer): Promise<string> {
  const { data } = await sharp(png)
    .resize(HASH_W, HASH_H, { fit: 'fill' })
    .grayscale()
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return bitsFromGray(data);
}

/**
 * Same hash from a raw crop (cropRaw output) — identical pipeline, so a raw
 * tray cell and a PNG-decoded reference of the same pixels hash identically.
 */
export async function dHashRaw(frame: RawFrame): Promise<string> {
  const { data } = await sharp(frame.data, {
    raw: { width: frame.width, height: frame.height, channels: frame.channels },
  })
    .resize(HASH_W, HASH_H, { fit: 'fill' })
    .grayscale()
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return bitsFromGray(data);
}

export function hamming(a: string, b: string): number {
  let x = BigInt(`0x${a === '' ? '0' : a}`) ^ BigInt(`0x${b === '' ? '0' : b}`);
  let count = 0;
  while (x > 0n) {
    count += Number(x & 1n);
    x >>= 1n;
  }
  return count;
}
