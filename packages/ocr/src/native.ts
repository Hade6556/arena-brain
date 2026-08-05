/**
 * NATIVE entry point — `@arena-brain/ocr/native`.
 *
 * Everything here transitively loads sharp, tesseract.js or node-screenshots,
 * so it may only be imported from the Electron main process (or node tooling)
 * where those binaries actually exist. Import `@arena-brain/ocr` instead when
 * you only need matching or region presets.
 */
export {
  preprocessForOcr,
  preprocessBanner,
  preprocessRawForOcr,
  preprocessBannerRaw,
} from './preprocess.js';
export { TesseractOcrEngine } from './ocrWorker.js';
export {
  NodeScreenshotsCaptureSource,
  CallbackCaptureSource,
  rawFrameToPng,
} from './capture/nodeScreenshotsSource.js';
export { dHash, dHashRaw, hamming } from './iconHash.js';
export { readTray, TRAY_ACCEPT_DIST, TRAY_MARGIN } from './trayReader.js';
export type { IconHashEntry, TrayCellRead, TrayRead } from './trayReader.js';
export { OfferScanner } from './scanner.js';
export type { ScannerDeps } from './scanner.js';
