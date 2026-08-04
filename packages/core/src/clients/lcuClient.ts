import { readFileSync } from 'node:fs';
import { request as httpsRequest } from 'node:https';

export interface LcuConnection {
  port: number;
  password: string;
  protocol: string;
}

const DEFAULT_LOCKFILE_PATHS = [
  'C:/Riot Games/League of Legends/lockfile',
  '/Applications/League of Legends.app/Contents/LoL/lockfile',
];

const REQUEST_TIMEOUT_MS = 3000;

/** Lockfile format: "name:pid:port:password:protocol" (password may contain ':'). */
export function parseLockfile(content: string): LcuConnection | null {
  const parts = content.trim().split(':');
  if (parts.length < 5) return null;
  const port = Number(parts[2]);
  const protocol = (parts[parts.length - 1] ?? '').trim();
  const password = parts.slice(3, -1).join(':');
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
  if (password.length === 0 || protocol.length === 0) return null;
  return { port, password, protocol };
}

export function findLockfile(candidatePaths: string[] = DEFAULT_LOCKFILE_PATHS): LcuConnection | null {
  for (const candidate of candidatePaths) {
    let content: string;
    try {
      content = readFileSync(candidate, 'utf8');
    } catch {
      continue;
    }
    const conn = parseLockfile(content);
    if (conn !== null) return conn;
  }
  return null;
}

export async function getChampSelectSession(conn: LcuConnection): Promise<unknown | null> {
  const body = await new Promise<string | null>((resolve) => {
    let settled = false;
    const done = (value: string | null): void => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    try {
      const auth = Buffer.from(`riot:${conn.password}`).toString('base64');
      const req = httpsRequest(
        {
          host: '127.0.0.1',
          port: conn.port,
          path: '/lol-champ-select/v1/session',
          method: 'GET',
          headers: { Authorization: `Basic ${auth}` },
          rejectUnauthorized: false,
        },
        (res) => {
          const status = res.statusCode ?? 0;
          if (status < 200 || status >= 300) {
            res.resume();
            done(null);
            return;
          }
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => done(Buffer.concat(chunks).toString('utf8')));
          res.on('error', () => done(null));
        },
      );
      req.on('error', () => done(null));
      req.setTimeout(REQUEST_TIMEOUT_MS, () => req.destroy());
      req.end();
    } catch {
      done(null);
    }
  });

  if (body === null) return null;
  try {
    return JSON.parse(body) as unknown;
  } catch {
    return null;
  }
}
