/**
 * End-to-end calibration check against REAL screenshots.
 *
 * The vitest suite composes synthetic frames by drawing text at the preset's own
 * coordinates and then reading from those same coordinates, so it passes for any
 * calibration — including one that samples blank card interior. This script closes
 * that gap: it crops a real 1920x1080 capture using DEFAULT_16X9_PRESET, runs the
 * real tesseract engine over each slot, and fuzzy-matches against the augment
 * catalog, exactly as OfferScanner does in the app.
 *
 * Usage: tsx scripts/verify-calibration.ts <shot.png> <expected1> <expected2> <expected3>
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { STAT_SHARDS, normalizeSearchName } from '@arena-brain/shared';
import { matchText } from '../src/matcher.js';
import type { DictEntry } from '../src/matcher.js';
import { DEFAULT_16X9_PRESET } from '../src/regions.js';
import { CallbackCaptureSource } from '../src/capture/nodeScreenshotsSource.js';
import { TesseractOcrEngine } from '../src/ocrWorker.js';
import { preprocessRawForOcr } from '../src/preprocess.js';
import { cropRaw } from '../src/rawImage.js';

const CDRAGON_PATH = fileURLToPath(new URL('../../../data/raw/cdragon-arena.json', import.meta.url));

function loadAugmentDict(): DictEntry[] {
  const parsed = JSON.parse(readFileSync(CDRAGON_PATH, 'utf8')) as {
    augments: Array<{ id: number; name: string }>;
  };
  return parsed.augments.map((a) => ({
    id: a.id,
    name: a.name,
    searchName: normalizeSearchName(a.name),
  }));
}

async function main(): Promise<void> {
  const [shotPath, ...expected] = process.argv.slice(2);
  if (shotPath === undefined) {
    console.error('usage: tsx scripts/verify-calibration.ts <shot.png> [expected...]');
    process.exit(1);
  }

  const png = readFileSync(shotPath);
  const bounds = { x: 0, y: 0, width: 1920, height: 1080 };
  const capture = new CallbackCaptureSource(async () => ({ png, bounds }));
  const ocr = await TesseractOcrEngine.create();

  /*
   * The scanner runs augments and shards as separate passes and keeps whichever
   * recognised more slots. Matching against both here mirrors that, so a Stat
   * Anvil resolves the same way it will in the app.
   */
  const dict = [
    ...loadAugmentDict(),
    ...STAT_SHARDS.map((s) => ({ id: s.id, name: s.name, searchName: s.searchName })),
  ];

  const regions = DEFAULT_16X9_PRESET.regions.augmentName ?? [];
  console.log(`\nshot: ${shotPath}`);
  console.log(`dict: ${dict.length} entries (augments + ${STAT_SHARDS.length} shards)\n`);

  // Production parity: OfferScanner runs cropRaw -> preprocessRawForOcr before
  // tesseract (scanner.ts). Feeding raw captureRegion crops here validated a
  // DIFFERENT pixel path — the script could pass while the app misread.
  const frame = await capture.captureFrame(bounds);

  let failures = 0;
  for (let i = 0; i < regions.length; i++) {
    const region = regions[i];
    if (region === undefined) continue;
    const crop = await preprocessRawForOcr(cropRaw(frame, region));
    const { text, confidence } = await ocr.recognizeLine(crop);
    const match = matchText(text, dict);
    const want = expected[i];

    const raw = text.replace(/\s+/g, ' ').trim();
    const got = match?.name ?? '(no match)';
    const ok = want === undefined || got.toLowerCase() === want.toLowerCase();
    if (!ok) failures++;

    console.log(`slot ${i}: ${ok ? 'OK  ' : 'FAIL'}`);
    console.log(`  ocr raw    : "${raw}"  (conf ${confidence.toFixed(2)})`);
    console.log(`  matched    : ${got}${match ? ` (score ${match.score.toFixed(3)})` : ''}`);
    if (want !== undefined) console.log(`  expected   : ${want}`);
    console.log('');
  }

  await ocr.dispose();
  console.log(failures === 0 ? 'RESULT: ALL SLOTS MATCHED' : `RESULT: ${failures} SLOT(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

void main();
