import { mkdirSync } from 'node:fs';
import { createScheduler, createWorker, OEM, PSM } from 'tesseract.js';
import type { Scheduler, Worker as TesseractWorker } from 'tesseract.js';
import type { OcrEngine } from '@arena-brain/shared';

const DEFAULT_CACHE_PATH = 'node_modules/.cache/tesseract';
const DEFAULT_WORKERS = 3;
const CHAR_WHITELIST =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'!:-. ";

export class TesseractOcrEngine implements OcrEngine {
  /**
   * scheduler.terminate() kills the worker threads WITHOUT settling their
   * in-flight recognize promises (tesseract.js discards the job queue and the
   * workers never post their result message), so anything awaiting
   * recognizeLine would hang forever. Racing every job against this rejection
   * guarantees callers always settle — dispose during a scan surfaces as a
   * per-slot error, not a permanently wedged scan loop.
   */
  private terminated: Promise<never> | null = null;
  private rejectTerminated: ((err: Error) => void) | null = null;

  private constructor(private readonly scheduler: Scheduler) {
    this.terminated = new Promise<never>((_resolve, reject) => {
      this.rejectTerminated = reject;
    });
    // avoid an unhandled-rejection warning when dispose fires with no job in flight
    this.terminated.catch(() => {});
  }

  static async create(opts?: {
    cachePath?: string;
    langPath?: string;
    /** packaged builds must point tesseract.js at the unpacked worker script */
    workerPath?: string;
    /** ...and at the unpacked wasm core, or it silently tries the CDN */
    corePath?: string;
    /** pool size — one per card slot lets a 3-slot offer recognize in parallel */
    workers?: number;
  }): Promise<TesseractOcrEngine> {
    const cachePath = opts?.cachePath ?? DEFAULT_CACHE_PATH;
    const workerCount = Math.max(1, opts?.workers ?? DEFAULT_WORKERS);
    try {
      mkdirSync(cachePath, { recursive: true });
    } catch {
      // tesseract.js surfaces its own error if the cache dir is unusable
    }

    const spawnWorker = async (): Promise<TesseractWorker> => {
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
      return worker;
    };

    // The first worker spawns alone so a cold start downloads/writes the
    // traineddata cache exactly once; concurrent cold spawns race that write.
    const first = await spawnWorker();
    const rest = await Promise.all(
      Array.from({ length: workerCount - 1 }, () => spawnWorker()),
    );

    const scheduler = createScheduler();
    scheduler.addWorker(first);
    for (const worker of rest) scheduler.addWorker(worker);
    return new TesseractOcrEngine(scheduler);
  }

  async recognizeLine(png: Buffer): Promise<{ text: string; confidence: number }> {
    const job = this.scheduler.addJob('recognize', png);
    // The losing race branch can reject AFTER dispose (tesseract internals
    // touch the terminated worker while draining the queue) — swallow it so
    // it never surfaces as an unhandled rejection.
    job.catch(() => {});
    const { data } =
      this.terminated === null ? await job : await Promise.race([job, this.terminated]);
    return { text: data.text.trim(), confidence: data.confidence / 100 };
  }

  async dispose(): Promise<void> {
    this.rejectTerminated?.(new Error('TesseractOcrEngine disposed'));
    await this.scheduler.terminate();
  }
}
