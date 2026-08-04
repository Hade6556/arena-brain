/**
 * Prove the roundBanner OCR region reads real captures.
 * Usage: tsx scripts/verify-banner.ts <shot.png> <expectedRound> [...more pairs]
 */
import { readFileSync } from 'node:fs';
import { DEFAULT_16X9_PRESET } from '../src/regions.js';
import { CallbackCaptureSource } from '../src/capture/nodeScreenshotsSource.js';
import { TesseractOcrEngine } from '../src/ocrWorker.js';
import { OfferScanner } from '../src/scanner.js';

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length < 2 || args.length % 2 !== 0) {
    console.error('usage: tsx scripts/verify-banner.ts <shot.png> <expectedRound> ...');
    process.exit(1);
  }
  const ocr = await TesseractOcrEngine.create();
  const bounds = { x: 0, y: 0, width: 1920, height: 1080 };
  let failures = 0;
  for (let i = 0; i < args.length; i += 2) {
    const shotPath = args[i]!;
    const expected = Number(args[i + 1]);
    const png = readFileSync(shotPath);
    const scanner = new OfferScanner({
      capture: new CallbackCaptureSource(async () => ({ png, bounds })),
      ocr,
      clock: { now: () => 0 },
      augmentDict: [],
      itemDict: [],
      preset: DEFAULT_16X9_PRESET,
    });
    const round = await scanner.scanRoundBanner(bounds);
    const ok = round === expected;
    if (!ok) failures++;
    console.log(`${ok ? 'OK  ' : 'FAIL'} ${shotPath} -> ${round} (expected ${expected})`);
  }
  await ocr.dispose();
  console.log(failures === 0 ? 'RESULT: ALL BANNERS READ' : `RESULT: ${failures} FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

void main();
