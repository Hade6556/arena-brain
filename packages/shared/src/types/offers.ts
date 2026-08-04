import type { AugmentRarity } from './catalogs.js';

/** What the OCR pipeline detected on screen. */

export type OfferKind =
  | 'augment'
  | 'legendary-anvil'
  | 'prismatic-anvil'
  | 'stat-anvil'
  | 'crafting'
  | 'unknown';

export interface OfferSlot {
  slot: number;
  rawText: string;
  /** catalog id (augment or item) when fuzzy match accepted */
  matchedId?: number;
  matchedName?: string;
  /** blended text+icon score 0..1 */
  confidence: number;
}

export interface DetectedOffer {
  kind: OfferKind;
  rarity?: AugmentRarity;
  slots: OfferSlot[];
  /** consecutive agreeing frames (>=2 before OfferDetected fires) */
  frames: number;
  firstSeenAt: number;
}

/** Fractional screen region relative to the game window. */
export interface RegionFrac {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface RegionPreset {
  name: string;
  aspect: string; // "16:9"
  /** e.g. augmentName: [r0, r1, r2], anvilName: [r0, r1, r2], shopProbe: [r] */
  regions: Record<string, RegionFrac[]>;
}

export interface WindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}
