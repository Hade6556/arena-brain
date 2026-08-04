import sharp from 'sharp';
import type { RawFrame } from '@arena-brain/shared';

const SCALE = 3;
const THRESHOLD = 140;
const DARK_MEAN_CUTOFF = 128;

/**
 * Upscale 3x (lanczos3), grayscale, normalise, force dark-text-on-light
 * polarity, then binarize. Sequential sharp passes keep operation order
 * deterministic (sharp reorders ops inside a single pipeline).
 */
export async function preprocessForOcr(png: Buffer): Promise<Buffer> {
  const meta = await sharp(png).metadata();
  if (!meta.width || !meta.height) {
    throw new Error('preprocessForOcr: input has no dimensions (not a decodable image?)');
  }

  // removeAlpha keeps this path pixel-identical to preprocessRawForOcr (raw
  // crops carry no alpha); screenshots are fully opaque so it drops no data.
  const base = await sharp(png)
    .removeAlpha()
    .resize(meta.width * SCALE, meta.height * SCALE, { kernel: sharp.kernel.lanczos3 })
    .grayscale()
    .normalise()
    .png()
    .toBuffer();

  const stats = await sharp(base).stats();
  const mean = stats.channels[0]?.mean ?? 0;

  const polarized =
    mean < DARK_MEAN_CUTOFF
      ? await sharp(base).negate({ alpha: false }).png().toBuffer()
      : base;

  return sharp(polarized).threshold(THRESHOLD).png().toBuffer();
}

/**
 * Preprocess for the tiny HUD "ROUND N" banner: upscale + grayscale +
 * normalise, but NO thresholding — the gold-on-translucent digits sit right on
 * the binarization boundary and thresholding mangles them (measured raw
 * "ROUND 11" vs thresholded "RoUNDLL" on real captures).
 */
export async function preprocessBanner(png: Buffer): Promise<Buffer> {
  const meta = await sharp(png).metadata();
  if (!meta.width || !meta.height) {
    throw new Error('preprocessBanner: input has no dimensions (not a decodable image?)');
  }
  return sharp(png)
    .removeAlpha()
    .resize(meta.width * SCALE, meta.height * SCALE, { kernel: sharp.kernel.lanczos3 })
    .grayscale()
    .normalise()
    .png()
    .toBuffer();
}

/*
 * Raw-input variants: same operations in the same sequential order as the PNG
 * paths above, but crops arrive as packed pixels (cropRaw) and stay raw
 * between passes — the only PNG encode is the final one tesseract consumes,
 * and the mean comes from a plain loop instead of a sharp().stats() decode.
 */

interface GrayRaw {
  data: Buffer;
  width: number;
  height: number;
}

async function upscaleGrayNormalise(frame: RawFrame): Promise<GrayRaw> {
  const { data, info } = await sharp(frame.data, {
    raw: { width: frame.width, height: frame.height, channels: frame.channels },
  })
    .removeAlpha()
    .resize(frame.width * SCALE, frame.height * SCALE, { kernel: sharp.kernel.lanczos3 })
    .grayscale()
    .normalise()
    .raw()
    .toBuffer({ resolveWithObject: true });
  if (info.channels !== 1) {
    throw new Error(`preprocess: expected 1-channel gray raw, got ${info.channels}`);
  }
  return { data, width: info.width, height: info.height };
}

function rawMean(data: Buffer): number {
  if (data.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < data.length; i++) sum += data[i] ?? 0;
  return sum / data.length;
}

export async function preprocessRawForOcr(frame: RawFrame): Promise<Buffer> {
  const gray = await upscaleGrayNormalise(frame);
  const grayInput = { raw: { width: gray.width, height: gray.height, channels: 1 as const } };

  // Each stage reports its own geometry forward: sharp silently promotes
  // 1-channel raw input back to 3-channel srgb on some ops (negate), and a
  // gray image's interleaved r=g=b bytes make the mismatch undetectable at
  // the buffer level — declaring the wrong channel count reinterprets the
  // geometry instead of erroring.
  let thresholdSrc: { data: Buffer; width: number; height: number; channels: 1 | 2 | 3 | 4 };
  if (rawMean(gray.data) < DARK_MEAN_CUTOFF) {
    const neg = await sharp(gray.data, grayInput)
      .negate({ alpha: false })
      .raw()
      .toBuffer({ resolveWithObject: true });
    thresholdSrc = {
      data: neg.data,
      width: neg.info.width,
      height: neg.info.height,
      channels: neg.info.channels,
    };
  } else {
    thresholdSrc = { data: gray.data, width: gray.width, height: gray.height, channels: 1 };
  }

  return sharp(thresholdSrc.data, {
    raw: {
      width: thresholdSrc.width,
      height: thresholdSrc.height,
      channels: thresholdSrc.channels,
    },
  })
    .threshold(THRESHOLD)
    .png()
    .toBuffer();
}

export async function preprocessBannerRaw(frame: RawFrame): Promise<Buffer> {
  const gray = await upscaleGrayNormalise(frame);
  return sharp(gray.data, {
    raw: { width: gray.width, height: gray.height, channels: 1 },
  })
    .png()
    .toBuffer();
}
