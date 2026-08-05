import type {
  Clock,
  DetectedOffer,
  GameState,
  PickCandidate,
  PickHistory,
  PickRecord,
  PickResolution,
  RoundConfidence,
} from '@arena-brain/shared';

/*
 * Match-scoped pick memory. Resolution mechanisms, descending certainty:
 *   inventory diff (items, 1.0) — the added itemId is in the candidate set
 *   tray hash     (augments, 1.0) — the HUD augment tray literally shows it
 *   elimination   (augments, 0.9) — a picked augment is never re-offered, so
 *                 re-offered candidates are struck from earlier sets; capped
 *                 below 1.0 because an OCR misread inside a set can eliminate
 *                 the wrong survivor
 *   stat deltas   (shards, 0.85) — championStats moved by exactly one shard
 *                 signature while items and level held still
 * Everything else stays an honest unresolved candidate set at 1/(N+unknown).
 *
 * Deliberately NOT an EventEmitter: observers return true when history
 * materially changed and the orchestrator re-runs the engine on true —
 * synchronous, pull-based, trivially testable (RoundTracker's shape).
 */

const CERTAINTY_INVENTORY = 1.0;
const CERTAINTY_TRAY = 1.0;
const CERTAINTY_ELIMINATION = 0.9;
const CERTAINTY_STATS = 0.85;
/** Item adds / stat deltas this close to a clear (either side) belong to it. */
const RESOLUTION_WINDOW_MS = 10_000;
/** Item additions remembered this long (probe hysteresis lags the actual click ~1s). */
const ITEM_ADD_MEMORY_MS = 15_000;
/** A re-clear of the identical offer within this window updates, not duplicates. */
const CLEAR_DEDUPE_MS = 60_000;

interface ShardSignature {
  shardId: number;
  keys: string[];
}

/**
 * championStats keys verified against real Live Client payloads. A signature
 * matches when the set of MOVED monitored keys equals its key set exactly —
 * multi-stat shards (Unbreakable, Might) are therefore never confused with
 * their single-stat components, and any extra movement (augment stat effect
 * in the same window) fails set-equality and stays unresolved.
 * Two Random Shards / Shardholder Value deliberately absent: their deltas
 * fit no single signature, and unresolved is the honest answer.
 */
const SHARD_SIGNATURES: ShardSignature[] = [
  { shardId: 9_000_009, keys: ['armor', 'magicResist'] }, // Unbreakable
  { shardId: 9_000_008, keys: ['attackDamage', 'abilityPower'] }, // Might
  { shardId: 9_000_004, keys: ['armor'] },
  { shardId: 9_000_005, keys: ['magicResist'] },
  { shardId: 9_000_001, keys: ['attackDamage'] },
  { shardId: 9_000_002, keys: ['abilityPower'] },
  { shardId: 9_000_003, keys: ['attackSpeed'] },
  { shardId: 9_000_006, keys: ['maxHealth'] },
  { shardId: 9_000_007, keys: ['moveSpeed'] },
  { shardId: 9_000_013, keys: ['critChance'] },
  { shardId: 9_000_012, keys: ['physicalLethality'] },
  { shardId: 9_000_011, keys: ['magicPenetrationFlat'] },
];

const STAT_EPSILON: Record<string, number> = {
  attackSpeed: 0.02,
  critChance: 0.01,
};
const DEFAULT_EPSILON = 1;
const MONITORED_KEYS = [...new Set(SHARD_SIGNATURES.flatMap((s) => s.keys))];

interface TrackedPick {
  seq: number;
  kind: DetectedOffer['kind'];
  round: number | null;
  roundConfidence: RoundConfidence;
  candidates: Map<number, string>;
  /**
   * The candidate set AS CLEARED, before elimination narrowed it. The
   * reappearing-offer merge compares against this: a re-shown (possibly
   * partially re-read) offer is a subset of the original triple, while a
   * genuinely new offer virtually always carries at least one fresh id.
   */
  originalIds: Set<number>;
  unknownSlotCount: number;
  resolvedId?: number;
  resolvedName?: string;
  resolvedVia: PickResolution;
  certainty: number;
  engineTopId?: number;
  engineTopName?: string;
  rawTexts: string[];
  recordedAt: number;
}

