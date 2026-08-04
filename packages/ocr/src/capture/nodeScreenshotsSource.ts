import { Monitor } from 'node-screenshots';
import sharp from 'sharp';
import type { CaptureSource, RegionFrac, WindowBounds } from '@arena-brain/shared';

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(Math.max(v, lo), hi);
}

/** Primary capture path: full-monitor screenshot via node-screenshots, then crop. */
export class NodeScreenshotsCaptureSource implements CaptureSource {
  async captureRegion(region: RegionFrac, windowBounds: WindowBounds): Promise<Buffer> {
    const absX = windowBounds.x + region.x * windowBounds.width;
    const absY = windowBounds.y + region.y * windowBounds.height;
    const absW = region.w * windowBounds.width;
    const absH = region.h * windowBounds.height;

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

    const image = await monitor.captureImage();
    // Captured bitmap may be larger than logical monitor size (HiDPI).
    const scaleX = image.width / monitor.width();
    const scaleY = image.height / monitor.height();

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
 * Fallback/test capture path: an injected callback supplies a full-window
 * frame (e.g. from Electron desktopCapturer); the region is cropped with sharp.
 */
export class CallbackCaptureSource implements CaptureSource {
  constructor(
    private readonly getFrame: () => Promise<{ png: Buffer; bounds: WindowBounds }>,
  ) {}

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
