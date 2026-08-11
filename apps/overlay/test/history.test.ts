import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_SUMMARY_FILE } from '@arena-brain/shared';
import type { PickRecord } from '@arena-brain/shared';
import {
  deleteSession,
  deleteSessionShots,
  deleteAllShots,
  listSessions,
  pruneOldShots,
  setSessionPlacement,
} from '../src/main/history.js';

let root: string;

function pickRecord(over: Partial<PickRecord> = {}): PickRecord {
  return {
    seq: 0,
    kind: 'augment',
    round: 4,
    roundConfidence: 'high',
    candidates: [{ id: 108, name: 'Firebrand' }],
    unknownSlotCount: 0,
    resolvedId: 108,
    resolvedName: 'Firebrand',
    resolvedVia: 'tray',
    certainty: 1,
    engineTopId: 108,
    engineTopName: 'Firebrand',
    recordedAt: 0,
    ...over,
  };
}

function writeSession(
  name: string,
  lines: unknown[],
  opts: { shots?: number } = {},
): string {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(dir + '/game.jsonl', lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  for (let i = 0; i < (opts.shots ?? 0); i++) {
    writeFileSync(join(dir, `shot-${i * 1000}.png`), Buffer.alloc(64));
  }
  return dir;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'arena-history-'));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('listSessions', () => {
  it('returns nothing for a missing root instead of throwing', () => {
    expect(listSessions(join(root, 'nope'))).toEqual([]);
  });

  it('derives a summary from legacy JSONL and caches it back to disk', () => {
    const dir = writeSession(
      '20260804-120000',
      [
        { meta: { startedAt: '2026-08-04T12:00:00.000Z' } },
        {
          t: 100,
          endpoint: '/liveclientdata/allgamedata',
          body: {
            activePlayer: { riotId: 'Me#TST' },
            allPlayers: [
              {
                riotId: 'Me#TST',
                championName: 'Garen',
                scores: { kills: 4, deaths: 2, assists: 1 },
              },
            ],
          },
        },
        { t: 200, endpoint: '/arenabrain/pick', body: { record: pickRecord(), rawTexts: [] } },
        {
          t: 300,
          endpoint: '/arenabrain/pick',
          body: {
            record: pickRecord({ seq: 1, round: 5, resolvedId: 110, resolvedName: 'Wild Fire' }),
            rawTexts: [],
          },
        },
      ],
      { shots: 2 },
    );

    const [session] = listSessions(root);
    expect(session?.name).toBe('20260804-120000');
    expect(session?.shotCount).toBe(2);
    expect(session?.summary?.championName).toBe('Garen');
    expect(session?.summary?.kda).toBe('4/2/1');
    expect(session?.summary?.picks).toHaveLength(2);
    // seq 0 took the engine's #1, seq 1 deviated
    expect(session?.summary?.engineAgreement).toEqual({ took: 1, decided: 2 });
    // cached so the derivation only ever runs once
    expect(existsSync(join(dir, SESSION_SUMMARY_FILE))).toBe(true);
  });

  it('honors removed tombstones — a retracted pick disappears', () => {
    writeSession('20260804-130000', [
      { meta: {} },
      { t: 1, endpoint: '/arenabrain/pick', body: { record: pickRecord(), rawTexts: [] } },
      {
        t: 2,
        endpoint: '/arenabrain/pick',
        body: { record: pickRecord(), rawTexts: [], removed: true },
      },
    ]);
    expect(listSessions(root)[0]?.summary?.picks).toHaveLength(0);
  });

  it('prefers an existing summary.json sidecar over derivation', () => {
    const dir = writeSession('20260804-140000', [{ meta: {} }]);
    writeFileSync(
      join(dir, SESSION_SUMMARY_FILE),
      JSON.stringify({
        version: 1,
        startedAt: null,
        endedAt: '2026-08-04T14:30:00.000Z',
        championName: 'Ahri',
        duoChampionName: 'Lulu',
        finalRound: 12,
        kda: '9/3/5',
        picks: [],
        engineAgreement: { took: 3, decided: 4 },
        placement: 2,
        finalPickRecovered: false,
      }),
    );
    const summary = listSessions(root)[0]?.summary;
    expect(summary?.championName).toBe('Ahri');
    expect(summary?.placement).toBe(2);
    expect(summary?.finalPickRecovered).toBe(false);
  });

  it('skips directories without a game.jsonl and sorts newest first', () => {
    mkdirSync(join(root, 'not-a-session'), { recursive: true });
    writeSession('20260803-090000', [{ meta: {} }]);
    writeSession('20260805-090000', [{ meta: {} }]);
    expect(listSessions(root).map((s) => s.name)).toEqual(['20260805-090000', '20260803-090000']);
  });
});

