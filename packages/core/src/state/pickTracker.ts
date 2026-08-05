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
 * Match-scoped pick memory. Three resolution mechanisms, descending certainty:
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
/** Item adds / stat deltas this long after (or before) a clear still belong to it. */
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
  unknownSlotCount: number;
  resolvedId?: number;
  resolvedName?: string;
  resolvedVia: PickResolution;
  certainty: number;
  engineTopId?: number;
  engineTopName?: string;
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

  /**
   * New game: drop everything. Without this, game 2 inherits game 1's picks —
   * and stale elimination sets would silently "resolve" against the new
   * game's offers.
   */
  reset(): void {
    this.#seq = 0;
    this.#records = [];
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
   * Snapshots the pre-pick baseline, merges a re-shown identical offer, and
   * runs the elimination pass. Returns true when any record narrowed/resolved.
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

    // Re-shown identical offer (combat timeout without a pick, probe blip):
    // the SAME logical choice is back — drop the stale record; the eventual
    // trusted clear re-records it with the then-current round. Must run
    // before elimination or the offer would erase its own candidates.
    const latest = this.#latestUnresolvedAugment();
    if (latest !== undefined && sameIdSet(latest.candidates, ids)) {
      this.#records = this.#records.filter((r) => r.seq !== latest.seq);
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

    // Double-clear churn: identical set again within the window → refresh.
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
      return false;
    }

    const record: TrackedPick = {
      seq: this.#seq++,
      kind: offer.kind,
      round: info.round,
      roundConfidence: info.roundConfidence,
      candidates: ids,
      unknownSlotCount: unknownSlots(offer),
      resolvedVia: 'unresolved',
      certainty: 0,
      ...(info.engineTop !== undefined
        ? { engineTopId: info.engineTop.id, engineTopName: info.engineTop.name }
        : {}),
      recordedAt: now,
    };
    record.certainty = this.#unresolvedCertainty(record);
    this.#records.push(record);

    if (offer.kind === 'augment') return true;

    if (offer.kind === 'stat-anvil') {
      this.#awaitingSeq = record.seq;
      this.#awaitingUntil = now + RESOLUTION_WINDOW_MS;
      return true;
    }

    // Item-shaped offers: the buy may already be visible (click precedes the
    // probe-hysteresis clear by ~1s), else wait for the next few ticks.
    const add = this.#recentItemAdds.find(
      (a) => now - a.at <= RESOLUTION_WINDOW_MS && ids.has(a.itemId),
    );
    if (add !== undefined) {
      this.#resolve(record, add.itemId, ids.get(add.itemId)!, 'inventory', CERTAINTY_INVENTORY);
    } else {
      this.#awaitingSeq = record.seq;
      this.#awaitingUntil = now + RESOLUTION_WINDOW_MS;
    }
    return true;
  }

  /**
   * Every poll tick, from the raw feed (not the store's gated change event).
   * Detects item additions and settles pending stat/inventory waits.
   */
  observeGameState(gs: GameState): boolean {
    const now = this.#clock.now();
    const items = myItemIds(gs);
    let changed = false;

    if (this.#lastItems !== null && !sameMultiset(items, this.#lastItems)) {
      const remaining = [...this.#lastItems];
      for (const id of items) {
        const idx = remaining.indexOf(id);
        if (idx >= 0) remaining.splice(idx, 1);
        else this.#recentItemAdds.push({ itemId: id, at: now });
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
        const add = this.#recentItemAdds.find((a) => awaiting.candidates.has(a.itemId));
        if (add !== undefined) {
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
   * Layer 2: the HUD augment tray was read — `ownedIds` are augments the
   * player certainly owns. Attribute each unexplained owned id to the single
   * unresolved record that can explain it; iterate to a fixpoint because one
   * attribution can disambiguate the next.
   */
  observeTray(ownedIds: number[]): boolean {
    let changed = false;
    for (let pass = 0; pass < 4; pass++) {
      const attributed = new Set(
        this.#records
          .filter((r) => r.resolvedId !== undefined)
          .map((r) => r.resolvedId!),
      );
      let progressed = false;
      for (const owned of ownedIds) {
        if (attributed.has(owned)) continue;
        const holders = this.#records.filter(
          (r) =>
            r.kind === 'augment' &&
            r.resolvedVia === 'unresolved' &&
            r.candidates.has(owned),
        );
        if (holders.length !== 1) continue;
        const record = holders[0]!;
        this.#resolve(record, owned, record.candidates.get(owned)!, 'tray', CERTAINTY_TRAY);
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
      recordedAt: record.recordedAt,
    };
  }
}
