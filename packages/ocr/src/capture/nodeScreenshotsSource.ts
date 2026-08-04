import { Monitor } from 'node-screenshots';
import type { Image } from 'node-screenshots';
import sharp from 'sharp';
import type {
  CaptureSource,
  FrameSource,
  RawFrame,
  RegionFrac,
  WindowBounds,
} from '@arena-brain/shared';

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(Math.max(v, lo), hi);
}

function findMonitor(windowBounds: WindowBounds): Monitor {
  const centerX = windowBounds.x + windowBounds.width / 2;
  const centerY = windowBounds.y + windowBounds.height / 2;

  const monitor =
    Monitor.fromPoint(Math.round(centerX), Math.round(centerY)) ??
    Monitor.all().find(
      (m) =>
        centerX >= m.x() &&
        centerX < m.x() + m.width() &&
        centerY >= m.y() &&
        centerY < m.y() + m.height(),
    ) ??
    null;
  if (monitor === null) {
    throw new Error(
      `NodeScreenshotsCaptureSource: no monitor contains the game window center ` +
        `(${Math.round(centerX)}, ${Math.round(centerY)}); ` +
        `window bounds ${JSON.stringify(windowBounds)}`,
    );
  }
  return monitor;
}

/** Primary capture path: full-monitor screenshot via node-screenshots. */
export class NodeScreenshotsCaptureSource implements CaptureSource, FrameSource {
  /**
   * node-screenshots' toRaw byte order is undocumented; a BGRA frame would
   * silently skew every grayscale mean downstream (probe thresholds, OCR
   * polarity flip). Detected by comparing toRaw bytes against the same image
   * decoded from toPng. Only a DEFINITE verdict is cached: an achromatic frame
   * (every sampled pixel r===b, e.g. a grayscale loading screen) proves
   * nothing, so detection retries on later frames until one is chromatic.
   */
  private static rawIsBgra: boolean | null = null;

  /**
   * ONE full-monitor grab per call; regions are cropped from the returned
   * frame (rawImage.cropRaw), never re-captured. When the game window is not
   * the whole monitor the frame is cropped to the window first so fractional
   * regions stay window-relative.
   */
  async captureFrame(windowBounds: WindowBounds): Promise<RawFrame> {
    const monitor = findMonitor(windowBounds);
    const image = await monitor.captureImage();
    // Captured bitmap may be larger than logical monitor size (HiDPI).
    const scaleX = image.width / monitor.width();
    const scaleY = image.height / monitor.height();

    const left = clamp(
      Math.round((windowBounds.x - monitor.x()) * scaleX),
      0,
      Math.max(0, image.width - 1),
    );
    const top = clamp(
      Math.round((windowBounds.y - monitor.y()) * scaleY),
      0,
      Math.max(0, image.height - 1),
    );
    const width = clamp(Math.round(windowBounds.width * scaleX), 1, image.width - left);
    const height = clamp(Math.round(windowBounds.height * scaleY), 1, image.height - top);

    // Compare the COMPUTED crop against the image instead of comparing window
    // bounds (Electron DIP) with monitor dimensions (node-screenshots units) —
    // whatever the unit systems, a crop that spans the whole bitmap means the
    // window covers the monitor and cropping would only cost time.
    const coversImage =
      left === 0 &&
      top === 0 &&
      Math.abs(width - image.width) <= 2 &&
      Math.abs(height - image.height) <= 2;
    const windowImage: Image = coversImage ? image : await image.crop(left, top, width, height);

    if (NodeScreenshotsCaptureSource.rawIsBgra === null) {
      NodeScreenshotsCaptureSource.rawIsBgra = await detectBgra(windowImage);
    }

    const data = await windowImage.toRaw(true);
    if (NodeScreenshotsCaptureSource.rawIsBgra === true) swapRedBlueInPlace(data);
    return { data, width: windowImage.width, height: windowImage.height, channels: 4 };
  }

