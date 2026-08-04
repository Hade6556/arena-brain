import sharp from 'sharp';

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

  const base = await sharp(png)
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
    .resize(meta.width * SCALE, meta.height * SCALE, { kernel: sharp.kernel.lanczos3 })
    .grayscale()
    .normalise()
    .png()
    .toBuffer();
}
