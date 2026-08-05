import { describe, expect, it } from 'vitest';
import type { DetectedOffer, GameState, OfferKind, PlayerItemState } from '@arena-brain/shared';
import { PickTracker } from '../../src/state/pickTracker.js';
import { mkClock, mkPlayer, mkState } from './helpers.js';

type SlotSpec = number | { id?: number; name?: string; raw?: string };

function mkOffer(kind: OfferKind, slots: SlotSpec[]): DetectedOffer {
  return {
    kind,
    slots: slots.map((s, i) => {
      const spec = typeof s === 'number' ? { id: s } : s;
      return {
        slot: i,
        rawText: spec.raw ?? spec.name ?? `raw-${String(spec.id ?? i)}`,
        ...(spec.id !== undefined
          ? { matchedId: spec.id, matchedName: spec.name ?? `Pick ${spec.id}` }
          : {}),
        confidence: 0.9,
      };
    }),
    frames: 1,
    firstSeenAt: 0,
  };
}

function mkGs(opts: {
  items?: PlayerItemState[];
  stats?: Record<string, number>;
  level?: number;
} = {}): GameState {
  const me = mkPlayer({ isSelf: true, items: opts.items ?? [], level: opts.level ?? 5 });
  return mkState({
    players: [me],
    activePlayer: {
      riotId: 'Player#TAG',
      level: opts.level ?? 5,
      currentGold: 1000,
      championStats: opts.stats ?? {},
    },
  });
}

const item = (itemId: number, slot = 0): PlayerItemState => ({ itemId, slot, count: 1, price: 0 });

const TRUSTED = { trusted: true, round: 4, roundConfidence: 'high' as const };

describe('PickTracker: recording', () => {
  it('records a trusted augment clear with round and candidates', () => {
    const tracker = new PickTracker(mkClock());
    expect(tracker.observeOfferCleared(mkOffer('augment', [1, 2, 3]), TRUSTED)).toBe(true);
    const [pick] = tracker.history.picks;
    expect(pick).toMatchObject({
      kind: 'augment',
      round: 4,
      roundConfidence: 'high',
      resolvedVia: 'unresolved',
      unknownSlotCount: 0,
    });
    expect(pick!.candidates.map((c) => c.id).sort()).toEqual([1, 2, 3]);
    expect(pick!.certainty).toBeCloseTo(1 / 3);
  });

  it('ignores untrusted clears entirely', () => {
    const tracker = new PickTracker(mkClock());
    expect(
      tracker.observeOfferCleared(mkOffer('augment', [1, 2, 3]), { ...TRUSTED, trusted: false }),
    ).toBe(false);
    expect(tracker.history.picks).toHaveLength(0);
  });

  it('dedupes a double-clear of the identical set within the window', () => {
    const clock = mkClock();
    const tracker = new PickTracker(clock);
    tracker.observeOfferCleared(mkOffer('augment', [1, 2, 3]), TRUSTED);
    clock.advance(5_000);
    tracker.observeOfferCleared(mkOffer('augment', [1, 2, 3]), { ...TRUSTED, round: 7 });
    expect(tracker.history.picks).toHaveLength(1);
    expect(tracker.history.picks[0]!.round).toBe(7);
  });

  it('records the engine top pick when provided', () => {
    const tracker = new PickTracker(mkClock());
    tracker.observeOfferCleared(mkOffer('augment', [1, 2, 3]), {
      ...TRUSTED,
      engineTop: { id: 2, name: 'Pick 2' },
    });
    expect(tracker.history.picks[0]).toMatchObject({ engineTopId: 2, engineTopName: 'Pick 2' });
  });
});

