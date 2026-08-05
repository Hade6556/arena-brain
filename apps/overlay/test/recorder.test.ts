import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionRecorder, shouldShoot } from '../src/main/recorder.js';
import { isMetaRecord } from '@arena-brain/shared';
import type { Clock, ReplayRecord } from '@arena-brain/shared';

function fakeClock(startMs: number): Clock & { advance(ms: number): void } {
  let now = startMs;
  return {
    now: () => now,
    advance(ms: number) {
      now += ms;
    },
  };
}

describe('shouldShoot', () => {
  it('never fires inside the 900ms throttle window', () => {
    expect(shouldShoot(10, 20, 'SHOP', 0)).toBe(false);
    expect(shouldShoot(10, 20, 'COMBAT', 500)).toBe(false);
    expect(shouldShoot(10, 20, 'SHOP', 899)).toBe(false);
  });

  it('fires on a gold change once the throttle window has passed', () => {
    expect(shouldShoot(10, 20, 'COMBAT', 900)).toBe(true);
    expect(shouldShoot(undefined, 20, 'COMBAT', 1500)).toBe(true);
    expect(shouldShoot(20, undefined, 'COMBAT', 1500)).toBe(true);
  });

  it('fires in SHOP even when gold is unchanged', () => {
    expect(shouldShoot(10, 10, 'SHOP', 900)).toBe(true);
    expect(shouldShoot(undefined, undefined, 'SHOP', 5000)).toBe(true);
  });

  it('does not fire when gold is unchanged outside SHOP', () => {
    expect(shouldShoot(10, 10, 'COMBAT', 5000)).toBe(false);
    expect(shouldShoot(undefined, undefined, 'UNKNOWN', 5000)).toBe(false);
  });
});

