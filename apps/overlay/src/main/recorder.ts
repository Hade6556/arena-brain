import { closeSync, existsSync, mkdirSync, openSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { Clock, ReplayRecord } from '@arena-brain/shared';

/**
 * In-app session recorder: writes the raw poll stream as JSONL (replay format,
 * playable by apps/replay-server) plus throttled full-screen PNGs for OCR
 * region calibration. Everything degrades silently — recording must never
 * take down the overlay pipeline.
 */

const SHOT_MIN_INTERVAL_MS = 900;
const MIN_RECORDS_TO_KEEP = 10;
const MAX_CONSECUTIVE_SHOT_FAILURES = 3;
const ENDPOINT = '/liveclientdata/allgamedata';

/** Captures the primary monitor as PNG bytes. */
export type CaptureFn = () => Promise<Buffer>;

export interface SessionRecorderOptions {
  rootDir: string;
  clock: Clock;
  /**
   * Screenshot backend override. Omit for the real node-screenshots capture;
   * pass null to disable screenshots entirely (tests / headless).
   */
  captureFn?: CaptureFn | null;
}

export interface TickInfo {
  gold: number | undefined;
  phase: string;
}

/**
 * Pure screenshot-trigger decision: at most one shot per throttle window,
 * and only when gold moved since the previous tick or the shop is open.
 */
export function shouldShoot(
  prevGold: number | undefined,
  curGold: number | undefined,
  phase: string,
  msSinceLastShot: number,
): boolean {
  if (msSinceLastShot < SHOT_MIN_INTERVAL_MS) return false;
  return curGold !== prevGold || phase === 'SHOP';
}

interface MonitorLike {
  captureImage(): Promise<{ toPng(): Buffer | Promise<Buffer> }>;
}

/**
 * Default backend: node-screenshots, required lazily so tests never load the
 * native module. Exported so a caller-supplied captureFn can fall back to it
 * when it has no fresher frame to share.
 */
export function realCapture(): Promise<Buffer> {
  const require = createRequire(import.meta.url);
  const { Monitor } = require('node-screenshots') as {
    Monitor: { all(): MonitorLike[] };
  };
  const monitor = Monitor.all()[0];
  if (!monitor) return Promise.reject(new Error('no monitor available'));
  return monitor.captureImage().then((image) => image.toPng());
}

interface Session {
  dir: string;
  startedAt: number;
  fd: number;
  records: number;
  lastGold: number | undefined;
  lastShotAt: number | null;
  shotFailures: number;
  shotsDisabled: boolean;
}

function sessionStamp(d: Date): string {
  const p = (n: number): string => String(n).padStart(2, '0');
  return (
    `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}` +
    `-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
  );
}

export class SessionRecorder {
  private readonly rootDir: string;
  private readonly clock: Clock;
  private readonly captureFn: CaptureFn | null;
  private session: Session | null = null;

  constructor(opts: SessionRecorderOptions) {
    this.rootDir = opts.rootDir;
    this.clock = opts.clock;
    this.captureFn = opts.captureFn === undefined ? realCapture : opts.captureFn;
  }

  /** Lazily opens a session on first call, then appends one replay record per tick. */
  onTick(raw: unknown, info: TickInfo): void {
    const session = this.session ?? this.startSession();
    if (!session) return;

    const t = this.clock.now() - session.startedAt;
    const record: ReplayRecord = { t, endpoint: ENDPOINT, body: raw };
    try {
      writeSync(session.fd, `${JSON.stringify(record)}\n`);
      session.records += 1;
    } catch {
      /* disk hiccup — drop the tick, never crash the poll loop */
    }

    this.maybeShoot(session, info, t);
    session.lastGold = info.gold;
  }

  /**
   * Append a non-poll event (e.g. /arenabrain/pick) to the open session.
   * Deliberately does NOT bump session.records: the 10-record keep gate
   * means "enough poll ticks to be a real game", and pick events must not
   * rescue an otherwise-empty session. No-op when no session is open.
   */
  appendEvent(endpoint: string, body: unknown): void {
    const session = this.session;
    if (!session) return;
    const record: ReplayRecord = { t: this.clock.now() - session.startedAt, endpoint, body };
    try {
      writeSync(session.fd, `${JSON.stringify(record)}\n`);
    } catch {
      /* disk hiccup — drop the event, never crash the pipeline */
    }
  }

  /**
   * Write a sidecar file (e.g. summary.json) into the open session dir.
   * Called just before end(): a too-short session is deleted whole, sidecar
   * included, which is the right outcome. No-op when no session is open.
   */
  writeSidecar(name: string, data: unknown): void {
    const session = this.session;
    if (!session) return;
    try {
      writeFileSync(join(session.dir, name), `${JSON.stringify(data, null, 2)}\n`);
    } catch {
      /* sidecars are best-effort — never take the recorder down */
    }
  }

  /** Closes the session; sessions too short to be useful are deleted outright. */
  end(): void {
    const session = this.session;
    if (!session) return;
    this.session = null;
    try {
      closeSync(session.fd);
    } catch {
      /* already closed */
    }
    if (session.records < MIN_RECORDS_TO_KEEP) {
      try {
        rmSync(session.dir, { recursive: true, force: true });
      } catch {
        /* leftovers are harmless */
      }
    }
  }

  private startSession(): Session | null {
    try {
      const startedAt = this.clock.now();
      const stamp = sessionStamp(new Date(startedAt));
      let dir = join(this.rootDir, stamp);
      for (let i = 2; existsSync(dir); i += 1) {
        dir = join(this.rootDir, `${stamp}-${i}`);
      }
      mkdirSync(dir, { recursive: true });
      const fd = openSync(join(dir, 'game.jsonl'), 'a');
      const meta = { meta: { notes: 'in-app recording', startedAt: new Date(startedAt).toISOString() } };
      writeSync(fd, `${JSON.stringify(meta)}\n`);
      this.session = {
        dir,
        startedAt,
        fd,
        records: 0,
        lastGold: undefined,
        lastShotAt: null,
        shotFailures: 0,
        shotsDisabled: false,
      };
      return this.session;
    } catch {
      return null;
    }
  }

  private maybeShoot(session: Session, info: TickInfo, t: number): void {
    if (this.captureFn === null || session.shotsDisabled) return;
    const now = this.clock.now();
    const msSinceLastShot = session.lastShotAt === null ? Number.POSITIVE_INFINITY : now - session.lastShotAt;
    if (!shouldShoot(session.lastGold, info.gold, info.phase, msSinceLastShot)) return;
    session.lastShotAt = now;
    void this.takeShot(session, t);
  }

  private async takeShot(session: Session, t: number): Promise<void> {
    try {
      const png = await (this.captureFn as CaptureFn)();
      await writeFile(join(session.dir, `shot-${t}.png`), png);
      session.shotFailures = 0;
    } catch {
      // headless / permission failures must stay silent; give up after a few in a row
      session.shotFailures += 1;
      if (session.shotFailures >= MAX_CONSECUTIVE_SHOT_FAILURES) session.shotsDisabled = true;
    }
  }
}
