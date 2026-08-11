import { existsSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseReplayLines } from '@arena-brain/replay';
import { SESSION_SUMMARY_FILE, SessionSummarySchema } from '@arena-brain/shared';
import type { PickReplayEvent, SessionInfo, SessionSummary } from '@arena-brain/shared';

/*
 * History indexer over the recordings root (Documents/ArenaBrain/recordings by
 * default, settings-overridable — resolved by the caller, never hardcoded
 * here). summary.json is the source of truth when present; legacy sessions
 * that predate it get an equivalent summary derived from game.jsonl once and
 * cached back to disk, so the derivation cost is paid a single time.
 */

interface RawAllGameDataish {
  activePlayer?: { riotId?: string };
  allPlayers?: Array<{
    riotId?: string;
    summonerName?: string;
    championName?: string;
    scores?: { kills?: number; deaths?: number; assists?: number };
  }>;
}

function deriveSummary(dir: string): SessionSummary | null {
  const jsonlPath = join(dir, 'game.jsonl');
  if (!existsSync(jsonlPath)) return null;
  try {
    const lines = readFileSync(jsonlPath, 'utf8').split('\n');
    const { meta, records } = parseReplayLines(lines);

    // latest pick event per seq, honoring removed tombstones
    const bySeq = new Map<number, PickReplayEvent>();
    let lastGame: RawAllGameDataish | null = null;
    for (const record of records) {
      if (record.endpoint === '/arenabrain/pick') {
        const event = record.body as PickReplayEvent;
        if (event.removed === true) bySeq.delete(event.record.seq);
        else bySeq.set(event.record.seq, event);
      } else if (record.endpoint === '/liveclientdata/allgamedata') {
        lastGame = record.body as RawAllGameDataish;
      }
    }

    const selfId = lastGame?.activePlayer?.riotId;
    const self = lastGame?.allPlayers?.find(
      (p) => p.riotId === selfId || p.summonerName === selfId,
    );
    const picks = [...bySeq.values()]
      .sort((a, b) => a.record.seq - b.record.seq)
      .map(({ record }) => ({
        seq: record.seq,
        kind: record.kind,
        round: record.round,
        resolvedName: record.resolvedName ?? null,
        resolvedVia: record.resolvedVia,
        certainty: record.certainty,
        engineTopName: record.engineTopName ?? null,
        tookEngineTop:
          record.engineTopId !== undefined && record.resolvedId !== undefined
            ? record.engineTopId === record.resolvedId
            : null,
        ...(record.resolvedVia === 'unresolved' && record.rawTexts !== undefined
          ? { rawTexts: record.rawTexts }
          : {}),
      }));
    const decided = picks.filter((p) => p.tookEngineTop !== null);
    const kda = self?.scores
      ? `${self.scores.kills ?? 0}/${self.scores.deaths ?? 0}/${self.scores.assists ?? 0}`
      : null;

    return SessionSummarySchema.parse({
      version: 1,
      startedAt: (meta as { startedAt?: string } | null)?.startedAt ?? null,
      endedAt: '',
      championName: self?.championName ?? null,
      duoChampionName: null,
      finalRound: null,
      kda,
      picks,
      engineAgreement: {
        took: decided.filter((p) => p.tookEngineTop === true).length,
        decided: decided.length,
      },
      placement: null,
      finalPickRecovered: true,
    });
  } catch {
    return null;
  }
}

function loadSummary(dir: string): SessionSummary | null {
  const path = join(dir, SESSION_SUMMARY_FILE);
  if (existsSync(path)) {
    try {
      return SessionSummarySchema.parse(JSON.parse(readFileSync(path, 'utf8')));
    } catch {
      /* unreadable/old-format sidecar — fall through to derivation */
    }
  }
  const derived = deriveSummary(dir);
  if (derived !== null) {
    try {
      writeFileSync(path, `${JSON.stringify(derived, null, 2)}\n`);
    } catch {
      /* caching is best-effort */
    }
  }
  return derived;
}

function dirStats(dir: string): { sizeBytes: number; shotCount: number } {
  let sizeBytes = 0;
  let shotCount = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    try {
      sizeBytes += statSync(join(dir, entry.name)).size;
    } catch {
      continue;
    }
    if (entry.name.startsWith('shot-') && entry.name.endsWith('.png')) shotCount += 1;
  }
  return { sizeBytes, shotCount };
}

