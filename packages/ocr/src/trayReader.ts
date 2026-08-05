import type { RawFrame, RegionPreset } from '@arena-brain/shared';
import { dHashRaw, hamming } from './iconHash.js';
import { cropRaw } from './rawImage.js';

/*
 * HUD augment-tray reader: the picked-augment icons live in a small fixed
 * grid bottom-left of the ability bar for the whole match. Each cell is
 * cropped from the probe loop's EXISTING frame (zero extra capture), dHashed,
 * and matched against the precomputed asset-hash index — an authoritative
 * "you own these augments" read that resolves pick candidate sets exactly.
 *
 * Dual threshold like the fuzzy-text matcher: a cell only counts when its
 * best match is close (ACCEPT) AND clearly beats the runner-up (MARGIN).
 * Empty cells and cooldown-obscured icons land far outside ACCEPT and read
 * as null — a miss, never a wrong augment.
 */

export interface IconHashEntry {
  id: number;
  hash: string;
}

export interface TrayCellRead {
  cell: number;
  /** matched augment id, or null when the cell is empty/unreadable */
  id: number | null;
  distance: number;
  margin: number;
}

export interface TrayRead {
  ownedIds: number[];
  cells: TrayCellRead[];
}

export const TRAY_ACCEPT_DIST = 12;
export const TRAY_MARGIN = 4;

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
  const ownedIds: number[] = [];
  for (let i = 0; i < cells.length; i++) {
    const region = cells[i];
    if (region === undefined) continue;
    try {
      const hash = await dHashRaw(cropRaw(frame, region));
      let bestId: number | null = null;
      let best = Number.POSITIVE_INFINITY;
      let second = Number.POSITIVE_INFINITY;
      for (const entry of entries) {
        const d = hamming(hash, entry.hash);
        if (d < best) {
          second = best;
          best = d;
          bestId = entry.id;
        } else if (d < second) {
          second = d;
        }
      }
      const cellMargin = second - best;
      const accepted = bestId !== null && best <= acceptDist && cellMargin >= margin;
      reads.push({
        cell: i,
        id: accepted ? bestId : null,
        distance: best,
        margin: cellMargin,
      });
      if (accepted && bestId !== null && !ownedIds.includes(bestId)) ownedIds.push(bestId);
    } catch {
      // one unreadable cell must not kill the read
      reads.push({ cell: i, id: null, distance: Number.POSITIVE_INFINITY, margin: 0 });
    }
  }
  return { ownedIds, cells: reads };
}
