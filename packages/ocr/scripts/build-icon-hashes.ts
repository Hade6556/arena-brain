/**
 * Builds data/snapshots/augment-icon-hashes.json — the dHash index used to
 * identify picked augments in the HUD augment tray (bottom-left of the ability
 * bar; regions.ts `augmentTray`).
 *
 * Input icons come from `fetch-static --icons` (data/raw/icons/augments/
 * <apiName>.png, 64x64 RGBA). The assets are white glyphs on TRANSPARENT
 * background; dHash's removeAlpha DROPS alpha without compositing, which would
 * hash every icon as a near-white square. So each icon is first flattened onto
 * a dark, tray-like background. The in-game tray composites the same glyph
 * (rarity-tinted: cream/gold/pink) over a near-black tile, and dHash works on
 * grayscale gradients, so tint survives but the flatten background matters.
 *
 * Each flattened icon is then cropped to its TOP 80% before hashing
 * (ASSET_TOP_FRACTION), and the augmentTray region rects cover the same top
 * 80% of the tray tile — both sides are fill-resized to the same 9x8 grid, so
 * correspondence is preserved. The bottom band is dropped deliberately: the
 * tray overlays 1-3 star pips on the bottom of every picked tile, and the
 * champion portrait's gold flare clips the bottom-right of the third column.
 * Cropping both out moved the worst true-match distance from 17 to 15 and the
 * empty-cell noise floor from 17 to 18 (see calibrate-tray.ts).
 *
 * TRAY_FLATTEN_BG was tuned with scripts/calibrate-tray.ts against real
 * 1080p captures (sampled filled-tile interiors read #050e0b..#0a1211; flat
 * dark backgrounds in that range all beat a real-tile composite).
 *
 * Usage: tsx scripts/build-icon-hashes.ts [--bg '#rrggbb']
 *   --bg overrides the flatten background (calibration experiments only —
 *   the shipped index must use the default).
 */
import { readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { dHash } from '../src/iconHash.js';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const ICON_DIR = path.join(ROOT, 'data', 'raw', 'icons', 'augments');
const AUGMENTS_JSON = path.join(ROOT, 'data', 'snapshots', 'augments.json');
const PATCH_FILE = path.join(ROOT, 'data', 'raw', 'PATCH');
const OUT_FILE = path.join(ROOT, 'data', 'snapshots', 'augment-icon-hashes.json');

/** Dark tray-like background the transparent icons are flattened onto. */
export const TRAY_FLATTEN_BG = '#0a1214';
/** Top fraction of the icon that is hashed (star-pip / flare band dropped). */
export const ASSET_TOP_FRACTION = 0.8;

export interface IconHashEntry {
  id: number;
  apiName: string;
  hash: string;
}

export interface IconHashIndex {
  version: 1;
  patch: string;
  /** Flatten background the hashes were built with (provenance). */
  background: string;
  /** Top fraction of each icon hashed; augmentTray rects match it. */
  assetTopFraction: number;
  entries: IconHashEntry[];
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  let bg = TRAY_FLATTEN_BG;
  const bgIdx = argv.indexOf('--bg');
  if (bgIdx !== -1) {
    const value = argv[bgIdx + 1];
    if (value === undefined || !/^#[0-9a-fA-F]{6}$/.test(value)) {
      throw new Error(`--bg expects '#rrggbb', got ${JSON.stringify(value)}`);
    }
    bg = value;
  }

  const augments = JSON.parse(await readFile(AUGMENTS_JSON, 'utf8')) as Array<{
    id: number;
    apiName: string;
  }>;
  const patch = (await readFile(PATCH_FILE, 'utf8')).trim();
  const available = new Set(await readdir(ICON_DIR));

  const entries: IconHashEntry[] = [];
  let missing = 0;
  // Deterministic output: ordered by id.
  for (const a of [...augments].sort((x, y) => x.id - y.id)) {
    const file = `${a.apiName}.png`;
    if (!available.has(file)) {
      missing++;
      console.warn(`[build-icon-hashes] no icon for ${a.apiName} (id ${a.id}) — run fetch-static --icons`);
      continue;
    }
    const iconPath = path.join(ICON_DIR, file);
    const meta = await sharp(iconPath).metadata();
    const w = meta.width ?? 64;
    const h = meta.height ?? 64;
    const flat = await sharp(iconPath)
      .flatten({ background: bg })
      .extract({ left: 0, top: 0, width: w, height: Math.round(h * ASSET_TOP_FRACTION) })
      .png()
      .toBuffer();
    entries.push({ id: a.id, apiName: a.apiName, hash: await dHash(flat) });
  }

  const index: IconHashIndex = {
    version: 1,
    patch,
    background: bg,
    assetTopFraction: ASSET_TOP_FRACTION,
    entries,
  };
  await writeFile(OUT_FILE, `${JSON.stringify(index, null, 2)}\n`, 'utf8');
  console.log(
    `[build-icon-hashes] wrote ${entries.length} hashes (patch ${patch}, bg ${bg}, ` +
      `topFraction ${ASSET_TOP_FRACTION}, ${missing} missing) -> ${OUT_FILE}`,
  );
}

void main();
