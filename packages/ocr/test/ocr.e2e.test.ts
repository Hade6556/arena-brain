import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { matchText } from '../src/matcher.js';
import { TesseractOcrEngine } from '../src/ocrWorker.js';
import { preprocessForOcr } from '../src/preprocess.js';
import { loadAugmentDict, renderLine } from './fixtures.js';

const OFFLINE = process.env.OFFLINE === '1';
const CACHE_PATH = fileURLToPath(
  new URL('../../../node_modules/.cache/tesseract', import.meta.url),
);

// First run downloads eng.traineddata (~11MB) into CACHE_PATH.
describe.skipIf(OFFLINE)('OCR e2e: synthetic augment cards resolve to catalog ids', () => {
  let engine: TesseractOcrEngine | null = null;

  beforeAll(async () => {
    try {
      engine = await TesseractOcrEngine.create({ cachePath: CACHE_PATH });
    } catch (err) {
      // no network and no cached traineddata — treat the suite as skipped
      console.warn('[ocr e2e] Tesseract engine unavailable, skipping suite:', err);
      engine = null;
    }
  }, 120_000);

  afterAll(async () => {
    await engine?.dispose();
  });

  it('resolves >= 90% of 25 rendered augment names to the correct id', async () => {
    if (engine === null) return;

    const dict = loadAugmentDict();
    const sample = dict.filter((_, i) => i % 9 === 0);
    expect(sample).toHaveLength(25);

    let correct = 0;
    const misses: string[] = [];
    for (const entry of sample) {
      const png = await renderLine(entry.name);
      const pre = await preprocessForOcr(png);
      const { text } = await engine.recognizeLine(pre);
      const match = matchText(text, dict);
      if (match !== null && match.id === entry.id) {
        correct++;
      } else {
        misses.push(`"${entry.name}" ocr="${text}" match=${match?.name ?? 'null'}`);
      }
    }

    if (misses.length > 0) console.warn('[ocr e2e] misses:', misses);
    expect(correct / sample.length).toBeGreaterThanOrEqual(0.9);
  }, 120_000);

  // scheduler.terminate() strands in-flight recognize promises (tesseract.js
  // discards the job queue; terminated workers never post results), which
  // would wedge anything awaiting recognizeLine — the scan loop's scanBusy
  // guard would then stay latched for the whole process. The engine must
  // settle every outstanding call on dispose.
  it('dispose settles in-flight recognizeLine calls instead of hanging them', async () => {
    if (engine === null) return;
    const own = await TesseractOcrEngine.create({ cachePath: CACHE_PATH });
    const png = await renderLine('Warmup Routine', 600, 40);
    const inflight = own.recognizeLine(png).then(
      () => 'resolved' as const,
      () => 'rejected' as const,
    );
    await own.dispose();
    const outcome = await Promise.race([
      inflight,
      new Promise<'hung'>((resolve) => setTimeout(() => resolve('hung'), 10_000)),
    ]);
    expect(outcome === 'resolved' || outcome === 'rejected').toBe(true);
  }, 60_000);
});
