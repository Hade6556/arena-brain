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
 * Legacy packaged builds predate the sentinel: if ArenaBrain.exe is already
 * running it holds no sentinel port, so the port check alone cannot see it.
 * Windows-only process scan; excludeOwnProcess when we ARE the packaged exe.
 */
export function packagedAppRunning(excludePid?: number): Promise<boolean> {
  if (process.platform !== 'win32') return Promise.resolve(false);
  return new Promise((resolve) => {
    execFile(
      'tasklist',
      ['/FI', 'IMAGENAME eq ArenaBrain.exe', '/FO', 'CSV', '/NH'],
      { timeout: 3_000, windowsHide: true },
      (err, stdout) => {
        if (err) {
          resolve(false);
          return;
        }
        const pids = [...stdout.matchAll(/"ArenaBrain\.exe","(\d+)"/g)]
          .map((m) => Number(m[1]))
          .filter((pid) => pid !== excludePid);
        resolve(pids.length > 0);
      },
    );
  });
}
