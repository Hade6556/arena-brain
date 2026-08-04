import type { RawFrame, RegionFrac } from '@arena-brain/shared';

/*
 * Pure raw-pixel helpers — plain Buffer math, no sharp, so they are safe to
 * export from the root entry (purity.test.ts) and cheap enough to run on every
 * probe tick.
 */

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(Math.max(v, lo), hi);
}

/** Crop a fractional region out of a raw frame via per-row Buffer.copy. */
export function cropRaw(frame: RawFrame, region: RegionFrac): RawFrame {
  const left = clamp(Math.round(region.x * frame.width), 0, frame.width - 1);
  const top = clamp(Math.round(region.y * frame.height), 0, frame.height - 1);
  const width = clamp(Math.round(region.w * frame.width), 1, frame.width - left);
  const height = clamp(Math.round(region.h * frame.height), 1, frame.height - top);

  const ch = frame.channels;
  const srcRowBytes = frame.width * ch;
  const dstRowBytes = width * ch;
  const out = Buffer.allocUnsafe(dstRowBytes * height);
  for (let row = 0; row < height; row++) {
    const srcStart = (top + row) * srcRowBytes + left * ch;
    frame.data.copy(out, row * dstRowBytes, srcStart, srcStart + dstRowBytes);
  }
  return { data: out, width, height, channels: ch };
}

export interface GrayStats {
  mean: number;
  sd: number;
}

/**
 * Luminance mean/sd over a raw RGB(A) crop (Rec.601 weights). Alpha is
 * ignored; RawFrame guarantees RGB byte order.
 */
export function grayStats(frame: RawFrame): GrayStats {
  const { data, channels } = frame;
  const pixels = frame.width * frame.height;
  if (pixels === 0) return { mean: 0, sd: 0 };

  let sum = 0;
  let sumSq = 0;
  for (let i = 0; i < pixels; i++) {
    const o = i * channels;
    const r = data[o] ?? 0;
    const g = data[o + 1] ?? 0;
    const b = data[o + 2] ?? 0;
    const y = 0.299 * r + 0.587 * g + 0.114 * b;
    sum += y;
    sumSq += y * y;
  }
  const mean = sum / pixels;
  const variance = Math.max(0, sumSq / pixels - mean * mean);
  return { mean, sd: Math.sqrt(variance) };
}
