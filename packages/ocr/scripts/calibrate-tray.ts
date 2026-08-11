/**
 * Auto-calibrates the HUD augment-tray cell grid (regions.ts `augmentTray`)
 * against real 1920x1080 captures by dHash-matching candidate cell crops to
 * asset-derived icon hashes (the index that build-icon-hashes.ts ships to
 * data/snapshots/augment-icon-hashes.json).
 *
 * The tray is a fixed 3-column x 2-row grid of ~36px tiles bottom-left of the
 * ability bar. Picked augments fill the top row left to right, then the
 * bottom row; unfilled slots show a faint placeholder glyph (or stay dark).
 * Brightness-profile measurement (session 20260804-095528, shot-1411559) put
 * tile borders at x=567/602/608/643 and y=994/1029 — 36px tiles on a 41px
 * pitch — and this sweep refines the icon draw area inside those tiles.
 *
 * Every hash below is the real sharp-based dHash — the exact function the
 * runtime reader uses. (An earlier box-filter approximation diverged from
 * sharp's lanczos resample by 10+ Hamming bits and mis-ranked geometries.)
 *
 *   phase 1  anchor sweep — dense (x, y, size) grid over slot r0c0, which is
 *            filled in every LATE frame; score = sum over frames of the best
 *            distance to ANY icon hash (capped, so one odd frame cannot
 *            dominate).
 *   phase 2  pitch sweep — anchor fixed, scored on slots r0c1/r0c2. Row pitch
 *            is taken equal to column pitch (the tile-border profile shows a
 *            square 41px pitch; row 2 holds only placeholders in the corpus,
 *            so it cannot be calibrated by matching).
 *   phase 3  cell-height sweep — the tray overlays 1-3 star pips on the
 *            bottom of every picked tile and the champion portrait's gold
 *            flare clips the bottom-right of column 2, so hashing the top
 *            fraction of the tile (and the same fraction of each asset) can
 *            separate better than the full tile. Scored as worst filled-cell
 *            distance vs empty-cell noise floor, using the per-frame filled
 *            counts recorded below (visually verified).
 *   report   per-frame per-cell matches + distance histograms at the winning
 *            config, an EARLY all-placeholder sanity check (must match
 *            NOTHING), and the shipped-index consistency check.
 *
 * If even the best config cannot bring asset hashes within Hamming 20 of real
 * tray crops, the winning-geometry crops are saved to test/fixtures/tray/ and
 * the script exits nonzero reporting that capture-derived reference hashing
 * is needed instead — it never fakes success.
 *
 * Usage: tsx scripts/calibrate-tray.ts [--save-fixtures]
 *   --save-fixtures also writes curated winner-config cell crops into
 *   test/fixtures/tray/ (the e2e fixture set).
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { dHash, hamming } from '../src/iconHash.js';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const REC_ROOT =
  process.env['ARENA_RECORDINGS_DIR'] ??
  path.join(process.env['USERPROFILE'] ?? process.env['HOME'] ?? '.', 'Documents', 'ArenaBrain', 'recordings');
const ICON_DIR = path.join(ROOT, 'data', 'raw', 'icons', 'augments');
const INDEX_FILE = path.join(ROOT, 'data', 'snapshots', 'augment-icon-hashes.json');
const FIXTURE_DIR = fileURLToPath(new URL('../test/fixtures/tray/', import.meta.url));

/**
 * Late frames with picked augments; `filled` = how many top-row slots hold a
 * pick (visually verified against the capture). Slots fill in reading order.
 */
const LATE_FRAMES: Array<{ session: string; shot: number; filled: number }> = [
  { session: '20260804-095528', shot: 300440, filled: 1 },
  { session: '20260804-095528', shot: 1199437, filled: 2 },
  { session: '20260804-095528', shot: 1368717, filled: 3 },
  { session: '20260804-095528', shot: 1411559, filled: 3 },
  { session: '20260804-113248', shot: 337100, filled: 1 },
  { session: '20260804-113248', shot: 720548, filled: 2 },
  { session: '20260804-113248', shot: 1019719, filled: 3 },
  { session: '20260804-122509', shot: 299861, filled: 1 },
  { session: '20260804-122509', shot: 733205, filled: 3 },
  { session: '20260804-122509', shot: 837273, filled: 3 },
  { session: '20260804-122509', shot: 862684, filled: 3 },
];

/** Frames where the tray shows ONLY placeholder slots (no picks yet). */
const EARLY_FRAMES: Array<{ session: string; shot: number }> = [
  { session: '20260804-095528', shot: 108563 },
  { session: '20260804-113248', shot: 164488 },
  { session: '20260804-113248', shot: 179729 },
];

