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

/** OCR engine abstraction: tesseract.js worker (v1), swappable for Windows.Media.Ocr later. */
export interface OcrEngine {
  /** Recognize a single line of text from preprocessed PNG bytes. */
  recognizeLine(png: Buffer): Promise<{ text: string; confidence: number }>;
  dispose(): Promise<void>;
}
