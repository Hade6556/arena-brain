import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { isMetaRecord } from '@arena-brain/shared';
import type { ReplayMetaRecord, ReplayRecord } from '@arena-brain/shared';

import { createJsonlWriter } from '../src/jsonlWriter.js';

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'recorder-jsonl-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('createJsonlWriter', () => {
  it('roundtrips a meta line plus replay records', async () => {
    const file = path.join(dir, 'nested', 'game.jsonl');
    const writer = await createJsonlWriter(file);

    const meta: ReplayMetaRecord = {
      meta: { recordedAt: '2026-08-04T00:00:00.000Z', resolution: { width: 2560, height: 1440 } },
    };
    const records: ReplayRecord[] = [
      { t: 0, endpoint: '/liveclientdata/allgamedata', body: { gameData: { gameTime: 1 } } },
      { t: 1000, endpoint: '/liveclientdata/allgamedata', body: { gameData: { gameTime: 2 } } },
    ];
    await writer.write(meta);
    await Promise.all(records.map((r) => writer.write(r)));
    expect(writer.lines).toBe(3);
    await writer.close();

    const lines = (await readFile(file, 'utf8')).trim().split('\n');
    expect(lines).toHaveLength(3);
    const parsed = lines.map((l) => JSON.parse(l) as unknown);
    expect(isMetaRecord(parsed[0])).toBe(true);
    expect((parsed[0] as ReplayMetaRecord).meta.resolution).toEqual({ width: 2560, height: 1440 });
    expect(parsed.slice(1)).toEqual(records);
  });

  it('appends to an existing file instead of truncating', async () => {
    const file = path.join(dir, 'game.jsonl');
    const first = await createJsonlWriter(file);
    await first.write({ t: 0, endpoint: '/x', body: 1 });
    await first.close();

    const second = await createJsonlWriter(file);
    await second.write({ t: 5, endpoint: '/x', body: 2 });
    await second.close();

    const lines = (await readFile(file, 'utf8')).trim().split('\n');
    expect(lines).toHaveLength(2);
    expect((JSON.parse(lines[1]!) as ReplayRecord).t).toBe(5);
  });

  it('keeps line order under concurrent writes', async () => {
    const file = path.join(dir, 'order.jsonl');
    const writer = await createJsonlWriter(file);
    await Promise.all(
      Array.from({ length: 50 }, (_, i) => writer.write({ t: i, endpoint: '/x', body: null })),
    );
    await writer.close();
    const ts = (await readFile(file, 'utf8'))
      .trim()
      .split('\n')
      .map((l) => (JSON.parse(l) as ReplayRecord).t);
    expect(ts).toEqual(Array.from({ length: 50 }, (_, i) => i));
  });

  it('rejects writes after close', async () => {
    const writer = await createJsonlWriter(path.join(dir, 'closed.jsonl'));
    await writer.close();
    await expect(writer.write({ t: 0 })).rejects.toThrow(/closed/);
  });
});