const FRAME_W = 1920;
const FRAME_H = 1080;
const COLS = 3;
const ROWS = 2;

/** Flatten background for the transparent assets (build-icon-hashes.ts). */
const FLATTEN_BG = '#0a1214';

/** Pre-cropped window around the tray; all cell crops come from this. */
const WIN = { left: 540, top: 975, width: 200, height: 105 };

/** Sweep ranges (inclusive, screen px). */
const ANCHOR = {
  x: { from: 562, to: 576 },
  y: { from: 990, to: 1000 },
  size: { from: 30, to: 38 },
};
const PITCH = { from: 38, to: 44 };
/** Candidate top fractions of the tile hashed (phase 3). */
const H_FRACS = [1.0, 0.85, 0.8, 0.75];

/** Per-frame distance cap while sweeping, so noise frames cannot dominate. */
const SWEEP_CAP = 20;
/** Hamming budget for a cell to count as a match in the report. */
const ACCEPT = 12;
/** If no filled cell gets under this, asset hashing failed. */
const FAIL_DIST = 20;

interface Frame {
  session: string;
  shot: number;
}

interface UniqueHash {
  hash: string;
  names: string[];
}

function shotPath(f: Frame): string {
  return path.join(REC_ROOT, f.session, `shot-${f.shot}.png`);
}

function frameLabel(f: Frame): string {
  return `${f.session}/shot-${f.shot}`;
}

/** Cell top-left corners in reading order r0c0..r1c2. */
function cellOrigins(x0: number, y0: number, pitch: number): Array<{ left: number; top: number; row: number; col: number }> {
  const out = [];
  for (let row = 0; row < ROWS; row++) {
    for (let col = 0; col < COLS; col++) {
      out.push({ left: x0 + col * pitch, top: y0 + row * pitch, row, col });
    }
  }
  return out;
}

/** Decode the tray window once; cell crops then decode a 200x105 PNG, not 1080p. */
async function loadWindow(f: Frame): Promise<Buffer> {
  return sharp(readFileSync(shotPath(f))).extract(WIN).png().toBuffer();
}

async function cellHash(win: Buffer, left: number, top: number, w: number, h: number): Promise<string> {
  const crop = await sharp(win)
    .extract({ left: left - WIN.left, top: top - WIN.top, width: w, height: h })
    .png()
    .toBuffer();
  return dHash(crop);
}

