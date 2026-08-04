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