describe('session maintenance', () => {
  it('deletes shots while keeping the JSONL and summary', () => {
    const dir = writeSession('20260804-150000', [{ meta: {} }], { shots: 3 });
    deleteSessionShots(root, '20260804-150000');
    const [session] = listSessions(root);
    expect(session?.shotCount).toBe(0);
    expect(existsSync(join(dir, 'game.jsonl'))).toBe(true);
    expect(existsSync(join(dir, SESSION_SUMMARY_FILE))).toBe(true);
  });

  it('deletes a whole session', () => {
    writeSession('20260804-160000', [{ meta: {} }]);
    deleteSession(root, '20260804-160000');
    expect(listSessions(root)).toEqual([]);
  });

  it('records a placement into the sidecar', () => {
    const dir = writeSession('20260804-170000', [{ meta: {} }]);
    setSessionPlacement(root, '20260804-170000', 3);
    const written = JSON.parse(readFileSync(join(dir, SESSION_SUMMARY_FILE), 'utf8')) as {
      placement: number;
    };
    expect(written.placement).toBe(3);
    expect(listSessions(root)[0]?.summary?.placement).toBe(3);
  });

  it('rejects out-of-range placements and path-escaping session names', () => {
    writeSession('20260804-180000', [{ meta: {} }]);
    expect(() => setSessionPlacement(root, '20260804-180000', 9)).toThrow(/placement/);
    expect(() => deleteSession(root, '../escape')).toThrow(/invalid session name/);
    expect(() => deleteSessionShots(root, 'nope')).toThrow(/no such session/);
  });
});

describe('pruneOldShots', () => {
  const NOW = new Date(2026, 7, 20, 12, 0, 0).getTime(); // 2026-08-20 12:00 local

  it('prunes shots from old sessions and keeps the history files', () => {
    const dir = writeSession('20260801-100000', [{ meta: {} }], { shots: 4 });
    const result = pruneOldShots(root, 14, NOW);
    expect(result.sessions).toBe(1);
    expect(result.freedBytes).toBeGreaterThan(0);
    expect(existsSync(join(dir, 'game.jsonl'))).toBe(true);
    expect(existsSync(join(dir, SESSION_SUMMARY_FILE))).toBe(true);
    expect(listSessions(root)[0]?.shotCount).toBe(0);
  });

  it('leaves recent sessions alone', () => {
    writeSession('20260819-100000', [{ meta: {} }], { shots: 3 });
    expect(pruneOldShots(root, 14, NOW).sessions).toBe(0);
    expect(listSessions(root)[0]?.shotCount).toBe(3);
  });

  it('spares old sessions holding unresolved picks — their shots are the evidence', () => {
    const unresolved = pickRecord({ resolvedVia: 'unresolved', certainty: 0.33 });
    delete (unresolved as { resolvedId?: number }).resolvedId;
    delete (unresolved as { resolvedName?: string }).resolvedName;
    writeSession(
      '20260801-110000',
      [
        { meta: {} },
        { t: 1, endpoint: '/arenabrain/pick', body: { record: unresolved, rawTexts: ['blur'] } },
      ],
      { shots: 3 },
    );
    expect(pruneOldShots(root, 14, NOW).sessions).toBe(0);
    expect(listSessions(root)[0]?.shotCount).toBe(3);
  });

  it('retention 0 disables pruning entirely', () => {
    writeSession('20250101-100000', [{ meta: {} }], { shots: 5 });
    expect(pruneOldShots(root, 0, NOW)).toEqual({ sessions: 0, freedBytes: 0 });
  });
});

describe('deleteAllShots', () => {
  it('reclaims every screenshot but keeps replay data and history', () => {
    const a = writeSession('20260801-100000', [{ meta: {} }], { shots: 4 });
    const b = writeSession('20260819-100000', [{ meta: {} }], { shots: 3 });
    const result = deleteAllShots(root);
    expect(result.sessions).toBe(2);
    expect(result.freedBytes).toBeGreaterThan(0);
    for (const dir of [a, b]) {
      expect(existsSync(join(dir, 'game.jsonl'))).toBe(true);
      expect(existsSync(join(dir, SESSION_SUMMARY_FILE))).toBe(true);
    }
    expect(listSessions(root).every((s) => s.shotCount === 0)).toBe(true);
  });

  it('skips the session currently being recorded', () => {
    writeSession('20260819-110000', [{ meta: {} }], { shots: 3 });
    expect(deleteAllShots(root, '20260819-110000').sessions).toBe(0);
    expect(listSessions(root)[0]?.shotCount).toBe(3);
  });

  it('ignores age and unresolved picks — off means off', () => {
    const unresolved = pickRecord({ resolvedVia: 'unresolved', certainty: 0.33 });
    delete (unresolved as { resolvedId?: number }).resolvedId;
    writeSession(
      '20260819-120000',
      [{ meta: {} }, { t: 1, endpoint: '/arenabrain/pick', body: { record: unresolved, rawTexts: [] } }],
      { shots: 2 },
    );
    expect(deleteAllShots(root).sessions).toBe(1);
  });
});
