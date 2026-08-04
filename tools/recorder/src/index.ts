import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

import { ALL_GAME_DATA_PATH } from '@arena-brain/shared';
import type { ReplayMetaRecord, ReplayRecord } from '@arena-brain/shared';

import { parseRecorderArgs } from './args.js';
import { extractGold, shouldShoot } from './goldTrigger.js';
import { createJsonlWriter } from './jsonlWriter.js';
import { fetchAllGameData, resolveEndpointUrl } from './liveClient.js';
import { captureMonitorPng, getPrimaryMonitor, getResolution } from './screenshot.js';
import type { Resolution } from './screenshot.js';

const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const POLL_MS = 1000;
const SHOT_MS = 900;
const WAIT_RETRY_MS = 3000;

function timestampDirName(date: Date): string {
  return date.toISOString().replace(/[:.]/g, '-');
}

async function main(): Promise<void> {
  const args = parseRecorderArgs(process.argv.slice(2));
  const endpoint = resolveEndpointUrl(args.url);

  console.log(`[recorder] waiting for ${endpoint} (retry every ${WAIT_RETRY_MS}ms, Ctrl+C to quit)`);
  let firstBody: unknown;
  let stopped = false;
  process.once('SIGINT', () => {
    stopped = true;
  });
  for (;;) {
    if (stopped) return;
    try {
      firstBody = await fetchAllGameData(endpoint);
      break;
    } catch {
      await sleep(WAIT_RETRY_MS);
    }
  }

  const startedAt = new Date();
  const t0 = Date.now();
  const dir = args.dir
    ? path.resolve(args.dir)
    : path.join(REPO_ROOT, 'fixtures', 'recordings', timestampDirName(startedAt));

  let resolution: Resolution | undefined;
  let monitor: ReturnType<typeof getPrimaryMonitor> = null;
  try {
    monitor = getPrimaryMonitor();
    if (monitor) resolution = getResolution(monitor);
  } catch {
    monitor = null;
  }

  const writer = await createJsonlWriter(path.join(dir, 'game.jsonl'));
  const meta: ReplayMetaRecord = {
    meta: { recordedAt: startedAt.toISOString(), resolution, notes: `recorded from ${endpoint}` },
  };
  await writer.write(meta);

  let records = 0;
  let shots = 0;
  let pollFailures = 0;
  let shotFailures = 0;
  let prevGold: number | undefined;
  let curGold: number | undefined;

  const record = async (body: unknown): Promise<void> => {
    const rec: ReplayRecord = { t: Date.now() - t0, endpoint: ALL_GAME_DATA_PATH, body };
    await writer.write(rec);
    records++;
    prevGold = curGold;
    curGold = extractGold(body);
  };
  await record(firstBody);

  let pollTimer: NodeJS.Timeout | undefined;
  let shotTimer: NodeJS.Timeout | undefined;

  const pollTick = async (): Promise<void> => {
    try {
      await record(await fetchAllGameData(endpoint));
    } catch {
      pollFailures++;
    }
    if (!stopped) pollTimer = setTimeout(() => void pollTick(), POLL_MS);
  };

  const shotTick = async (): Promise<void> => {
    try {
      if (monitor && shouldShoot(prevGold, curGold, args.shots)) {
        const t = Date.now() - t0;
        const png = await captureMonitorPng(monitor);
        await writeFile(path.join(dir, `shot-${t}.png`), png);
        shots++;
      }
    } catch {
      shotFailures++;
    }
    if (!stopped) shotTimer = setTimeout(() => void shotTick(), SHOT_MS);
  };

  console.log(`[recorder] recording to ${dir} (shots=${args.shots})`);
  pollTimer = setTimeout(() => void pollTick(), POLL_MS);
  if (args.shots !== 'off') shotTimer = setTimeout(() => void shotTick(), SHOT_MS);

  await new Promise<void>((resolve) => {
    process.once('SIGINT', () => resolve());
    if (stopped) resolve();
  });
  stopped = true;
  clearTimeout(pollTimer);
  clearTimeout(shotTimer);
  await writer.close();

  const seconds = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(
    `[recorder] stopped after ${seconds}s: records=${records} shots=${shots} ` +
      `pollFailures=${pollFailures} shotFailures=${shotFailures} dir=${dir}`,
  );
  process.exit(0);
}

main().catch((err: unknown) => {
  console.error('[recorder] failed:', err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