export function listSessions(root: string): SessionInfo[] {
  if (!existsSync(root)) return [];
  const sessions: SessionInfo[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = join(root, entry.name);
    if (!existsSync(join(dir, 'game.jsonl'))) continue;
    // summary FIRST: it materializes the sidecar for legacy sessions, and the
    // reported size must include it (callers diff sizes across operations).
    const summary = loadSummary(dir);
    const { sizeBytes, shotCount } = dirStats(dir);
    sessions.push({ name: entry.name, dir, sizeBytes, shotCount, summary });
  }
  // session dir names are timestamp-sortable (YYYYMMDD-HHMMSS): newest first
  return sessions.sort((a, b) => b.name.localeCompare(a.name));
}

/** Prune calibration PNGs, keep game.jsonl + summary.json (history survives). */
export function deleteSessionShots(root: string, name: string): void {
  const dir = sessionDirOrThrow(root, name);
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.startsWith('shot-') && entry.name.endsWith('.png')) {
      rmSync(join(dir, entry.name), { force: true });
    }
  }
}

export interface PruneResult {
  sessions: number;
  freedBytes: number;
}

/**
 * Drop calibration PNGs from sessions older than `retentionDays`, keeping
 * game.jsonl + summary.json. Sessions holding UNRESOLVED picks are spared —
 * their shots are the evidence the History tab's review needs. Summaries are
 * materialized first so pruning can never cost match history.
 */
export function pruneOldShots(root: string, retentionDays: number, now: number): PruneResult {
  if (retentionDays <= 0) return { sessions: 0, freedBytes: 0 };
  const cutoff = now - retentionDays * 86_400_000;
  let sessions = 0;
  let freedBytes = 0;
  for (const session of listSessions(root)) {
    if (session.shotCount === 0) continue;
    if (sessionStartMs(session.name) > cutoff) continue;
    if (session.summary?.picks.some((p) => p.resolvedVia === 'unresolved') === true) continue;
    const before = session.sizeBytes;
    try {
      deleteSessionShots(root, session.name);
    } catch {
      continue;
    }
    sessions += 1;
    freedBytes += before - dirStats(session.dir).sizeBytes;
  }
  return { sessions, freedBytes };
}

/**
 * Reclaim every screenshot in the corpus, keeping game.jsonl + summary.json.
 * Runs at startup while keepScreenshots is off: turning the setting off must
 * actually free the disk, not merely stop the bleeding. Skips the session dir
 * currently being written (`exclude`) so an in-progress recording is safe.
 */
export function deleteAllShots(root: string, exclude?: string): PruneResult {
  let sessions = 0;
  let freedBytes = 0;
  for (const session of listSessions(root)) {
    if (session.shotCount === 0 || session.name === exclude) continue;
    const before = session.sizeBytes;
    try {
      deleteSessionShots(root, session.name);
    } catch {
      continue;
    }
    sessions += 1;
    freedBytes += before - dirStats(session.dir).sizeBytes;
  }
  return { sessions, freedBytes };
}

/** Session dirs are named YYYYMMDD-HHMMSS[-n] in LOCAL time. */
function sessionStartMs(name: string): number {
  const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})/.exec(name);
  if (m === null) return Number.POSITIVE_INFINITY; // unparseable => never auto-pruned
  return new Date(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    Number(m[4]),
    Number(m[5]),
    Number(m[6]),
  ).getTime();
}

export function deleteSession(root: string, name: string): void {
  rmSync(sessionDirOrThrow(root, name), { recursive: true, force: true });
}

/** The History tab's 1st-8th picker — placement is not in any API. */
export function setSessionPlacement(root: string, name: string, placement: number): void {
  if (!Number.isInteger(placement) || placement < 1 || placement > 8) {
    throw new Error(`invalid placement: ${placement}`);
  }
  const dir = sessionDirOrThrow(root, name);
  const summary = loadSummary(dir);
  if (summary === null) throw new Error('session has no readable summary');
  writeFileSync(
    join(dir, SESSION_SUMMARY_FILE),
    `${JSON.stringify({ ...summary, placement }, null, 2)}\n`,
  );
}

/**
 * Session names come from the RENDERER over IPC — resolving them against the
 * root and rejecting separators keeps a crafted name from escaping it.
 */
function sessionDirOrThrow(root: string, name: string): string {
  if (name.includes('/') || name.includes('\\') || name.includes('..')) {
    throw new Error(`invalid session name: ${name}`);
  }
  const dir = join(root, name);
  if (!existsSync(dir)) throw new Error(`no such session: ${name}`);
  return dir;
}
