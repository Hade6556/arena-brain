/**
 * Probe sweep over a whole recorded session: runs probeOffer on every
 * shot-*.png in the directory and prints per-frame verdicts plus a
 * threshold-margin summary. This is the tuning tool for unseen card variants
 * (gold/prismatic tints, other resolutions) and the miner for new frames to
 * label in test/fixtures/recording-labels.json.
 *
 * Usage: tsx scripts/verify-probe.ts <recording-session-dir> [--all]
 *   By default only verdict lines are printed; --all adds per-region stats.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { WindowBounds } from '@arena-brain/shared';
import { CallbackCaptureSource } from '../src/capture/nodeScreenshotsSource.js';
import { frameStripOk, interiorOk, probeOffer } from '../src/probe.js';
import { DEFAULT_16X9_PRESET } from '../src/regions.js';

const bounds: WindowBounds = { x: 0, y: 0, width: 1920, height: 1080 };

function fmt(stats: { mean: number; sd: number }): string {
  return `m=${stats.mean.toFixed(1).padStart(5)} sd=${stats.sd.toFixed(1).padStart(5)}`;
}

async function main(): Promise<void> {
  const [dir, flag] = process.argv.slice(2);
  if (dir === undefined) {
    console.error('usage: tsx scripts/verify-probe.ts <recording-session-dir> [--all]');
    process.exit(1);
  }
  const verbose = flag === '--all';

  const shots = readdirSync(dir)
    .filter((f) => /^shot-\d+\.png$/.test(f))
    .sort((a, b) => Number(a.slice(5, -4)) - Number(b.slice(5, -4)));
  if (shots.length === 0) {
    console.error(`no shot-*.png files in ${dir}`);
    process.exit(1);
  }

  let visibleCount = 0;
  for (const shot of shots) {
    const png = readFileSync(join(dir, shot));
    const capture = new CallbackCaptureSource(async () => ({ png, bounds }));
    const frame = await capture.captureFrame(bounds);
    const result = probeOffer(frame, DEFAULT_16X9_PRESET);
    if (result.visible) visibleCount++;

    const interiors = result.interiors.map((s) => (interiorOk(s) ? 'I' : '.')).join('');
    const strips = result.frameStrips.map((s) => (frameStripOk(s) ? 'F' : '.')).join('');
    console.log(
      `${shot.padEnd(22)} ${result.visible ? 'VISIBLE' : '       '} [${interiors}|${strips}]`,
    );
    if (verbose) {
      result.interiors.forEach((s, i) => console.log(`    interior ${i}: ${fmt(s)}`));
      result.frameStrips.forEach((s, i) => console.log(`    strip    ${i}: ${fmt(s)}`));
    }
  }

  console.log(`\n${visibleCount}/${shots.length} frames probe as offer-visible`);
}

void main();
