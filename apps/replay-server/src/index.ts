import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import type { PlaybackState } from '@arena-brain/replay';
import { createReplayServer } from './server.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_FILE = join(HERE, '..', '..', '..', 'fixtures', 'replays', 'synthetic-3x6.jsonl');

function logState(state: PlaybackState): void {
  console.log(`[replay] ${state.playing ? 'playing' : 'paused'} t=${Math.round(state.t)}ms speed=${state.speed}x`);
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      file: { type: 'string', default: DEFAULT_FILE },
      port: { type: 'string' },
      speed: { type: 'string' },
      loop: { type: 'boolean', default: false },
    },
  });

  const port = values.port === undefined ? undefined : Number(values.port);
  const speed = values.speed === undefined ? undefined : Number(values.speed);
  if (port !== undefined && !Number.isInteger(port)) throw new Error(`invalid --port: ${values.port}`);
  if (speed !== undefined && (!Number.isFinite(speed) || speed <= 0)) {
    throw new Error(`invalid --speed: ${values.speed}`);
  }

  const file = resolve(values.file);
  const server = await createReplayServer({
    file,
    port,
    speed,
    loop: values.loop,
    onStateChange: logState,
  });

  console.log(`[replay] serving ${file} at https://127.0.0.1:${server.port} loop=${String(values.loop)}`);
  server.playback.play();
  logState(server.playback.state);
}

main().catch((err: unknown) => {
  console.error('[replay] fatal:', err instanceof Error ? err.message : err);
  process.exit(1);
});