describe('PickTracker: elimination', () => {
  it('narrows earlier sets and resolves at 0.9 when one candidate survives', () => {
    const tracker = new PickTracker(mkClock());
    tracker.observeOfferCleared(mkOffer('augment', [1, 2, 3]), TRUSTED);
    expect(tracker.observeOfferPublished(mkOffer('augment', [2, 4, 5]), mkGs())).toBe(true);
    expect(tracker.history.picks[0]!.candidates.map((c) => c.id).sort()).toEqual([1, 3]);

    expect(tracker.observeOfferPublished(mkOffer('augment', [3, 6, 7]), mkGs())).toBe(true);
    const pick = tracker.history.picks[0]!;
    expect(pick).toMatchObject({ resolvedId: 1, resolvedVia: 'elimination' });
    expect(pick.certainty).toBe(0.9);
  });

  it('never eliminates stat-anvil records — shards legally repeat', () => {
    const tracker = new PickTracker(mkClock());
    tracker.observeOfferCleared(mkOffer('stat-anvil', [9_000_004, 9_000_005, 9_000_006]), TRUSTED);
    tracker.observeOfferPublished(mkOffer('augment', [1, 2, 3]), mkGs());
    // an augment offer never strikes shard candidates; a stat-anvil REPUBLISH
    // must not either (that path only merges/eliminates augment kinds)
    tracker.observeOfferCleared(mkOffer('stat-anvil', [9_000_004, 9_000_007, 9_000_008]), {
      ...TRUSTED,
      round: 6,
    });
    const first = tracker.history.picks.find((p) => p.round === 4)!;
    expect(first.candidates).toHaveLength(3);
    expect(first.resolvedVia).toBe('unresolved');
  });

  it('a set with unknown slots narrows but never resolves via elimination', () => {
    const tracker = new PickTracker(mkClock());
    tracker.observeOfferCleared(mkOffer('augment', [1, 2, { raw: 'garbled' }]), TRUSTED);
    tracker.observeOfferPublished(mkOffer('augment', [2, 4, 5]), mkGs());
    const pick = tracker.history.picks[0]!;
    expect(pick.candidates.map((c) => c.id)).toEqual([1]);
    expect(pick.resolvedVia).toBe('unresolved');
    // one candidate + one unknown slot = a coin flip, honestly reported
    expect(pick.certainty).toBeCloseTo(0.5);
  });

  it('merges a re-shown identical offer instead of self-eliminating', () => {
    const clock = mkClock();
    const tracker = new PickTracker(clock);
    tracker.observeOfferCleared(mkOffer('augment', [1, 2, 3]), TRUSTED);
    clock.advance(90_000);
    // combat timeout without a pick: the same triple comes back next shop
    tracker.observeOfferPublished(mkOffer('augment', [1, 2, 3]), mkGs());
    expect(tracker.history.picks).toHaveLength(0);
    tracker.observeOfferCleared(mkOffer('augment', [1, 2, 3]), { ...TRUSTED, round: 7 });
    expect(tracker.history.picks).toHaveLength(1);
    expect(tracker.history.picks[0]!.round).toBe(7);
  });
});

