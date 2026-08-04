import type { RawFrame, RegionPreset } from '@arena-brain/shared';
import { cropRaw, grayStats } from './rawImage.js';
import type { GrayStats } from './rawImage.js';

/*
 * Offer-UI pixel probe: decides in ~1ms of buffer math whether the three-card
 * anvil layout is on screen, so the expensive OCR pass only runs on frames
 * that actually show an offer and the scan loop can tick fast (probe cost is
 * one full-frame grab + six tiny crops).
 *
 * Signature measured against the recordings corpus (9 sessions, 2026-08-04)
 * and validated 13/13 against labeled frames, covering BOTH card variants:
 *   - opaque cards  (augment offers): frame strips mean 225-249 sd<=8,
 *     interiors mean 15-21 sd<=1.5
 *   - translucent cards (stat anvil, arena bleeding through, e.g.
 *     20260804-055957/shot-758117.png): frame strips mean ~173-184 sd 26-29,
 *     interiors mean 23-29 sd<=5.7
 * Negatives: combat frames vary wildly; a pure-black loading screen passes
 * the interior test (mean 26 sd 0) and is rejected only by the frame strips —
 * the frame-strip quorum is load-bearing, not belt-and-braces.
 *
 * Quorums tolerate our own always-on-top advice panel, which overlaps card
 * 3's frame strip and interior in every recorded positive frame:
 * >=2/3 interiors AND >=1/3 frame strips.
 */

export const PROBE_INTERIOR_MAX_MEAN = 45;
export const PROBE_INTERIOR_MAX_SD = 10;
export const PROBE_FRAME_MIN_MEAN = 150;
export const PROBE_FRAME_MAX_SD = 35;
export const PROBE_MIN_INTERIORS_OK = 2;
export const PROBE_MIN_FRAMES_OK = 1;

export interface ProbeResult {
  visible: boolean;
  interiors: GrayStats[];
  frameStrips: GrayStats[];
}

export function interiorOk(s: GrayStats): boolean {
  return s.mean < PROBE_INTERIOR_MAX_MEAN && s.sd < PROBE_INTERIOR_MAX_SD;
}

export function frameStripOk(s: GrayStats): boolean {
  return s.mean > PROBE_FRAME_MIN_MEAN && s.sd < PROBE_FRAME_MAX_SD;
}

export function probeOffer(frame: RawFrame, preset: RegionPreset): ProbeResult {
  const interiorRegions = preset.regions['cardInterior'] ?? [];
  const frameRegions = preset.regions['cardFrame'] ?? [];

  const interiors = interiorRegions.map((r) => grayStats(cropRaw(frame, r)));
  const frameStrips = frameRegions.map((r) => grayStats(cropRaw(frame, r)));

  // A preset without probe regions can never report visible; the orchestrator's
  // fallback scan cadence covers that case rather than going blind.
  const visible =
    interiors.filter(interiorOk).length >= PROBE_MIN_INTERIORS_OK &&
    frameStrips.filter(frameStripOk).length >= PROBE_MIN_FRAMES_OK;

  return { visible, interiors, frameStrips };
}
