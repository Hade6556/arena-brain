import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { Agent, fetch as undiciFetch } from 'undici';
import { AllGameDataSchema } from '@arena-brain/shared';
import type { RawAllGameData } from '@arena-brain/shared';
import { createReplayServer } from '../src/server.js';
import type { ReplayServerHandle } from '../src/server.js';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const SYNTHETIC = join(REPO_ROOT, 'fixtures', 'replays', 'synthetic-3x6.jsonl');
const MINI = join(REPO_ROOT, 'fixtures', 'replays', 'mini-offset.jsonl');

const dispatcher = new Agent({ connect: { rejectUnauthorized: false } });
const open: ReplayServerHandle[] = [];

afterAll(async () => {
  await Promise.all(open.map((s) => s.close()));
  await dispatcher.close();
});

async function boot(file: string, extra?: { loop?: boolean; speed?: number; clock?: { now(): number } }) {
  const server = await createReplayServer({ file, port: 0, ...extra });
  open.push(server);
  return server;
}

async function get(server: ReplayServerHandle, path: string) {
  return undiciFetch(`https://127.0.0.1:${server.port}${path}`, { dispatcher });
}

async function control(server: ReplayServerHandle, action: string, value?: number) {
  return undiciFetch(`https://127.0.0.1:${server.port}/__replay/control`, {
    dispatcher,
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(value === undefined ? { action } : { action, value }),
  });
}

describe('replay server e2e (synthetic fixture)', () => {
  it('serves gold=0 at t=0, different gold after seek to mid-game', async () => {
    const server = await boot(SYNTHETIC);

    const res0 = await get(server, '/liveclientdata/allgamedata');
    expect(res0.status).toBe(200);
    const body0 = (await res0.json()) as RawAllGameData;
    expect(AllGameDataSchema.safeParse(body0).success).toBe(true);
    expect(body0.activePlayer?.currentGold).toBe(0);
    expect(body0.allPlayers).toHaveLength(18);
    expect(body0.gameData.gameMode).toBe('CHERRY');

    const seekRes = await control(server, 'seek', 300_000);
    expect(seekRes.status).toBe(200);
    const resMid = await get(server, '/liveclientdata/allgamedata');
    const bodyMid = (await resMid.json()) as RawAllGameData;
    expect(AllGameDataSchema.safeParse(bodyMid).success).toBe(true);
    expect(bodyMid.gameData.gameTime).toBe(300);
    expect(bodyMid.activePlayer?.currentGold).not.toBe(body0.activePlayer?.currentGold);
    expect(bodyMid.allPlayers[0]?.items.length).toBe(2);
  });

  it('every served body passes AllGameDataSchema across seeks', async () => {
    const server = await boot(SYNTHETIC);
    for (const tMs of [0, 60_000, 250_000, 476_000, 899_000]) {
      await control(server, 'seek', tMs);
      const res = await get(server, '/liveclientdata/allgamedata');
      expect(res.status).toBe(200);
      const parsed = AllGameDataSchema.safeParse(await res.json());
      expect(parsed.success).toBe(true);
    }
  });

  it('serves derived subset routes extracted from allgamedata', async () => {
    const server = await boot(SYNTHETIC);
    await control(server, 'seek', 100_000);

    const active = (await (await get(server, '/liveclientdata/activeplayer')).json()) as {
      riotId: string;
      currentGold: number;
    };
    expect(active.riotId).toBe('You#DEV');
    expect(typeof active.currentGold).toBe('number');

    const playersRes = await get(server, '/liveclientdata/playerlist');
    const players = (await playersRes.json()) as unknown[];
    expect(playersRes.status).toBe(200);
    expect(players).toHaveLength(18);

    const stats = (await (await get(server, '/liveclientdata/gamestats')).json()) as {
      gameMode: string;
      gameTime: number;
    };
    expect(stats.gameMode).toBe('CHERRY');
    expect(stats.gameTime).toBe(100);

    const eventData = (await (await get(server, '/liveclientdata/eventdata')).json()) as {
      Events: Array<{ EventName: string }>;
    };
    expect(eventData.Events[0]?.EventName).toBe('GameStart');
  });

  it('control endpoints drive playback state and status reports it', async () => {
    const server = await boot(SYNTHETIC);

    let status = (await (await get(server, '/__replay/status')).json()) as Record<string, unknown>;
    expect(status.playing).toBe(false);
    expect(status.speed).toBe(1);
    expect(status.t).toBe(0);
    expect(status.duration).toBe(899_000);

    expect((await control(server, 'speed', 4)).status).toBe(200);
    expect((await control(server, 'play')).status).toBe(200);
    status = (await (await get(server, '/__replay/status')).json()) as Record<string, unknown>;
    expect(status.playing).toBe(true);
    expect(status.speed).toBe(4);

    expect((await control(server, 'pause')).status).toBe(200);
    status = (await (await get(server, '/__replay/status')).json()) as Record<string, unknown>;
    expect(status.playing).toBe(false);

    await control(server, 'seek', 42_000);
    status = (await (await get(server, '/__replay/status')).json()) as Record<string, unknown>;
    expect(status.t).toBe(42_000);
  });

  it('rejects malformed control payloads', async () => {
    const server = await boot(SYNTHETIC);
    expect((await control(server, 'explode')).status).toBe(400);
    expect((await control(server, 'seek')).status).toBe(400);
    expect((await control(server, 'speed', -1)).status).toBe(400);
  });

  it('advances t with an injected clock at the configured speed', async () => {
    let now = 0;
    const server = await boot(SYNTHETIC, { speed: 4, clock: { now: () => now } });
    await control(server, 'play');
    now += 1000;
    const status = (await (await get(server, '/__replay/status')).json()) as { t: number };
    expect(status.t).toBe(4000);
  });

  it('wraps t past duration when loop is enabled', async () => {
    let now = 0;
    const server = await boot(MINI, { loop: true, clock: { now: () => now } });
    await control(server, 'play');
    now = 25_000; // duration is 10000 -> wraps to 5000
    const status = (await (await get(server, '/__replay/status')).json()) as { t: number };
    expect(status.t).toBe(5000);
    const res = await get(server, '/liveclientdata/allgamedata');
    expect(res.status).toBe(200);
    const body = (await res.json()) as RawAllGameData;
    expect(body.activePlayer?.currentGold).toBe(100);
  });
});

describe('replay server 404 behaviour (mini fixture, first record at t=5000)', () => {
  it('404s as JSON before the first record, then serves it after seek', async () => {
    const server = await boot(MINI);

    const res0 = await get(server, '/liveclientdata/allgamedata');
    expect(res0.status).toBe(404);
    expect(res0.headers.get('content-type')).toContain('application/json');
    const err = (await res0.json()) as Record<string, unknown>;
    expect(typeof err.message).toBe('string');

    for (const path of ['/liveclientdata/activeplayer', '/liveclientdata/playerlist', '/liveclientdata/gamestats', '/liveclientdata/eventdata']) {
      expect((await get(server, path)).status).toBe(404);
    }

    await control(server, 'seek', 10_000);
    const res = await get(server, '/liveclientdata/allgamedata');
    expect(res.status).toBe(200);
    const body = (await res.json()) as RawAllGameData;
    expect(AllGameDataSchema.safeParse(body).success).toBe(true);
    expect(body.activePlayer?.currentGold).toBe(600);
  });
});
