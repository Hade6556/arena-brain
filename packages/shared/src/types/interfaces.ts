import type { RegionFrac, WindowBounds } from './offers.js';

/** Injectable clock — production uses Date.now, tests/replay use fake clocks. */
export interface Clock {
  now(): number;
}

/** Screen capture abstraction: node-screenshots (primary) / desktopCapturer (fallback). */
export interface CaptureSource {
  /** Capture one region of the game window, returned as PNG bytes. */
  captureRegion(region: RegionFrac, windowBounds: WindowBounds): Promise<Buffer>;
  dispose(): Promise<void>;
}

/**
 * One full-window frame as packed raw pixels, always RGB(A) byte order —
 * implementations must normalize away platform BGRA before returning.
 */
export interface RawFrame {
  data: Buffer;
  width: number;
  height: number;
  channels: 3 | 4;
}

/**
 * Whole-frame capture: ONE screen grab per tick; every region (probe patches,
 * card names, round banner) is cropped from the same frame. Replaces the
 * per-region CaptureSource path in the scan loop, which cost one full-monitor
 * grab per region per dictionary pass.
 */
export interface FrameSource {
  captureFrame(windowBounds: WindowBounds): Promise<RawFrame>;
  dispose(): Promise<void>;
}

/** OCR engine abstraction: tesseract.js worker (v1), swappable for Windows.Media.Ocr later. */
export interface OcrEngine {
  /** Recognize a single line of text from preprocessed PNG bytes. */
  recognizeLine(png: Buffer): Promise<{ text: string; confidence: number }>;
  dispose(): Promise<void>;
}
