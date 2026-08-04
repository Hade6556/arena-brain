import https from 'node:https';

import { ALL_GAME_DATA_PATH } from '@arena-brain/shared';

/** Base url (or a full allgamedata url) -> full endpoint url. */
export function resolveEndpointUrl(url: string): string {
  const trimmed = url.replace(/\/+$/, '');
  return trimmed.endsWith(ALL_GAME_DATA_PATH) ? trimmed : `${trimmed}${ALL_GAME_DATA_PATH}`;
}

/** One poll against the Live Client Data API (self-signed cert => no TLS verify). */
export function fetchAllGameData(endpointUrl: string, timeoutMs = 2000): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const req = https.get(
      endpointUrl,
      { rejectUnauthorized: false, timeout: timeoutMs },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          if (res.statusCode !== 200) {
            reject(new Error(`GET ${endpointUrl} -> ${res.statusCode ?? 'no status'}`));
            return;
          }
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          } catch (err) {
            reject(err instanceof Error ? err : new Error(String(err)));
          }
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error(`GET ${endpointUrl} -> timeout after ${timeoutMs}ms`)));
    req.on('error', reject);
  });
}
