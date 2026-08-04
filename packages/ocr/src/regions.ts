import { readFileSync } from 'node:fs';
import type { RegionFrac, RegionPreset } from '@arena-brain/shared';

// PLACEHOLDER fractions pending real-screenshot calibration
// (calibration:save IPC overwrites these via loadRegionPreset presets).
export const DEFAULT_16X9_PRESET: RegionPreset = {
  name: '16x9',
  aspect: '16:9',
  regions: {
    augmentName: [
      { x: 0.245, y: 0.4, w: 0.13, h: 0.035 },
      { x: 0.435, y: 0.4, w: 0.13, h: 0.035 },
      { x: 0.625, y: 0.4, w: 0.13, h: 0.035 },
    ],
    anvilName: [
      { x: 0.245, y: 0.52, w: 0.13, h: 0.035 },
      { x: 0.435, y: 0.52, w: 0.13, h: 0.035 },
      { x: 0.625, y: 0.52, w: 0.13, h: 0.035 },
    ],
    shopProbe: [{ x: 0.46, y: 0.88, w: 0.08, h: 0.03 }],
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