  async captureRegion(region: RegionFrac, windowBounds: WindowBounds): Promise<Buffer> {
    const monitor = findMonitor(windowBounds);
    const image = await monitor.captureImage();
    const scaleX = image.width / monitor.width();
    const scaleY = image.height / monitor.height();

    const absX = windowBounds.x + region.x * windowBounds.width;
    const absY = windowBounds.y + region.y * windowBounds.height;
    const absW = region.w * windowBounds.width;
    const absH = region.h * windowBounds.height;

    const left = clamp(Math.round((absX - monitor.x()) * scaleX), 0, Math.max(0, image.width - 1));
    const top = clamp(Math.round((absY - monitor.y()) * scaleY), 0, Math.max(0, image.height - 1));
    const width = clamp(Math.round(absW * scaleX), 1, image.width - left);
    const height = clamp(Math.round(absH * scaleY), 1, image.height - top);

    const cropped = await image.crop(left, top, width, height);
    return cropped.toPng();
  }

  async dispose(): Promise<void> {
    // node-screenshots holds no persistent resources
  }
}

/**
 * Compare toRaw bytes against a PNG round trip of the same image. PNG decode
 * is authoritative RGB order, so a swapped red/blue pair identifies BGRA.
 * Samples until it finds a pixel where red and blue actually differ; a frame
 * with r===b everywhere sampled proves nothing — return null (indeterminate)
 * so the caller retries on a later, chromatic frame instead of caching a
 * verdict a grayscale loading screen cannot support.
 */
async function detectBgra(image: Image): Promise<boolean | null> {
  const raw = await image.toRaw(true);
  const png = await image.toPng(true);
  const { data: rgb, info } = await sharp(png)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const pixels = Math.min(info.width * info.height, raw.length / 4);
  const step = Math.max(1, Math.floor(pixels / 4096));
  for (let i = 0; i < pixels; i += step) {
    const o = i * 4;
    const r = rgb[o] ?? 0;
    const b = rgb[o + 2] ?? 0;
    if (r === b) continue;
    return raw[o] === b && raw[o + 2] === r;
  }
  return null;
}

function swapRedBlueInPlace(data: Buffer): void {
  for (let o = 0; o + 2 < data.length; o += 4) {
    const r = data[o] ?? 0;
    data[o] = data[o + 2] ?? 0;
    data[o + 2] = r;
  }
}

/** PNG-encode a raw frame (e.g. so the recorder can reuse the probe's grab). */
export async function rawFrameToPng(frame: RawFrame): Promise<Buffer> {
  return sharp(frame.data, {
    raw: { width: frame.width, height: frame.height, channels: frame.channels },
  })
    .png()
    .toBuffer();
}

/**
 * Fallback/test capture path: an injected callback supplies a full-window
 * frame (e.g. from Electron desktopCapturer or a fixture PNG); regions are
 * cropped with sharp.
 */
export class CallbackCaptureSource implements CaptureSource, FrameSource {
  constructor(
    private readonly getFrame: () => Promise<{ png: Buffer; bounds: WindowBounds }>,
  ) {}

  /** ONE decode of the callback's PNG; crops come from the raw buffer. */
  async captureFrame(_windowBounds: WindowBounds): Promise<RawFrame> {
    const { png } = await this.getFrame();
    const { data, info } = await sharp(png)
      .toColourspace('srgb')
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    if (info.width === 0 || info.height === 0) {
      throw new Error('CallbackCaptureSource: frame is not a decodable image');
    }
    return { data, width: info.width, height: info.height, channels: 4 };
  }

  async captureRegion(region: RegionFrac, _windowBounds: WindowBounds): Promise<Buffer> {
    const { png } = await this.getFrame();
    const meta = await sharp(png).metadata();
    const frameW = meta.width ?? 0;
    const frameH = meta.height ?? 0;
    if (frameW === 0 || frameH === 0) {
      throw new Error('CallbackCaptureSource: frame is not a decodable image');
    }

    const left = clamp(Math.round(region.x * frameW), 0, frameW - 1);
    const top = clamp(Math.round(region.y * frameH), 0, frameH - 1);
    const width = clamp(Math.round(region.w * frameW), 1, frameW - left);
    const height = clamp(Math.round(region.h * frameH), 1, frameH - top);

    return sharp(png).extract({ left, top, width, height }).png().toBuffer();
  }

  async dispose(): Promise<void> {
    // callback owner manages any underlying resources
  }
}
