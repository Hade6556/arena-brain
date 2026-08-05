/**
 * Tray-read sweep over a whole recorded session: crops the calibrated
 * `augmentTray` cells (regions.ts) from every shot-*.png, dHashes each cell,
 * and matches against the asset-derived icon index
 * (data/snapshots/augment-icon-hashes.json). This is the tuning/eyeball tool
 * for the pick-history reader: per-frame matched augment names + Hamming
 * distances, then a summary of which augments were seen and how close the
 * empty-cell noise floor sits.
 *
 * Calibration evidence (scripts/calibrate-tray.ts over 11 late + 3 early
 * frames from sessions 20260804-095528/113248/122509): true picks land at
 * d=2..15 (column 2 runs high because the champion portrait's gold flare
 * clips the tile), empty/placeholder cells never dip below 16. ACCEPT=12 with
 * MARGIN>=2 never false-matched an empty cell in the corpus. Icons that share
 * artwork (CDragon reuses files) share a hash — those matches print every
 * name in the group, and the engine must disambiguate from offer context.
 *
 * Usage: tsx scripts/verify-tray.ts <recording-session-dir> [--all]
 *   By default only frames with at least one match are printed; --all prints
 *   every frame plus per-slot distances.
 */
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { WindowBounds } from '@arena-brain/shared';
import { CallbackCaptureSource } from '../src/capture/nodeScreenshotsSource.js';
import { dHash, hamming } from '../src/iconHash.js';
import { DEFAULT_16X9_PRESET } from '../src/regions.js';

const INDEX_FILE = fileURLToPath(
  new URL('../../../data/snapshots/augment-icon-hashes.json', import.meta.url),
);

/** A slot reads as a pick when d <= ACCEPT and (second-best - best) >= MARGIN. */
const ACCEPT = 12;
const MARGIN = 2;

const bounds: WindowBounds = { x: 0, y: 0, width: 1920, height: 1080 };

interface UniqueHash {
  hash: string;
  names: string[];
}

function nearest(hash: string, index: UniqueHash[]): { best: number; second: number; names: string[] } {
  let best = 65;
  let second = 65;
  let names: string[] = [];
  for (const e of index) {
    const d = hamming(hash, e.hash);
    if (d < best) {
      second = best;
      best = d;
      names = e.names;
    } else if (d < second) {
      second = d;
    }
  }
  return { best, second, names };
}

function label(names: string[]): string {
  return names.length > 2 ? `${names[0]}+${names.length - 1}` : names.join('|');
}

async function main(): Promise<void> {
  const [dir, flag] = process.argv.slice(2);
  if (dir === undefined) {
    console.error('usage: tsx scripts/verify-tray.ts <recording-session-dir> [--all]');
    process.exit(1);
  }
  const verbose = flag === '--all';

  const parsed = JSON.parse(readFileSync(INDEX_FILE, 'utf8')) as {
    patch: string;
    background: string;
    assetTopFraction: number;
    entries: Array<{ apiName: string; hash: string }>;
  };
  const byHash = new Map<string, string[]>();
  for (const e of parsed.entries) {
    const names = byHash.get(e.hash) ?? [];
    names.push(e.apiName);
    byHash.set(e.hash, names);
  }
  const index: UniqueHash[] = [...byHash.entries()].map(([hash, names]) => ({ hash, names }));

  const regions = DEFAULT_16X9_PRESET.regions.augmentTray ?? [];
  if (regions.length === 0) {
    console.error('DEFAULT_16X9_PRESET has no augmentTray regions');
    process.exit(1);
  }
  console.log(
    `index: ${parsed.entries.length} augments (${index.length} unique hashes, patch ${parsed.patch}, ` +
      `bg ${parsed.background}, topFraction ${parsed.assetTopFraction}); ` +
      `${regions.length} tray cells; ACCEPT=${ACCEPT} MARGIN=${MARGIN}\n`,
  );

  const shots = readdirSync(dir)
    .filter((f) => /^shot-\d+\.png$/.test(f))
    .sort((a, b) => Number(a.slice(5, -4)) - Number(b.slice(5, -4)));
  if (shots.length === 0) {
    console.error(`no shot-*.png files in ${dir}`);
    process.exit(1);
  }

  let framesWithMatch = 0;
  const seen = new Map<string, { count: number; dMin: number; dMax: number }>();
  const emptyBest: number[] = [];

  for (const shot of shots) {
    const png = readFileSync(path.join(dir, shot));
    const capture = new CallbackCaptureSource(async () => ({ png, bounds }));

    const slots: string[] = [];
    let matches = 0;
    for (const region of regions) {
      const crop = await capture.captureRegion(region, bounds);
      const { best, second, names } = nearest(await dHash(crop), index);
      const isMatch = best <= ACCEPT && second - best >= MARGIN;
      if (isMatch) {
        matches++;
        const key = label(names);
        const s = seen.get(key) ?? { count: 0, dMin: 65, dMax: 0 };
        s.count++;
        s.dMin = Math.min(s.dMin, best);
        s.dMax = Math.max(s.dMax, best);
        seen.set(key, s);
        slots.push(`${label(names)}=${best}`);
      } else {
        emptyBest.push(best);
        slots.push(verbose ? `.(${best})` : '.');
      }
    }
    if (matches > 0) framesWithMatch++;
    if (matches > 0 || verbose) {
      console.log(`${shot.padEnd(22)} [${slots.join(' ')}]`);
    }
  }

  console.log(`\n${framesWithMatch}/${shots.length} frames read at least one picked augment`);
  if (seen.size > 0) {
    console.log('augments seen (slot-frames, distance range):');
    for (const [name, s] of [...seen.entries()].sort((a, b) => b[1].count - a[1].count)) {
      console.log(`  ${name.padEnd(40)} x${String(s.count).padStart(4)}  d=${s.dMin}..${s.dMax}`);
    }
  }
  if (emptyBest.length > 0) {
    const min = Math.min(...emptyBest);
    const near = emptyBest.filter((d) => d <= ACCEPT).length;
    console.log(
      `non-matching slots: ${emptyBest.length} (best-distance min ${min}; ` +
        `${near} within ACCEPT but rejected by MARGIN)`,
    );
  }
}

void main();
