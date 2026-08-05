import type { RawFrame, RegionPreset } from '@arena-brain/shared';
import { dHashRaw, hamming } from './iconHash.js';
import { cropRaw } from './rawImage.js';

/*
 * HUD augment-tray reader: the picked-augment icons live in a small fixed
 * grid bottom-left of the ability bar for the whole match. Each cell is
 * cropped from the probe loop's EXISTING frame (zero extra capture), dHashed,
 * and matched against the precomputed asset-hash index.
 *
 * CDragon reuses icon artwork across augments (42 duplicate groups in the
 * 16.15 catalog), so a hash identifies an ARTWORK GROUP, not always a single
 * augment — cells therefore report the full id group and the margin is
 * measured against the nearest DISTINCT hash (identical-hash siblings are
 * the same match, not competition).
 *
 * Thresholds from the calibration corpus (11 filled + 3 empty frames, then a
 * 469-frame full-session sweep): filled cells match at d<=12 (one
 * flare-clipped column flickers to 13-15), the empty/placeholder floor sits
 * at d>=18 with zero false matches. ACCEPT 12 / distinct-MARGIN 2 never
 * false-fired; accumulation across reads (the tracker only ever ADDS
 * resolutions) absorbs the flicker rather than loosening toward the floor.
 */

export interface IconHashEntry {
  id: number;
  hash: string;
}

export interface TrayCellRead {
  cell: number;
  /** artwork group of the best match — the owned augment is ONE of these */
  ids: number[];
  distance: number;
  /** distance gap to the nearest DISTINCT hash */
  margin: number;
}

export interface TrayRead {
  /** one entry per accepted cell: the artwork-group of ids it may be */
  ownedGroups: number[][];
  cells: TrayCellRead[];
}

export const TRAY_ACCEPT_DIST = 12;
export const TRAY_MARGIN = 2;

export interface TrayReadOptions {
  acceptDist?: number;
  margin?: number;
}

export async function readTray(
  frame: RawFrame,
  preset: RegionPreset,
  entries: IconHashEntry[],
  opts?: TrayReadOptions,
): Promise<TrayRead | null> {
  const cells = preset.regions['augmentTray'] ?? [];
  if (cells.length === 0 || entries.length === 0) return null;
  const acceptDist = opts?.acceptDist ?? TRAY_ACCEPT_DIST;
  const margin = opts?.margin ?? TRAY_MARGIN;

  const reads: TrayCellRead[] = [];
  const ownedGroups: number[][] = [];
  const seenGroups = new Set<string>();

  for (let i = 0; i < cells.length; i++) {
    const region = cells[i];
    if (region === undefined) continue;
    try {
      const hash = await dHashRaw(cropRaw(frame, region));
      let bestHash: string | null = null;
      let best = Number.POSITIVE_INFINITY;
      let secondDistinct = Number.POSITIVE_INFINITY;
      for (const entry of entries) {
        const d = hamming(hash, entry.hash);
        if (d < best) {
          if (bestHash !== null && entry.hash !== bestHash) secondDistinct = best;
          best = d;
          bestHash = entry.hash;
        } else if (entry.hash !== bestHash && d < secondDistinct) {
          secondDistinct = d;
        }
      }
      const cellMargin = secondDistinct - best;
      const accepted = bestHash !== null && best <= acceptDist && cellMargin >= margin;
      const group = accepted
        ? entries.filter((e) => e.hash === bestHash).map((e) => e.id)
        : [];
      reads.push({ cell: i, ids: group, distance: best, margin: cellMargin });
      if (accepted && group.length > 0) {
        const key = [...group].sort((a, b) => a - b).join(',');
        if (!seenGroups.has(key)) {
          seenGroups.add(key);
          ownedGroups.push(group);
        }
      }
    } catch {
      // one unreadable cell must not kill the read
      reads.push({ cell: i, ids: [], distance: Number.POSITIVE_INFINITY, margin: 0 });
    }
  }
  return { ownedGroups, cells: reads };
}
