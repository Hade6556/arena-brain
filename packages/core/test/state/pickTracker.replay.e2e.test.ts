import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { GameState, RawAllGameData } from '@arena-brain/shared';
import { normalizeAllGameData } from '../../src/state/normalize.js';
import { loadCatalogsFromSnapshotDir } from '../../src/staticdata/loadCatalogs.js';
import { PickTracker } from '../../src/state/pickTracker.js';
import { mkClock } from './helpers.js';

/*
 * Corpus-gated realism check: streams a REAL recorded game (float-jittering
 * championStats, real item arrays, real cadence) through the tracker. The
 * synthetic unit suite proves the logic; this proves the tracker survives
 * actual Live Client payloads and that a purchase that really happened in
 * the recording resolves an item offer built around it.
 */

const RECORDINGS_DIR =
  process.env['ARENA_RECORDINGS_DIR'] ?? join(homedir(), 'Documents', 'ArenaBrain', 'recordings');
const SNAPSHOTS = fileURLToPath(new URL('../../../../data/snapshots', import.meta.url));
const MAX_RECORDS = 900;

interface TickRecord {
  t: number;
  gs: GameState;
}

function loadTicks(): TickRecord[] | null {
  if (!existsSync(RECORDINGS_DIR)) return null;
  const catalogs = loadCatalogsFromSnapshotDir(SNAPSHOTS);
  if (catalogs === null) return null;
  // Prefer a session that is neither tiny nor the 70MB monster.
  const sessions = readdirSync(RECORDINGS_DIR)
    .filter((d) => existsSync(join(RECORDINGS_DIR, d, 'game.jsonl')))
    .sort();
  for (const session of ['20260804-113248', ...sessions]) {
    const file = join(RECORDINGS_DIR, session, 'game.jsonl');
    if (!existsSync(file)) continue;
    const ticks: TickRecord[] = [];
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (ticks.length >= MAX_RECORDS) break;
      if (line.trim() === '') continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        continue;
      }
      const rec = parsed as { t?: number; endpoint?: string; body?: unknown };
      if (rec.endpoint !== '/liveclientdata/allgamedata' || typeof rec.t !== 'number') continue;
      try {
        ticks.push({ t: rec.t, gs: normalizeAllGameData(rec.body as RawAllGameData, catalogs, rec.t) });
      } catch {
        // a malformed tick in a real recording must not sink the harness
      }
    }
    if (ticks.length >= 50) return ticks;
  }
  return null;
}

function myIds(gs: GameState): number[] {
  return (gs.me?.items ?? []).map((i) => i.itemId).sort((a, b) => a - b);
}

/** First tick index where an item id appears that the previous tick lacked. */
function firstItemAdd(ticks: TickRecord[]): { index: number; itemId: number } | null {
  for (let i = 1; i < ticks.length; i++) {
    const prev = myIds(ticks[i - 1]!.gs);
    const cur = myIds(ticks[i]!.gs);
    const remaining = [...prev];
    for (const id of cur) {
      const at = remaining.indexOf(id);
      if (at >= 0) remaining.splice(at, 1);
      else return { index: i, itemId: id };
    }
  }
  return null;
}

const ticks = loadTicks();

describe.skipIf(ticks === null)('PickTracker against a real recorded game', () => {
  it('streams the whole recording without throwing and stays coherent', () => {
    const clock = mkClock();
    const tracker = new PickTracker(clock);
    for (const tick of ticks!) {
      clock.t = tick.t;
      tracker.observeGameState(tick.gs);
    }
    expect(tracker.history.picks).toHaveLength(0);
  });

  it('a purchase that really happened resolves an item offer built around it', () => {
    const add = firstItemAdd(ticks!);
    // some recordings may genuinely contain no purchase in the first N ticks
    if (add === null) return;

    const clock = mkClock();
    const tracker = new PickTracker(clock);
    const offer = {
      kind: 'legendary-anvil' as const,
      slots: [
        { slot: 0, rawText: 'decoy a', matchedId: 999_901, matchedName: 'Decoy A', confidence: 0.9 },
        { slot: 1, rawText: 'real', matchedId: add.itemId, matchedName: 'The Real Buy', confidence: 0.9 },
        { slot: 2, rawText: 'decoy b', matchedId: 999_902, matchedName: 'Decoy B', confidence: 0.9 },
      ],
      frames: 1,
      firstSeenAt: 0,
    };

    for (let i = 0; i < ticks!.length; i++) {
      const tick = ticks![i]!;
      clock.t = tick.t;
      // publish + clear the offer shortly before the real purchase lands
      if (i === add.index - 1) {
        tracker.observeOfferPublished(offer, tick.gs);
        tracker.observeOfferCleared(offer, {
          trusted: true,
          round: 4,
          roundConfidence: 'medium',
        });
      }
      tracker.observeGameState(tick.gs);
      if (i > add.index + 3) break;
    }

    const pick = tracker.history.picks[0];
    expect(pick).toBeDefined();
    expect(pick).toMatchObject({ resolvedId: add.itemId, resolvedVia: 'inventory', certainty: 1 });
  });
});
