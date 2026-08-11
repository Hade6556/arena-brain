import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import type { Server } from 'node:http';

/*
 * Cross-BUILD single-instance guard.
 *
 * Electron's requestSingleInstanceLock keys on the userData path, so the
 * packaged install (%APPDATA%/ArenaBrain) and the dev build
 * (%APPDATA%/@arena-brain/overlay) never see each other — which is exactly
 * how two overlays ended up fighting over one screen: overlapping panels,
 * and the loser's boxes painted into the winner's OCR regions.
 *
 * The guard is a fixed localhost sentinel port. First instance binds it and
 * answers with a signature; later instances find it busy, probe the owner,
 * and quit ONLY when the owner really is another ArenaBrain — a stranger's
 * service on the same port logs a warning and never blocks startup.
 */

export const SENTINEL_PORT = 17811;
export const SENTINEL_BODY = 'arena-brain-single-instance';

export type SentinelStatus = 'acquired' | 'other-instance' | 'foreign-port';

export interface SentinelResult {
  status: SentinelStatus;
  /** held for the app lifetime when acquired; close() to release */
  server?: Server;
}

async function probeIsArenaBrain(port: number): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/`, {
      signal: AbortSignal.timeout(1_500),
    });
    return (await res.text()).includes(SENTINEL_BODY);
  } catch {
    return false;
  }
}

export function acquireSentinel(port = SENTINEL_PORT): Promise<SentinelResult> {
  return new Promise((resolve) => {
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end(SENTINEL_BODY);
    });
    server.once('error', (err: NodeJS.ErrnoException) => {
      if (err.code !== 'EADDRINUSE') {
        resolve({ status: 'foreign-port' });
        return;
      }
      void probeIsArenaBrain(port).then((ours) =>
        resolve({ status: ours ? 'other-instance' : 'foreign-port' }),
      );
    });
    server.listen(port, '127.0.0.1', () => {
      // unref: the sentinel must never keep a quitting app alive
      server.unref();
      resolve({ status: 'acquired', server });
    });
  });
}

/**
 * wmic emits UTF-16LE under redirection on some systems and ASCII on others.
 * A UTF-16LE buffer read as utf8 becomes "N\0o\0d\0e\0", so sniff the NULs
 * rather than assuming either.
 */
export function decodeWmic(buf: Buffer): string {
  const probe = buf.subarray(0, 64);
  const nulls = probe.filter((b) => b === 0).length;
  return buf.toString(nulls > probe.length / 4 ? 'utf16le' : 'utf8');
}

/**
 * Legacy packaged builds predate the sentinel: if ArenaBrain.exe is already
 * running it holds no sentinel port, so the port check alone cannot see it.
 * Windows-only process scan.
 *
 * Returns the PIDs rather than a boolean, so the caller can LOG which process
 * made it quit. "Another ArenaBrain is already running" with no evidence is
 * unfalsifiable from a user's log — and a false positive here does not degrade
 * the app, it stops it from starting at all.
 *
 * On Windows an Electron app's helpers (GPU, renderers, utility, crashpad) all
 * run under the SAME ArenaBrain.exe image name, so identity cannot come from
 * the name. Our own pid and everything descended from it is us; whatever is
 * left is a genuinely separate install. `excludePids` seeds that set with any
 * pids the caller already knows are ours.
 */
export function packagedAppPids(excludePids: readonly number[] = []): Promise<number[]> {
  if (process.platform !== 'win32') return Promise.resolve([]);
  const excluded = new Set(excludePids);
  return new Promise((resolve) => {
    // PARENT pids, not just pids. Measured on a real launch: the guard saw
    // ArenaBrain.exe 8796 (us), 21020 and 9308 — the latter two being our own
    // GPU/crashpad helpers, which Electron runs under the SAME image name.
    // app.getAppMetrics() did not list them yet at whenReady (it reported only
    // [8796]), so no Electron-side list can be trusted here; descent from our
    // own pid is the only sound test.
    execFile(
      'wmic',
      ['process', 'where', "name='ArenaBrain.exe'", 'get', 'ProcessId,ParentProcessId', '/format:csv'],
      // wmic writes UTF-16LE when redirected: read bytes and decode, or every
      // row arrives as "N o d e , ..." and matches nothing.
      { timeout: 3_000, windowsHide: true, encoding: 'buffer' },
      (err, stdoutBuf) => {
        // Fail OPEN, and note that wmic is absent on Windows 11 24H2+, where
        // this degrades to sentinel-only by design. A false positive does not
        // degrade the app, it stops it from ever starting — exactly the bug
        // this replaces. A false negative merely risks two overlays for
        // someone still running a pre-sentinel build.
        if (err) {
          resolve([]);
          return;
        }
        const stdout = decodeWmic(stdoutBuf);
        // csv rows are Node,ParentProcessId,ProcessId
        const rows = [...stdout.matchAll(/^[^,\r\n]*,(\d+),(\d+)\s*$/gm)].map((m) => ({
          ppid: Number(m[1]),
          pid: Number(m[2]),
        }));

        // Everything descended from us is us: walk down from our own pid until
        // the set stops growing (helpers may be grandchildren, not children).
        const ours = new Set<number>([process.pid, ...excluded]);
        for (let grew = true; grew; ) {
          grew = false;
          for (const { pid, ppid } of rows) {
            if (!ours.has(pid) && ours.has(ppid)) {
              ours.add(pid);
              grew = true;
            }
          }
        }

        resolve(rows.map((r) => r.pid).filter((pid) => !ours.has(pid)));
      },
    );
  });
}