interface ClearInfo {
  trusted: boolean;
  round: number | null;
  roundConfidence: RoundConfidence;
  engineTop?: { id: number; name: string };
}

function myItemIds(gs: GameState): number[] {
  return (gs.me?.items ?? [])
    .flatMap((it) => Array.from({ length: Math.max(1, it.count) }, () => it.itemId))
    .sort((a, b) => a - b);
}

function sameMultiset(a: number[], b: number[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function candidateIds(offer: DetectedOffer): Map<number, string> {
  const out = new Map<number, string>();
  for (const slot of offer.slots) {
    if (slot.matchedId !== undefined) {
      out.set(slot.matchedId, slot.matchedName ?? slot.rawText);
    }
  }
  return out;
}

function unknownSlots(offer: DetectedOffer): number {
  return offer.slots.filter((s) => s.matchedId === undefined).length;
}

function sameIdSet(a: Map<number, string>, b: Map<number, string>): boolean {
  if (a.size !== b.size) return false;
  for (const id of a.keys()) if (!b.has(id)) return false;
  return true;
}

export class PickTracker {
  readonly #clock: Clock;
  #seq = 0;
  #records: TrackedPick[] = [];
  /** Records deleted by the reappearing-offer merge — tombstones for the JSONL. */
  #removed: PickRecord[] = [];

  // Baseline at the moment the (last) offer was published — the pick lands
  // BEFORE the probe-hysteresis clear signal, so deltas measure from here.
  #statsAtPublish: Record<string, number> | null = null;
  #itemsAtPublish: number[] | null = null;
  #levelAtPublish: number | null = null;

  // Own previous-tick memory: the store's change event drops stats-only ticks
  // (meaningfulDiff must keep ignoring float stats), so this class diffs its
  // own history off the raw per-poll feed instead.
  #lastItems: number[] | null = null;
  #recentItemAdds: Array<{ itemId: number; at: number }> = [];

  // At most one record awaits post-clear resolution at a time.
  #awaitingSeq: number | null = null;
  #awaitingUntil = Number.NEGATIVE_INFINITY;

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  get history(): PickHistory {
    return {
      picks: this.#records.map((r) => this.#freeze(r)),
    };
  }

  /** Records retracted since the last call (reappearing-offer merges). */
  drainRemoved(): PickRecord[] {
    const out = this.#removed;
    this.#removed = [];
    return out;
  }

  /**
   * New game: drop everything. Without this, game 2 inherits game 1's picks —
   * and stale elimination sets would silently "resolve" against the new
   * game's offers.
   */
  reset(): void {
    this.#seq = 0;
    this.#records = [];
    this.#removed = [];
    this.#statsAtPublish = null;
    this.#itemsAtPublish = null;
    this.#levelAtPublish = null;
    this.#lastItems = null;
    this.#recentItemAdds = [];
    this.#awaitingSeq = null;
    this.#awaitingUntil = Number.NEGATIVE_INFINITY;
  }

  /**
   * A new/changed offer is on screen (key change in the orchestrator).
   * Snapshots the pre-pick baseline, merges a re-shown offer, and runs the
   * elimination pass. Returns true when any record narrowed/resolved/merged.
   */
  observeOfferPublished(offer: DetectedOffer, gs: GameState | null): boolean {
    if (gs !== null) {
      this.#statsAtPublish = { ...(gs.activePlayer?.championStats ?? {}) };
      this.#itemsAtPublish = myItemIds(gs);
      this.#levelAtPublish = gs.me?.level ?? null;
    }
    // A newly published offer supersedes any pending post-clear wait.
    this.#awaitingSeq = null;

    const ids = candidateIds(offer);
    if (offer.kind !== 'augment' || ids.size === 0) return false;

    // Re-shown offer (combat timeout without a pick, probe blip): the SAME
    // logical choice is back — drop the stale record; the eventual trusted
    // clear re-records it with the then-current round. SUBSET of the
    // original triple, not exact equality: a partial 2/3 re-read of the same
    // on-screen offer must merge too, or it would strike the blip record's
    // own candidates and fabricate a phantom "pick" at 0.9. A genuinely new
    // offer virtually always contains a fresh id (pool of ~200), and
    // err-toward-merge is the safe direction — it drops a record instead of
    // inventing a pick. Must run before elimination.
    const latest = this.#latestUnresolvedAugment();
    if (latest !== undefined && [...ids.keys()].every((id) => latest.originalIds.has(id))) {
      this.#records = this.#records.filter((r) => r.seq !== latest.seq);
      this.#removed.push(this.#freeze(latest));
      return true;
    }

    // Elimination: whatever is offered now cannot have been picked earlier.
    let changed = false;
    for (const record of this.#records) {
      if (record.kind !== 'augment' || record.resolvedVia !== 'unresolved') continue;
      let struck = false;
      for (const id of ids.keys()) {
        if (record.candidates.delete(id)) struck = true;
      }
      if (!struck) continue;
      changed = true;
      if (record.candidates.size === 1 && record.unknownSlotCount === 0) {
        const survivor = [...record.candidates.entries()][0]!;
        this.#resolve(record, survivor[0], survivor[1], 'elimination', CERTAINTY_ELIMINATION);
      } else {
        record.certainty = this.#unresolvedCertainty(record);
      }
    }
    return changed;
  }

  /**
   * The player acted on this offer (probe-hysteresis clear or game-over
   * flush). Untrusted clears (phase-exit artifacts, OCR teardown) must not
   * reach here; the flag is a defensive double gate.
   */
  observeOfferCleared(offer: DetectedOffer, info: ClearInfo): boolean {
    if (!info.trusted) return false;
    const now = this.#clock.now();
    const ids = candidateIds(offer);
    if (ids.size === 0) return false;

    // Double-clear churn: identical set again within the window → refresh the
    // record AND re-arm resolution — the first clear may have been a blip
    // that consumed the awaiting slot; without re-arming, the REAL pick's
    // inventory add / stat delta would never settle this record.
    const last = this.#records[this.#records.length - 1];
    if (
      last !== undefined &&
      last.kind === offer.kind &&
      now - last.recordedAt < CLEAR_DEDUPE_MS &&
      sameIdSet(last.candidates, ids) &&
      last.resolvedVia === 'unresolved'
    ) {
      last.recordedAt = now;
      last.round = info.round;
      last.roundConfidence = info.roundConfidence;
      this.#armResolution(last, now);
      return false;
    }

    const record: TrackedPick = {
      seq: this.#seq++,
      kind: offer.kind,
      round: info.round,
      roundConfidence: info.roundConfidence,
      candidates: ids,
      originalIds: new Set(ids.keys()),
      unknownSlotCount: unknownSlots(offer),
      resolvedVia: 'unresolved',
      certainty: 0,
      ...(info.engineTop !== undefined
        ? { engineTopId: info.engineTop.id, engineTopName: info.engineTop.name }
        : {}),
      rawTexts: offer.slots.map((s) => s.rawText),
      recordedAt: now,
    };
    record.certainty = this.#unresolvedCertainty(record);
    this.#records.push(record);
    if (offer.kind !== 'augment') this.#armResolution(record, now);
    return true;
  }

  /** Try immediate inventory resolution, else arm the post-clear wait. */
  #armResolution(record: TrackedPick, now: number): void {
    if (record.kind === 'augment') return;
    if (record.kind === 'stat-anvil') {
      this.#awaitingSeq = record.seq;
      this.#awaitingUntil = now + RESOLUTION_WINDOW_MS;
      return;
    }
    // Item-shaped offers: the buy may already be visible (click precedes the
    // probe-hysteresis clear by ~1s), else wait for the next few ticks.
    const idx = this.#recentItemAdds.findIndex(
      (a) => now - a.at <= RESOLUTION_WINDOW_MS && record.candidates.has(a.itemId),
    );
    if (idx >= 0) {
      const add = this.#recentItemAdds[idx]!;
      // consume the add: one purchase resolves at most one record
      this.#recentItemAdds.splice(idx, 1);
      this.#resolve(
        record,
        add.itemId,
        record.candidates.get(add.itemId)!,
        'inventory',
        CERTAINTY_INVENTORY,
      );
    } else {
      this.#awaitingSeq = record.seq;
      this.#awaitingUntil = now + RESOLUTION_WINDOW_MS;
    }
  }

  /**
   * Every poll tick, from the raw feed (not the store's gated change event).
   * Detects item additions AND removals (an undone buy must not resolve a
   * later offer) and settles pending stat/inventory waits.
   */
  observeGameState(gs: GameState): boolean {
    const now = this.#clock.now();
    const items = myItemIds(gs);
    let changed = false;

    if (this.#lastItems !== null && !sameMultiset(items, this.#lastItems)) {
      const removed = [...this.#lastItems];
      for (const id of items) {
        const idx = removed.indexOf(id);
        if (idx >= 0) removed.splice(idx, 1);
        else this.#recentItemAdds.push({ itemId: id, at: now });
      }
      // Removals (undo/sell): a pending add for a vanished item is stale
      // evidence — drop one pending add per removed instance.
      for (const id of removed) {
        const idx = this.#recentItemAdds.findIndex((a) => a.itemId === id);
        if (idx >= 0) this.#recentItemAdds.splice(idx, 1);
      }
    }
    this.#lastItems = items;
    this.#recentItemAdds = this.#recentItemAdds.filter(
      (a) => now - a.at <= ITEM_ADD_MEMORY_MS,
    );

    const awaiting = this.#awaitingRecord(now);
    if (awaiting !== undefined) {
      if (awaiting.kind === 'stat-anvil') {
        changed = this.#tryStatsResolution(awaiting, gs) || changed;
      } else {
        // symmetric window: the add must sit within RESOLUTION_WINDOW_MS of
        // the clear on EITHER side (the memory buffer outlives the window)
        const idx = this.#recentItemAdds.findIndex(
          (a) =>
            awaiting.candidates.has(a.itemId) &&
            Math.abs(a.at - awaiting.recordedAt) <= RESOLUTION_WINDOW_MS,
        );
        if (idx >= 0) {
          const add = this.#recentItemAdds[idx]!;
          this.#recentItemAdds.splice(idx, 1);
          this.#resolve(
            awaiting,
            add.itemId,
            awaiting.candidates.get(add.itemId)!,
            'inventory',
            CERTAINTY_INVENTORY,
          );
          this.#awaitingSeq = null;
          changed = true;
        }
      }
    }
    return changed;
  }

  /**
   * Layer 2: the HUD augment tray was read. CDragon reuses icon artwork, so
   * each entry is an ARTWORK GROUP — the player certainly owns ONE augment
   * per group, identity ambiguous within it. A group resolves a record only
   * when exactly one (record, candidate) pairing can explain it; iterate to
   * a fixpoint because one attribution can disambiguate the next.
   */
  observeTray(ownedGroups: number[][]): boolean {
    let changed = false;
    for (let pass = 0; pass < 4; pass++) {
      const attributed = new Set(
        this.#records
          .filter((r) => r.resolvedId !== undefined)
          .map((r) => r.resolvedId!),
      );
      let progressed = false;
      for (const group of ownedGroups) {
        if (group.some((id) => attributed.has(id))) continue;
        const pairs: Array<{ record: TrackedPick; id: number }> = [];
        for (const record of this.#records) {
          if (record.kind !== 'augment' || record.resolvedVia !== 'unresolved') continue;
          for (const id of group) {
            if (record.candidates.has(id)) pairs.push({ record, id });
          }
        }
        if (pairs.length !== 1) continue;
        const { record, id } = pairs[0]!;
        this.#resolve(record, id, record.candidates.get(id)!, 'tray', CERTAINTY_TRAY);
        progressed = true;
        changed = true;
      }
      if (!progressed) break;
    }
    return changed;
  }

  #tryStatsResolution(record: TrackedPick, gs: GameState): boolean {
    const base = this.#statsAtPublish;
    if (base === null) return false;
    // Confound guards: an item buy or level-up in the window also moves stats.
    if (this.#levelAtPublish !== null && (gs.me?.level ?? null) !== this.#levelAtPublish) {
      this.#awaitingSeq = null;
      return false;
    }
    if (this.#itemsAtPublish !== null && !sameMultiset(myItemIds(gs), this.#itemsAtPublish)) {
      this.#awaitingSeq = null;
      return false;
    }
    const stats = gs.activePlayer?.championStats ?? {};
    const moved = MONITORED_KEYS.filter((key) => {
      const before = base[key];
      const after = stats[key];
      if (typeof before !== 'number' || typeof after !== 'number') return false;
      return after - before > (STAT_EPSILON[key] ?? DEFAULT_EPSILON);
    });
    if (moved.length === 0) return false;

    const movedSet = new Set(moved);
    const signature = SHARD_SIGNATURES.find(
      (s) => s.keys.length === movedSet.size && s.keys.every((k) => movedSet.has(k)),
    );
    if (signature === undefined || !record.candidates.has(signature.shardId)) {
      // moved but unexplained (multi-effect shard, simultaneous augment
      // effect): prefer honest unresolved over a wrong answer
      this.#awaitingSeq = null;
      return false;
    }
    this.#resolve(
      record,
      signature.shardId,
      record.candidates.get(signature.shardId)!,
      'stats',
      CERTAINTY_STATS,
    );
    this.#awaitingSeq = null;
    return true;
  }

  #awaitingRecord(now: number): TrackedPick | undefined {
    if (this.#awaitingSeq === null) return undefined;
    if (now > this.#awaitingUntil) {
      this.#awaitingSeq = null;
      return undefined;
    }
    return this.#records.find((r) => r.seq === this.#awaitingSeq);
  }

  #latestUnresolvedAugment(): TrackedPick | undefined {
    for (let i = this.#records.length - 1; i >= 0; i--) {
      const r = this.#records[i]!;
      if (r.kind === 'augment' && r.resolvedVia === 'unresolved') return r;
    }
    return undefined;
  }

  #unresolvedCertainty(record: TrackedPick): number {
    const options = record.candidates.size + record.unknownSlotCount;
    return options > 0 ? 1 / options : 0;
  }

  #resolve(
    record: TrackedPick,
    id: number,
    name: string,
    via: PickResolution,
    certainty: number,
  ): void {
    record.resolvedId = id;
    record.resolvedName = name;
    record.resolvedVia = via;
    record.certainty = certainty;
  }

  #freeze(record: TrackedPick): PickRecord {
    const candidates: PickCandidate[] = [...record.candidates.entries()].map(([id, name]) => ({
      id,
      name,
    }));
    return {
      seq: record.seq,
      kind: record.kind,
      round: record.round,
      roundConfidence: record.roundConfidence,
      candidates,
      unknownSlotCount: record.unknownSlotCount,
      ...(record.resolvedId !== undefined
        ? { resolvedId: record.resolvedId, resolvedName: record.resolvedName! }
        : {}),
      resolvedVia: record.resolvedVia,
      certainty: record.certainty,
      ...(record.engineTopId !== undefined
        ? { engineTopId: record.engineTopId, engineTopName: record.engineTopName! }
        : {}),
      rawTexts: [...record.rawTexts],
      recordedAt: record.recordedAt,
    };
  }
}