describe('SessionRecorder', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'arena-recorder-'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const tickN = (recorder: SessionRecorder, clock: ReturnType<typeof fakeClock>, n: number) => {
    for (let i = 0; i < n; i += 1) {
      recorder.onTick({ tick: i }, { gold: 100 + i, phase: 'COMBAT' });
      clock.advance(1000);
    }
  };

  it('appendEvent writes custom-endpoint records without rescuing short sessions', () => {
    const clock = fakeClock(50_000);
    const recorder = new SessionRecorder({ rootDir: root, clock, captureFn: null });

    // no session open yet: a no-op, never a crash
    recorder.appendEvent('/arenabrain/pick', { hello: 1 });

    tickN(recorder, clock, 3);
    recorder.appendEvent('/arenabrain/pick', { record: { seq: 0 }, rawTexts: ['x'] });
    recorder.end();

    // 3 poll ticks + 1 pick event is still below the 10-record keep gate:
    // pick events must not count, so the whole session is discarded
    expect(readdirSync(root)).toHaveLength(0);

    const recorder2 = new SessionRecorder({ rootDir: root, clock, captureFn: null });
    tickN(recorder2, clock, 12);
    recorder2.appendEvent('/arenabrain/pick', { record: { seq: 1 }, rawTexts: [] });
    recorder2.end();

    const dir = join(root, readdirSync(root)[0]!);
    const lines = readFileSync(join(dir, 'game.jsonl'), 'utf8').trim().split('\n');
    const picks = lines
      .map((l) => JSON.parse(l) as ReplayRecord)
      .filter((r) => r.endpoint === '/arenabrain/pick');
    expect(picks).toHaveLength(1);
    expect(picks[0]!.body).toMatchObject({ record: { seq: 1 } });
  });

  it('writes a meta first line then replay records with monotonically increasing t', () => {
    const clock = fakeClock(50_000);
    const recorder = new SessionRecorder({ rootDir: root, clock, captureFn: null });

    tickN(recorder, clock, 12);
    recorder.end();

    const sessions = readdirSync(root);
    expect(sessions).toHaveLength(1);
    const dir = join(root, sessions[0]!);
    const lines = readFileSync(join(dir, 'game.jsonl'), 'utf8').trim().split('\n');
    expect(lines).toHaveLength(13);

    const first: unknown = JSON.parse(lines[0]!);
    expect(isMetaRecord(first)).toBe(true);
    expect((first as { meta: { notes: string; startedAt: string } }).meta.notes).toBe(
      'in-app recording',
    );
    expect(
      (first as { meta: { startedAt: string } }).meta.startedAt,
    ).toBe(new Date(50_000).toISOString());

    const records = lines.slice(1).map((l) => JSON.parse(l) as ReplayRecord);
    let prevT = -1;
    for (const record of records) {
      expect(record.endpoint).toBe('/liveclientdata/allgamedata');
      expect(record.t).toBeGreaterThan(prevT);
      prevT = record.t;
    }
    expect(records[0]!.t).toBe(0);
    expect(records[0]!.body).toEqual({ tick: 0 });
  });

  it('end() removes sessions with fewer than 10 records', () => {
    const clock = fakeClock(1_000);
    const recorder = new SessionRecorder({ rootDir: root, clock, captureFn: null });

    tickN(recorder, clock, 9);
    const dir = join(root, readdirSync(root)[0]!);
    expect(existsSync(dir)).toBe(true);

    recorder.end();
    expect(existsSync(dir)).toBe(false);
  });

  it('end() keeps sessions with 10 or more records', () => {
    const clock = fakeClock(1_000);
    const recorder = new SessionRecorder({ rootDir: root, clock, captureFn: null });

    tickN(recorder, clock, 10);
    const dir = join(root, readdirSync(root)[0]!);
    recorder.end();

    expect(existsSync(dir)).toBe(true);
    expect(existsSync(join(dir, 'game.jsonl'))).toBe(true);
  });

  it('captureFn: null disables screenshots entirely', () => {
    const clock = fakeClock(1_000);
    const recorder = new SessionRecorder({ rootDir: root, clock, captureFn: null });

    // gold changes + SHOP phase would both trigger shots if enabled
    for (let i = 0; i < 12; i += 1) {
      recorder.onTick({ tick: i }, { gold: i * 10, phase: 'SHOP' });
      clock.advance(1000);
    }
    const dir = join(root, readdirSync(root)[0]!);
    recorder.end();

    const shots = readdirSync(dir).filter((f) => f.endsWith('.png'));
    expect(shots).toHaveLength(0);
  });

  it('writes throttled shot-<t>.png files via the injected captureFn', async () => {
    const clock = fakeClock(1_000);
    const captureFn = vi.fn(() => Promise.resolve(Buffer.from('png-bytes')));
    const recorder = new SessionRecorder({ rootDir: root, clock, captureFn });

    recorder.onTick({ tick: 0 }, { gold: 100, phase: 'COMBAT' }); // first tick, gold "changed" from undefined
    clock.advance(400);
    recorder.onTick({ tick: 1 }, { gold: 200, phase: 'SHOP' }); // inside throttle window — no shot
    clock.advance(600);
    recorder.onTick({ tick: 2 }, { gold: 200, phase: 'SHOP' }); // 1000ms since last shot — shot

    expect(captureFn).toHaveBeenCalledTimes(2);
    const dir = join(root, readdirSync(root)[0]!);
    await vi.waitFor(() => {
      expect(existsSync(join(dir, 'shot-0.png'))).toBe(true);
      expect(existsSync(join(dir, 'shot-1000.png'))).toBe(true);
    });
  });

  it('disables screenshots for the session after 3 consecutive capture failures', async () => {
    const clock = fakeClock(1_000);
    const captureFn = vi.fn(() => Promise.reject(new Error('headless')));
    const recorder = new SessionRecorder({ rootDir: root, clock, captureFn });

    for (let i = 0; i < 6; i += 1) {
      recorder.onTick({ tick: i }, { gold: i * 10, phase: 'SHOP' });
      // let the async failure settle so consecutive-failure accounting is deterministic
      await vi.waitFor(() => {
        expect(captureFn).toHaveBeenCalledTimes(Math.min(i + 1, 3));
      });
      clock.advance(1000);
    }

    expect(captureFn).toHaveBeenCalledTimes(3);
  });
});
