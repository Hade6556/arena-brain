import type { RoundConfidence } from './gameState.js';
import type { OfferKind } from './offers.js';

/*
 * Match-scoped pick memory: what the player actually took from each offer.
 * Items resolve exactly (inventory diff), stat shards via championStats
 * deltas, augments via elimination (a picked augment is never re-offered)
 * and/or the HUD tray hash. Policy-safe by construction: ids, names, rounds
 * and an internal certainty — nothing win-rate-shaped, and none of it enters
 * the renderer view-model schema.
 */

export type PickResolution = 'inventory' | 'elimination' | 'stats' | 'tray' | 'unresolved';

export interface PickCandidate {
  /** augment/item/shard catalog id (shards live in the private 9_000_000+ range) */
  id: number;
  /** matchedName at scan time — display-safe */
  name: string;
}

export interface PickRecord {
  /** monotonic per match; stable key so later resolutions update the same record */
  seq: number;
  kind: OfferKind;
  round: number | null;
  roundConfidence: RoundConfidence;
  /** current (possibly narrowed) candidate set; matched slots only */
  candidates: PickCandidate[];
  /** slots whose OCR never matched the catalog — the pick may hide here */
  unknownSlotCount: number;
  resolvedId?: number;
  resolvedName?: string;
  resolvedVia: PickResolution;
  /**
   * inventory 1.0 / tray 1.0 / elimination 0.9 / stats 0.85; unresolved sets
   * carry 1/(candidates + unknownSlots). Elimination never claims 1.0 — an
   * OCR misread inside a candidate set can eliminate the wrong survivor.
   */
  certainty: number;
  /** the engine's #1 recommendation when the offer cleared — did they take it? */
  engineTopId?: number;
  engineTopName?: string;
  /** raw OCR text of every slot at clear time — offline label-checking */
  rawTexts?: string[];
  recordedAt: number;
}

export interface PickHistory {
  /** chronological, frozen copies */
  picks: PickRecord[];
}

/** Session-recorder JSONL body (endpoint /arenabrain/pick). */
export interface PickReplayEvent {
  record: PickRecord;
  /** raw OCR text of every slot at clear time — offline label-checking */
  rawTexts: string[];
  /**
   * True when this seq was retracted (the reappearing-offer merge decided the
   * earlier record was a false clear). Offline consumers take the latest
   * event per seq; a tombstone means "drop this seq entirely".
   */
  removed?: boolean;
}
