import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { generate as generateCert } from 'selfsigned';
import { PlaybackClock, ReplayPlayer, parseReplayLines } from '@arena-brain/replay';
import type { PlaybackState } from '@arena-brain/replay';
import { ALL_GAME_DATA_PATH } from '@arena-brain/shared';
import type { Clock } from '@arena-brain/shared';

const CACHE_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '.cache');

async function loadOrCreateCert(): Promise<{ key: string; cert: string }> {
  const keyPath = join(CACHE_DIR, 'replay-key.pem');
  const certPath = join(CACHE_DIR, 'replay-cert.pem');
  if (existsSync(keyPath) && existsSync(certPath)) {
    return { key: readFileSync(keyPath, 'utf8'), cert: readFileSync(certPath, 'utf8') };
  }
  const pems = await generateCert([{ name: 'commonName', value: '127.0.0.1' }], {
    notAfterDate: new Date(Date.now() + 3650 * 86_400_000),
    keySize: 2048,
    algorithm: 'sha256',
    extensions: [
      { name: 'basicConstraints', cA: false },
      {
        name: 'subjectAltName',
        altNames: [
          { type: 2, value: 'localhost' },
          { type: 7, ip: '127.0.0.1' },
        ],
      },
    ],
  });
  mkdirSync(CACHE_DIR, { recursive: true });
  writeFileSync(keyPath, pems.private);
  writeFileSync(certPath, pems.cert);
  return { key: pems.private, cert: pems.cert };
}

export interface ReplayServerOptions {
  file: string;
  port?: number;
  speed?: number;
  loop?: boolean;
  clock?: Clock;
  /** invoked once per control-endpoint state change (CLI logging hook) */
  onStateChange?: (state: PlaybackState) => void;
}

export interface ReplayServerHandle {
  app: FastifyInstance;
  playback: PlaybackClock;
  close(): Promise<void>;
  port: number;
}

interface ControlBody {
  action?: unknown;
  value?: unknown;
}

const SUBSET_ROUTES: ReadonlyArray<{ path: string; key: string }> = [
  { path: '/liveclientdata/activeplayer', key: 'activePlayer' },
  { path: '/liveclientdata/playerlist', key: 'allPlayers' },
  { path: '/liveclientdata/gamestats', key: 'gameData' },
  { path: '/liveclientdata/eventdata', key: 'events' },
];

export async function createReplayServer(opts: ReplayServerOptions): Promise<ReplayServerHandle> {
  const text = readFileSync(opts.file, 'utf8');
  const { records } = parseReplayLines(text.split('\n'));
  const player = new ReplayPlayer(records);
  const duration = player.duration();
  const loop = opts.loop === true;

  const clock: Clock = opts.clock ?? { now: () => Date.now() };
  const playback = new PlaybackClock(clock);
  if (opts.speed !== undefined) playback.setSpeed(opts.speed);

  const effectiveT = (): number => {
    const t = playback.t;
    if (!loop || duration <= 0 || t <= duration) return t;
    return t % duration;
  };

  const currentBody = (): Record<string, unknown> | null => {
    const body = player.bodyAt(ALL_GAME_DATA_PATH, effectiveT());
    return typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : null;
  };

  const notFound = (reply: FastifyReply): FastifyReply =>
    reply.code(404).send({ errorCode: 'RPC_ERROR', message: 'no replay data at current time' });

  const status = (): { t: number; playing: boolean; speed: number; duration: number } => {
    const state = playback.state;
    return { t: effectiveT(), playing: state.playing, speed: state.speed, duration };
  };

  const { key, cert } = await loadOrCreateCert();
  const app = Fastify({ https: { key, cert }, logger: false });

  app.get('/liveclientdata/allgamedata', async (_req, reply) => {
    const body = currentBody();
    return body === null ? notFound(reply) : body;
  });

  for (const { path, key: bodyKey } of SUBSET_ROUTES) {
    app.get(path, async (_req, reply) => {
      const body = currentBody();
      const subset = body?.[bodyKey];
      return subset === undefined || subset === null ? notFound(reply) : subset;
    });
  }

  app.post('/__replay/control', async (req, reply) => {
    const payload = (req.body ?? {}) as ControlBody;
    const value = typeof payload.value === 'number' && Number.isFinite(payload.value) ? payload.value : undefined;
    switch (payload.action) {
      case 'play':
        playback.play();
        break;
      case 'pause':
        playback.pause();
        break;
      case 'seek':
        if (value === undefined) return reply.code(400).send({ error: 'seek requires a numeric value' });
        playback.seek(value);
        break;
      case 'speed':
        if (value === undefined || value <= 0) {
          return reply.code(400).send({ error: 'speed requires a positive numeric value' });
        }
        playback.setSpeed(value);
        break;
      default:
        return reply.code(400).send({ error: 'action must be play|pause|seek|speed' });
    }
    opts.onStateChange?.(playback.state);
    return status();
  });

  app.get('/__replay/status', async () => status());

  await app.listen({ port: opts.port ?? 2999, host: '127.0.0.1' });
  const address = app.server.address();
  const port = typeof address === 'object' && address !== null ? address.port : (opts.port ?? 2999);

  return {
    app: app as unknown as FastifyInstance,
    playback,
    close: async () => {
      await app.close();
    },
    port,
  };
}