describe('PickTracker: inventory resolution', () => {
  it('resolves an item pick from an add seen BEFORE the clear', () => {
    const clock = mkClock();
    const tracker = new PickTracker(clock);
    tracker.observeOfferPublished(mkOffer('legendary-anvil', [100, 200, 300]), mkGs());
    tracker.observeGameState(mkGs({ items: [] }));
    clock.advance(1_000);
    tracker.observeGameState(mkGs({ items: [item(200)] }));
    clock.advance(1_000);
    tracker.observeOfferCleared(mkOffer('legendary-anvil', [100, 200, 300]), TRUSTED);
    expect(tracker.history.picks[0]).toMatchObject({
      resolvedId: 200,
      resolvedVia: 'inventory',
      certainty: 1,
    });
  });

  it('resolves an item pick from an add arriving AFTER the clear', () => {
    const clock = mkClock();
    const tracker = new PickTracker(clock);
    tracker.observeGameState(mkGs({ items: [] }));
    tracker.observeOfferCleared(mkOffer('legendary-anvil', [100, 200, 300]), TRUSTED);
    clock.advance(2_000);
    expect(tracker.observeGameState(mkGs({ items: [item(300)] }))).toBe(true);
    expect(tracker.history.picks[0]).toMatchObject({ resolvedId: 300, resolvedVia: 'inventory' });
  });

  it('an add outside the candidate set resolves nothing', () => {
    const clock = mkClock();
    const tracker = new PickTracker(clock);
    tracker.observeGameState(mkGs({ items: [] }));
    tracker.observeOfferCleared(mkOffer('legendary-anvil', [100, 200, 300]), TRUSTED);
    clock.advance(2_000);
    tracker.observeGameState(mkGs({ items: [item(999)] }));
    expect(tracker.history.picks[0]!.resolvedVia).toBe('unresolved');
  });

  it('expires the wait after the resolution window', () => {
    const clock = mkClock();
    const tracker = new PickTracker(clock);
    tracker.observeGameState(mkGs({ items: [] }));
    tracker.observeOfferCleared(mkOffer('legendary-anvil', [100, 200, 300]), TRUSTED);
    clock.advance(11_000);
    tracker.observeGameState(mkGs({ items: [item(200)] }));
    expect(tracker.history.picks[0]!.resolvedVia).toBe('unresolved');
  });
});

describe('PickTracker: shard stat-delta resolution', () => {
  const shardOffer = mkOffer('stat-anvil', [
    { id: 9_000_004, name: 'Armor Shard' },
    { id: 9_000_005, name: 'Magic Resist Shard' },
    { id: 9_000_009, name: 'Unbreakable Shard' },
  ]);

  it('armor-only delta resolves Armor Shard at 0.85', () => {
    const clock = mkClock();
    const tracker = new PickTracker(clock);
    tracker.observeOfferPublished(shardOffer, mkGs({ stats: { armor: 80, magicResist: 50 } }));
    tracker.observeGameState(mkGs({ stats: { armor: 80, magicResist: 50 } }));
    tracker.observeOfferCleared(shardOffer, TRUSTED);
    clock.advance(2_000);
    expect(
      tracker.observeGameState(mkGs({ stats: { armor: 92, magicResist: 50 } })),
    ).toBe(true);
    expect(tracker.history.picks[0]).toMatchObject({
      resolvedId: 9_000_004,
      resolvedVia: 'stats',
      certainty: 0.85,
    });
  });

  it('armor+mr delta resolves Unbreakable, not Armor', () => {
    const clock = mkClock();
    const tracker = new PickTracker(clock);
    tracker.observeOfferPublished(shardOffer, mkGs({ stats: { armor: 80, magicResist: 50 } }));
    tracker.observeOfferCleared(shardOffer, TRUSTED);
    clock.advance(2_000);
    tracker.observeGameState(mkGs({ stats: { armor: 92, magicResist: 62 } }));
    expect(tracker.history.picks[0]!.resolvedId).toBe(9_000_009);
  });

  it('an item bought in the window confounds — stays unresolved', () => {
    const clock = mkClock();
    const tracker = new PickTracker(clock);
    tracker.observeOfferPublished(shardOffer, mkGs({ stats: { armor: 80 } }));
    tracker.observeOfferCleared(shardOffer, TRUSTED);
    clock.advance(2_000);
    tracker.observeGameState(mkGs({ stats: { armor: 150 }, items: [item(3068)] }));
    expect(tracker.history.picks[0]!.resolvedVia).toBe('unresolved');
  });

  it('a level-up in the window confounds — stays unresolved', () => {
    const clock = mkClock();
    const tracker = new PickTracker(clock);
    tracker.observeOfferPublished(shardOffer, mkGs({ stats: { armor: 80 }, level: 5 }));
    tracker.observeOfferCleared(shardOffer, TRUSTED);
    clock.advance(2_000);
    tracker.observeGameState(mkGs({ stats: { armor: 95 }, level: 6 }));
    expect(tracker.history.picks[0]!.resolvedVia).toBe('unresolved');
  });

  it('a delta matching no exact signature stays unresolved', () => {
    const clock = mkClock();
    const tracker = new PickTracker(clock);
    tracker.observeOfferPublished(shardOffer, mkGs({ stats: { armor: 80, attackDamage: 60 } }));
    tracker.observeOfferCleared(shardOffer, TRUSTED);
    clock.advance(2_000);
    // armor + AD moved together: fits no signature key-set exactly
    tracker.observeGameState(mkGs({ stats: { armor: 92, attackDamage: 75 } }));
    expect(tracker.history.picks[0]!.resolvedVia).toBe('unresolved');
  });
});