/** Build in-memory asset hashes for a given top fraction, grouped by hash. */
async function buildAssetHashes(hFrac: number): Promise<UniqueHash[]> {
  const files = readdirSync(ICON_DIR).filter((f) => f.endsWith('.png'));
  const byHash = new Map<string, string[]>();
  for (const f of files) {
    const file = path.join(ICON_DIR, f);
    const meta = await sharp(file).metadata();
    const w = meta.width ?? 64;
    const h = meta.height ?? 64;
    const flat = await sharp(file)
      .flatten({ background: FLATTEN_BG })
      .extract({ left: 0, top: 0, width: w, height: Math.round(h * hFrac) })
      .png()
      .toBuffer();
    const hash = await dHash(flat);
    const names = byHash.get(hash) ?? [];
    names.push(f.replace(/\.png$/, ''));
    byHash.set(hash, names);
  }
  return [...byHash.entries()].map(([hash, names]) => ({ hash, names }));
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

function histogram(values: number[]): string {
  if (values.length === 0) return '(none)';
  const buckets = new Map<string, number>();
  for (const v of values) {
    const lo = Math.floor(v / 4) * 4;
    buckets.set(`${lo}-${lo + 3}`, (buckets.get(`${lo}-${lo + 3}`) ?? 0) + 1);
  }
  return [...buckets.entries()]
    .sort((a, b) => Number(a[0].split('-')[0]) - Number(b[0].split('-')[0]))
    .map(([k, n]) => `${k}:${n}`)
    .join('  ');
}

async function main(): Promise<void> {
  const saveFixtures = process.argv.includes('--save-fixtures');

  const lateWins = await Promise.all(LATE_FRAMES.map((f) => loadWindow(f)));
  const earlyWins = await Promise.all(EARLY_FRAMES.map((f) => loadWindow(f)));

  const fullIndex = await buildAssetHashes(1.0);
  console.log(`assets: ${fullIndex.reduce((n, e) => n + e.names.length, 0)} icons, ${fullIndex.length} unique full-tile hashes`);

  // ---- Phase 1: anchor sweep on slot r0c0 (filled in every late frame) ----
  console.log(
    `phase 1: anchor sweep x=${ANCHOR.x.from}..${ANCHOR.x.to} y=${ANCHOR.y.from}..${ANCHOR.y.to} ` +
      `size=${ANCHOR.size.from}..${ANCHOR.size.to} over ${LATE_FRAMES.length} frames ...`,
  );
  const anchors: Array<{ x: number; y: number; size: number; score: number }> = [];
  for (let size = ANCHOR.size.from; size <= ANCHOR.size.to; size++) {
    for (let x = ANCHOR.x.from; x <= ANCHOR.x.to; x++) {
      for (let y = ANCHOR.y.from; y <= ANCHOR.y.to; y++) {
        let score = 0;
        for (const win of lateWins) {
          score += Math.min(SWEEP_CAP, nearest(await cellHash(win, x, y, size, size), fullIndex).best);
        }
        anchors.push({ x, y, size, score });
      }
    }
  }
  anchors.sort((a, b) => a.score - b.score);
  const anchor = anchors[0];
  if (anchor === undefined) throw new Error('anchor sweep produced nothing');
  console.log('  top anchors (score = capped distance sum, lower is better):');
  for (const a of anchors.slice(0, 5)) console.log(`    x=${a.x} y=${a.y} size=${a.size} score=${a.score}`);

  // ---- Phase 2: column pitch on slots r0c1 / r0c2 (where filled) ----
  let bestPitch = { pitch: 0, score: Number.POSITIVE_INFINITY };
  for (let pitch = PITCH.from; pitch <= PITCH.to; pitch++) {
    let score = 0;
    for (const [i, f] of LATE_FRAMES.entries()) {
      const win = lateWins[i];
      if (win === undefined) continue;
      for (const col of [1, 2]) {
        if (col >= f.filled) continue;
        const h = await cellHash(win, anchor.x + col * pitch, anchor.y, anchor.size, anchor.size);
        score += Math.min(SWEEP_CAP, nearest(h, fullIndex).best);
      }
    }
    console.log(`phase 2: pitch=${pitch} score=${score}`);
    if (score < bestPitch.score) bestPitch = { pitch, score };
  }
  const pitch = bestPitch.pitch;

  // ---- Phase 3: cell-height fraction (star pips / portrait flare band) ----
  let winnerFrac = { hFrac: 1.0, sep: Number.NEGATIVE_INFINITY, maxFilled: 0, emptyMin: 0 };
  for (const hFrac of H_FRACS) {
    const index = hFrac === 1.0 ? fullIndex : await buildAssetHashes(hFrac);
    const cellH = Math.round(anchor.size * hFrac);
    let maxFilled = 0;
    let emptyMin = 99;
    for (const [i, f] of LATE_FRAMES.entries()) {
      const win = lateWins[i];
      if (win === undefined) continue;
      for (const [slot, o] of cellOrigins(anchor.x, anchor.y, pitch).entries()) {
        const { best } = nearest(await cellHash(win, o.left, o.top, anchor.size, cellH), index);
        if (slot < f.filled) maxFilled = Math.max(maxFilled, best);
        else emptyMin = Math.min(emptyMin, best);
      }
    }
    for (const win of earlyWins) {
      for (const o of cellOrigins(anchor.x, anchor.y, pitch)) {
        emptyMin = Math.min(emptyMin, nearest(await cellHash(win, o.left, o.top, anchor.size, cellH), index).best);
      }
    }
    const sep = emptyMin - maxFilled;
    console.log(`phase 3: hFrac=${hFrac} cell=${anchor.size}x${cellH} maxFilled=${maxFilled} emptyMin=${emptyMin} separation=${sep}`);
    if (sep > winnerFrac.sep) winnerFrac = { hFrac, sep, maxFilled, emptyMin };
  }

  const cellW = anchor.size;
  const cellH = Math.round(anchor.size * winnerFrac.hFrac);
  console.log(
    `\nWINNER: x0=${anchor.x} y0=${anchor.y} pitch=${pitch} cell=${cellW}x${cellH} ` +
      `(tile size ${anchor.size}, top fraction ${winnerFrac.hFrac}; row pitch = column pitch, see header)`,
  );

  // ---- Report at winning config ----
  const index = winnerFrac.hFrac === 1.0 ? fullIndex : await buildAssetHashes(winnerFrac.hFrac);
  const origins = cellOrigins(anchor.x, anchor.y, pitch);
  const filledDists: number[] = [];
  const emptyDists: number[] = [];
  for (const [i, f] of LATE_FRAMES.entries()) {
    const win = lateWins[i];
    if (win === undefined) continue;
    console.log(`\n  ${frameLabel(f)} (${f.filled} picked)`);
    for (const [slot, o] of origins.entries()) {
      const { best, second, names } = nearest(await cellHash(win, o.left, o.top, cellW, cellH), index);
      (slot < f.filled ? filledDists : emptyDists).push(best);
      const state = slot < f.filled ? 'filled' : 'empty ';
      const tag = best <= ACCEPT ? names.join('|') : '(no match)';
      console.log(`    r${o.row}c${o.col} ${state}: d=${String(best).padStart(2)} margin=${second - best}  ${tag}`);
    }
  }
  const filledHits = filledDists.filter((d) => d <= ACCEPT).length;
  console.log(`\nfilled cells matched (d<=${ACCEPT}): ${filledHits}/${filledDists.length}`);
  console.log(`filled distance histogram: ${histogram(filledDists)}`);
  console.log(`empty  distance histogram: ${histogram(emptyDists)}`);

  // ---- Early-frame sanity ----
  const earlyDists: number[] = [];
  for (const win of earlyWins) {
    for (const o of origins) {
      earlyDists.push(nearest(await cellHash(win, o.left, o.top, cellW, cellH), index).best);
    }
  }
  const earlyHits = earlyDists.filter((d) => d <= ACCEPT).length;
  console.log(
    `\nearly-frame sanity: ${earlyHits}/${earlyDists.length} placeholder cells match (want 0); ` +
      `min distance ${Math.min(...earlyDists)}; histogram ${histogram(earlyDists)}`,
  );

  console.log(
    `\nthreshold data: filled d in [${Math.min(...filledDists)}, ${Math.max(...filledDists)}]; ` +
      `noise floor: late empty min=${Math.min(...emptyDists)}, early min=${Math.min(...earlyDists)}`,
  );

  // ---- Shipped-index consistency ----
  try {
    const shipped = JSON.parse(readFileSync(INDEX_FILE, 'utf8')) as {
      background: string;
      assetTopFraction: number;
      entries: Array<{ hash: string }>;
    };
    const shippedSet = new Set(shipped.entries.map((e) => e.hash));
    const memSet = new Set(index.map((e) => e.hash));
    const same =
      shipped.background === FLATTEN_BG &&
      shipped.assetTopFraction === winnerFrac.hFrac &&
      shippedSet.size === memSet.size &&
      [...memSet].every((h) => shippedSet.has(h));
    console.log(
      same
        ? '\nshipped augment-icon-hashes.json matches the winning config'
        : '\nWARNING: shipped augment-icon-hashes.json does NOT match the winning config — ' +
            're-run build-icon-hashes.ts with these constants',
    );
  } catch {
    console.log('\nWARNING: could not read shipped augment-icon-hashes.json');
  }

  // ---- Fixtures / failure fallback ----
  const failed = filledDists.length === 0 || Math.min(...filledDists) > FAIL_DIST;
  if (failed || saveFixtures) {
    mkdirSync(FIXTURE_DIR, { recursive: true });
    const picks: Array<{ frame: Frame; slots: number[] }> = [
      { frame: { session: '20260804-113248', shot: 1019719 }, slots: [0, 1, 2, 3, 5] },
      { frame: { session: '20260804-095528', shot: 108563 }, slots: [0] },
    ];
    for (const p of picks) {
      const win = await loadWindow(p.frame);
      for (const slot of p.slots) {
        const o = origins[slot];
        if (o === undefined) continue;
        const crop = await sharp(win)
          .extract({ left: o.left - WIN.left, top: o.top - WIN.top, width: cellW, height: cellH })
          .png()
          .toBuffer();
        const name = `${p.frame.session}-shot-${p.frame.shot}-r${o.row}c${o.col}.png`;
        writeFileSync(path.join(FIXTURE_DIR, name), crop);
        console.log(`saved fixture ${name}`);
      }
    }
  }
  if (failed) {
    console.error(
      '\nFAILED: even the best config cannot bring asset-derived hashes within ' +
        `Hamming ${FAIL_DIST} of real tray crops. Winning-geometry crops were saved to ` +
        'test/fixtures/tray/ — build capture-derived reference hashes from those instead.',
    );
    process.exit(1);
  }

  // ---- Region fractions for regions.ts / data/regions/16x9.json ----
  const fracs = origins.map((o) => ({
    x: Number((o.left / FRAME_W).toFixed(4)),
    y: Number((o.top / FRAME_H).toFixed(4)),
    w: Number((cellW / FRAME_W).toFixed(4)),
    h: Number((cellH / FRAME_H).toFixed(4)),
  }));
  console.log('\naugmentTray RegionFrac[] (reading order r0c0..r1c2):');
  console.log(JSON.stringify(fracs, null, 2));
}

void main();
