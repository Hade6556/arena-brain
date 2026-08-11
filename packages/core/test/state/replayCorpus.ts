import { createReadStream, existsSync, readdirSync, statSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Catalogs, GameState, RawAllGameData } from '@arena-brain/shared';
import { normalizeAllGameData } from '../../src/state/normalize.js';
import { loadCatalogsFromSnapshotDir } from '../../src/staticdata/loadCatalogs.js';

/**
 * Shared loader for corpus-gated realism tests.
 *
 * Streams line-by-line rather than `readFileSync().split('\n')`: the only real
 * (non-synthetic) session in the corpus is ~56MB, and the intel test needs ALL
 * of its ticks — the subteam clustering does not converge inside any small
 * prefix, and elimination only happens in the back half.
 */

export const RECORDINGS_DIR =
  process.env['ARENA_RECORDINGS_DIR'] ?? join(homedir(), 'Documents', 'ArenaBrain', 'recordings');

const SNAPSHOTS = fileURLToPath(new URL('../../../../data/snapshots', import.meta.url));

export interface TickRecord {
  t: number;
  gs: GameState;
}

/**
 * Ticks plus the session they came from. The NAME matters to callers: any
 * assertion measured against one particular game (a final score, who survived)
 * is only meaningful when that game is the one that got loaded.
 */
export interface CorpusSession {
  session: string;
  ticks: TickRecord[];
}

export function loadSnapshotCatalogs(): Catalogs | null {
  return loadCatalogsFromSnapshotDir(SNAPSHOTS);
}

export interface LoadOptions {
  /** Cap on ticks read. Omit for the whole session. */
  maxRecords?: number;
  /** Only accept a session with at least this many ticks. */
  minRecords?: number;
  /** Session directory names to try first, in order. */
  prefer?: readonly string[];
  /** Reject sessions whose player count never reaches this. */
  minPlayers?: number;
  /**
   * Final acceptance test. The loader keeps trying sessions until one passes,
   * so a corpus full of synthetic recordings does not shadow the one real
   * game — returning the first 18-player session and letting the caller
   * discard it is how a suite ends up passing vacuously.
   */
  require?: (ticks: readonly TickRecord[]) => boolean;
}

async function readSession(
  file: string,
  catalogs: Catalogs,
  maxRecords: number,
): Promise<TickRecord[]> {
  const ticks: TickRecord[] = [];
  const rl = createInterface({ input: createReadStream(file, 'utf8'), crlfDelay: Infinity });
  try {
    for await (const line of rl) {
      if (ticks.length >= maxRecords) break;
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
        ticks.push({
          t: rec.t,
          gs: normalizeAllGameData(rec.body as RawAllGameData, catalogs, rec.t),
        });
      } catch {
        // a malformed tick in a real recording must not sink the harness
      }
    }
  } finally {
    rl.close();
  }
  return ticks;
}

/** Null when the corpus is absent or no session qualifies — callers should skip. */
export async function loadCorpusTicks(opts: LoadOptions = {}): Promise<CorpusSession | null> {
  const {
    maxRecords = Number.POSITIVE_INFINITY,
    minRecords = 50,
    prefer = [],
    minPlayers = 0,
    require,
  } = opts;
  if (!existsSync(RECORDINGS_DIR)) return null;
  const catalogs = loadSnapshotCatalogs();
  if (catalogs === null) return null;

  const found = readdirSync(RECORDINGS_DIR).filter((d) =>
    existsSync(join(RECORDINGS_DIR, d, 'game.jsonl')),
  );
  // Preferred names first, then the rest LARGEST-session-first: the real games
  // are the long ones, and trying them first avoids streaming several
  // synthetic recordings before reaching a usable one.
  const rest = found
    .filter((d) => !prefer.includes(d))
    .sort((a, b) => statSync(join(RECORDINGS_DIR, b, 'game.jsonl')).size -
      statSync(join(RECORDINGS_DIR, a, 'game.jsonl')).size);

  for (const session of [...prefer.filter((p) => found.includes(p)), ...rest]) {
    const file = join(RECORDINGS_DIR, session, 'game.jsonl');
    const ticks = await readSession(file, catalogs, maxRecords);
    if (ticks.length < minRecords) continue;
    if (minPlayers > 0 && !ticks.some((t) => t.gs.players.length >= minPlayers)) continue;
    if (require !== undefined && !require(ticks)) continue;
    return { session, ticks };
  }
  return null;
}

/**
 * Only the REAL game qualifies for subteam/elimination assertions: the
 * synthetic fixtures served by apps/replay-server freeze gameTime at 899,
 * report all 18 players as ORDER forever, and never eliminate anyone. A
 * session with no side split can teach the tracker nothing.
 */
export function hasSideSplits(ticks: readonly TickRecord[]): boolean {
  return ticks.some((t) => new Set(t.gs.players.map((p) => p.team)).size > 1);
}
