import { readFileSync } from 'node:fs';
import type { RegionFrac, RegionPreset } from '@arena-brain/shared';

// CALIBRATED against real 1920x1080 borderless captures (data/regions/16x9.json
// carries the same numbers and the full derivation):
//   augment    -> recordings/20260804-085141/shot-29436.png
//                 "Fallen Aegis" / "Light 'em Up!" / "Goredrink"
//   stat anvil -> recordings/20260804-055957/shot-1319896.png
//                 "Two Random Shards" / "Armor Shard" / "Magic Resist Shard"
//
// Rects are TOP-LEFT anchored (capture/nodeScreenshotsSource.ts). Card name text
// occupies y=423..442px, so the box spans 418..448px and stops short of the tag
// pills ("Utility", "Stat Anvil", ...) that begin at ~450px. The previous y=0.4
// started at the text mid-line and swallowed those pills, so OCR returned
// "Utility Resilience" rather than the augment name.
//
// Augment and anvil offers share ONE three-card layout at identical coordinates.
// The previous anvilName y=0.52 sampled blank card interior and could never match.
// Name centers: x = 604 / 959 / 1313 px (pitch 354.5px).
export const DEFAULT_16X9_PRESET: RegionPreset = {
  name: '16x9',
  aspect: '16:9',
  regions: {
    augmentName: [
      { x: 0.2443, y: 0.387, w: 0.1406, h: 0.028 },
      { x: 0.4292, y: 0.387, w: 0.1406, h: 0.028 },
      { x: 0.6136, y: 0.387, w: 0.1406, h: 0.028 },
    ],
    anvilName: [
      { x: 0.2443, y: 0.387, w: 0.1406, h: 0.028 },
      { x: 0.4292, y: 0.387, w: 0.1406, h: 0.028 },
      { x: 0.6136, y: 0.387, w: 0.1406, h: 0.028 },
    ],
    // Offer-probe rects (see probe.ts for the thresholds and the field data):
    // cardFrame = the silver top edge of each card (280x6px strips at
    // x=470/824/1178, y=184); cardInterior = flat card body below the
    // description, above the reroll button (90x50px at x=560/914/1268, y=585).
    // Same card geometry (centers 604/959/1313, pitch 354.5px) as the name
    // rects — recalibrating one recalibrates all.
    cardFrame: [
      { x: 0.2448, y: 0.1704, w: 0.1458, h: 0.0056 },
      { x: 0.4292, y: 0.1704, w: 0.1458, h: 0.0056 },
      { x: 0.6135, y: 0.1704, w: 0.1458, h: 0.0056 },
    ],
    cardInterior: [
      { x: 0.2917, y: 0.5417, w: 0.0469, h: 0.0463 },
      { x: 0.476, y: 0.5417, w: 0.0469, h: 0.0463 },
      { x: 0.6604, y: 0.5417, w: 0.0469, h: 0.0463 },
    ],
    // The HUD's fixed top-center "ROUND N" banner — the authoritative round
    // source. Calibrated against 5 real captures across two sessions: this
    // rect (with the scanner's +0.002-height retry) reads R1/R8/R11/R12.
    // The narrow x span excludes the round-track icons flanking the text.
    // Read via preprocessBanner (upscale, NO threshold) — binarization
    // mangles the small gold digits.
    roundBanner: [{ x: 0.435, y: 0.0, w: 0.13, h: 0.03 }],
    // The HUD augment tray: 3x2 grid of picked-augment tiles bottom-left of
    // the ability bar; slots fill top row left-to-right, then bottom row.
    // Auto-calibrated by scripts/calibrate-tray.ts (dHash-matching real tray
    // crops against data/snapshots/augment-icon-hashes.json) over
    //   recordings/20260804-095528 shots 300440/1199437/1368717/1411559,
    //   recordings/20260804-113248 shots 337100/720548/1019719,
    //   recordings/20260804-122509 shots 299861/733205/837273/862684,
    // with empty-tray sanity frames 095528/108563 + 113248/164488+179729.
    // Winning geometry: 34px tiles at x=568/609/650, y=995/1036 (41px pitch).
    // Each rect is the TOP 80% of its tile (34x27px): the bottom band holds
    // the 1-3 star pips overlaid on every pick (and, in column 2, the
    // champion portrait's gold flare) — the icon-hash index crops assets to
    // the same top fraction, so crop and reference stay in registration.
    augmentTray: [
      { x: 0.2958, y: 0.9213, w: 0.0177, h: 0.025 },
      { x: 0.3172, y: 0.9213, w: 0.0177, h: 0.025 },
      { x: 0.3385, y: 0.9213, w: 0.0177, h: 0.025 },
      { x: 0.2958, y: 0.9593, w: 0.0177, h: 0.025 },
      { x: 0.3172, y: 0.9593, w: 0.0177, h: 0.025 },
      { x: 0.3385, y: 0.9593, w: 0.0177, h: 0.025 },
    ],
  },
};

function isRegionFrac(v: unknown): v is RegionFrac {
  if (typeof v !== 'object' || v === null) return false;
  const r = v as Record<string, unknown>;
  return (['x', 'y', 'w', 'h'] as const).every(
    (k) => typeof r[k] === 'number' && Number.isFinite(r[k]),
  );
}

export function loadRegionPreset(filePath: string): RegionPreset | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const p = parsed as Record<string, unknown>;
  if (typeof p.name !== 'string' || typeof p.aspect !== 'string') return null;
  if (typeof p.regions !== 'object' || p.regions === null || Array.isArray(p.regions)) {
    return null;
  }

  const regions: Record<string, RegionFrac[]> = {};
  for (const [key, val] of Object.entries(p.regions as Record<string, unknown>)) {
    if (!Array.isArray(val) || !val.every(isRegionFrac)) return null;
    regions[key] = val.map((r) => ({ x: r.x, y: r.y, w: r.w, h: r.h }));
  }
  return { name: p.name, aspect: p.aspect, regions };
}