describe('PickTracker: tray resolution', () => {
  it('attributes owned ids to the single record that explains them, to a fixpoint', () => {
    const tracker = new PickTracker(mkClock());
    tracker.observeOfferCleared(mkOffer('augment', [1, 2, 3]), TRUSTED);
    tracker.observeOfferCleared(mkOffer('augment', [2, 5, 6]), { ...TRUSTED, round: 7 });
    // Tray shows 2 and 3. "2" fits both records; "3" only the first — so the
    // first resolves to 3, which then makes "2" unique to the second.
    expect(tracker.observeTray([[2], [3]])).toBe(true);
    const [first, second] = tracker.history.picks;
    expect(first).toMatchObject({ resolvedId: 3, resolvedVia: 'tray', certainty: 1 });
    expect(second).toMatchObject({ resolvedId: 2, resolvedVia: 'tray', certainty: 1 });
  });

  it('an owned id explained by an already-resolved record is not re-attributed', () => {
    const tracker = new PickTracker(mkClock());
    tracker.observeOfferCleared(mkOffer('augment', [1, 2, 3]), TRUSTED);
    tracker.observeOfferPublished(mkOffer('augment', [2, 4, 5]), mkGs());
    tracker.observeOfferPublished(mkOffer('augment', [3, 6, 7]), mkGs()); // resolves 1 via elimination
    // tray confirms id 1 — but the elimination pass already attributed it to
    // the (now resolved) first record, so there is nothing new to resolve
    expect(tracker.observeTray([[1]])).toBe(false);
  });

  it('a shared-artwork group resolves only when one pairing can explain it', () => {
    const tracker = new PickTracker(mkClock());
    tracker.observeOfferCleared(mkOffer('augment', [1, 2, 3]), TRUSTED);
    // artwork group {2, 9}: only id 2 appears in any record — unambiguous
    expect(tracker.observeTray([[2, 9]])).toBe(true);
    expect(tracker.history.picks[0]).toMatchObject({ resolvedId: 2, resolvedVia: 'tray' });
  });

  it('an ambiguous group (two records could explain it) attributes nothing', () => {
    const clock = mkClock();
    const tracker = new PickTracker(clock);
    tracker.observeOfferCleared(mkOffer('augment', [5, 1, 2]), TRUSTED);
    clock.advance(90_000);
    tracker.observeOfferCleared(mkOffer('augment', [5, 3, 4]), { ...TRUSTED, round: 7 });
    expect(tracker.observeTray([[5]])).toBe(false);
    for (const pick of tracker.history.picks) {
      expect(pick.resolvedVia).toBe('unresolved');
    }
  });
});

