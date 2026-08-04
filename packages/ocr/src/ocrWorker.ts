import { mkdirSync } from 'node:fs';
import { createWorker, OEM, PSM } from 'tesseract.js';
import type { Worker as TesseractWorker } from 'tesseract.js';
import type { OcrEngine } from '@arena-brain/shared';

const DEFAULT_CACHE_PATH = 'node_modules/.cache/tesseract';
const CHAR_WHITELIST =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'!:-. ";

export class TesseractOcrEngine implements OcrEngine {
  private constructor(private readonly worker: TesseractWorker) {}

  static async create(opts?: {
    cachePath?: string;
    langPath?: string;
    /** packaged builds must point tesseract.js at the unpacked worker script */
    workerPath?: string;
    /** ...and at the unpacked wasm core, or it silently tries the CDN */
    corePath?: string;
  }): Promise<TesseractOcrEngine> {
    const cachePath = opts?.cachePath ?? DEFAULT_CACHE_PATH;
    try {
      mkdirSync(cachePath, { recursive: true });
    } catch {
      // tesseract.js surfaces its own error if the cache dir is unusable
    }
    const worker = await createWorker('eng', OEM.LSTM_ONLY, {
      cachePath,
      ...(opts?.langPath !== undefined ? { langPath: opts.langPath } : {}),
      ...(opts?.workerPath !== undefined ? { workerPath: opts.workerPath } : {}),
      ...(opts?.corePath !== undefined ? { corePath: opts.corePath } : {}),
    });
    await worker.setParameters({
      tessedit_pageseg_mode: PSM.SINGLE_LINE,
      tessedit_char_whitelist: CHAR_WHITELIST,
    });
    return new TesseractOcrEngine(worker);
  }

  async recognizeLine(png: Buffer): Promise<{ text: string; confidence: number }> {
    const { data } = await this.worker.recognize(png);
    return { text: data.text.trim(), confidence: data.confidence / 100 };
  }

  async dispose(): Promise<void> {
    await this.worker.terminate();
  }
}