describe('PickTracker: review-hardened edges', () => {
  it('a PARTIAL re-read of the same offer merges instead of self-eliminating', () => {
    const tracker = new PickTracker(mkClock());
    tracker.observeOfferCleared(mkOffer('augment', [1, 2, 3]), TRUSTED);
    // probe blip cleared it; the still-open offer is re-detected with only
    // 2 of 3 slots matched — subset of the original triple = same offer
    tracker.observeOfferPublished(mkOffer('augment', [1, 2, { raw: 'garbled' }]), mkGs());
    expect(tracker.history.picks).toHaveLength(0);
    const removed = tracker.drainRemoved();
    expect(removed).toHaveLength(1);
    expect(removed[0]!.seq).toBe(0);
    // and NOT a phantom 0.9 resolution of id 3
  });

  it('a dedupe re-clear re-arms resolution (stat delta after a blip still lands)', () => {
    const clock = mkClock();
    const tracker = new PickTracker(clock);
    const shardOffer = mkOffer('stat-anvil', [
      { id: 9_000_004, name: 'Armor Shard' },
      { id: 9_000_006, name: 'Health Shard' },
      { id: 9_000_007, name: 'Swiftness Shard' },
    ]);
    tracker.observeOfferPublished(shardOffer, mkGs({ stats: { armor: 80 } }));
    tracker.observeOfferCleared(shardOffer, TRUSTED); // blip clear, awaiting armed
    clock.advance(2_000);
    tracker.observeOfferPublished(shardOffer, mkGs({ stats: { armor: 80 } })); // re-detect: clears awaiting
    clock.advance(2_000);
    tracker.observeOfferCleared(shardOffer, TRUSTED); // real clear -> dedupe branch must RE-ARM
    clock.advance(2_000);
    expect(tracker.observeGameState(mkGs({ stats: { armor: 92 } }))).toBe(true);
    expect(tracker.history.picks[0]).toMatchObject({
      resolvedId: 9_000_004,
      resolvedVia: 'stats',
    });
  });

  it('one inventory add resolves at most one record', () => {
    const clock = mkClock();
    const tracker = new PickTracker(clock);
    tracker.observeGameState(mkGs({ items: [] }));
    clock.advance(1_000);
    tracker.observeGameState(mkGs({ items: [item(200)] })); // the single real buy
    clock.advance(1_000);
    tracker.observeOfferCleared(mkOffer('legendary-anvil', [100, 200, 300]), TRUSTED);
    expect(tracker.history.picks[0]!.resolvedId).toBe(200);
    clock.advance(1_000);
    // a second record offering the same item must NOT reuse the consumed add
    tracker.observeOfferCleared(mkOffer('legendary-anvil', [200, 400, 500]), {
      ...TRUSTED,
      round: 6,
    });
    clock.advance(1_000);
    tracker.observeGameState(mkGs({ items: [item(200)] }));
    expect(tracker.history.picks[1]!.resolvedVia).toBe('unresolved');
  });

  it('an undone buy cannot resolve a later offer', () => {
    const clock = mkClock();
    const tracker = new PickTracker(clock);
    tracker.observeGameState(mkGs({ items: [] }));
    clock.advance(500);
    tracker.observeGameState(mkGs({ items: [item(100)] })); // buy
    clock.advance(500);
    tracker.observeGameState(mkGs({ items: [] })); // undo — stale add invalidated
    clock.advance(500);
    tracker.observeOfferCleared(mkOffer('legendary-anvil', [100, 200, 300]), TRUSTED);
    clock.advance(1_000);
    tracker.observeGameState(mkGs({ items: [] }));
    expect(tracker.history.picks[0]!.resolvedVia).toBe('unresolved');
  });

  it('records carry the clear-time raw OCR texts', () => {
    const tracker = new PickTracker(mkClock());
    tracker.observeOfferCleared(
      mkOffer('augment', [{ id: 1, name: 'One', raw: 'raw one' }, 2, 3]),
      TRUSTED,
    );
    expect(tracker.history.picks[0]!.rawTexts?.[0]).toBe('raw one');
  });
});

describe('PickTracker: reset', () => {
  it('drops records, baselines and pending waits', () => {
    const clock = mkClock();
    const tracker = new PickTracker(clock);
    tracker.observeOfferPublished(mkOffer('legendary-anvil', [100, 200, 300]), mkGs());
    tracker.observeOfferCleared(mkOffer('legendary-anvil', [100, 200, 300]), TRUSTED);
    tracker.reset();
    expect(tracker.history.picks).toHaveLength(0);
    clock.advance(1_000);
    tracker.observeGameState(mkGs({ items: [item(200)] }));
    expect(tracker.history.picks).toHaveLength(0);
  });
});
