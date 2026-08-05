import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { acquireSentinel, packagedAppRunning, SENTINEL_BODY } from '../src/main/singleInstance.js';

// fixed test port well away from the real sentinel; sequential tests
const PORT = 27_811;

const open: Server[] = [];
afterEach(async () => {
  await Promise.all(
    open.splice(0).map(
      (s) =>
        new Promise<void>((resolve) => {
          try {
            s.close(() => resolve());
          } catch {
            resolve();
          }
        }),
    ),
  );
});

describe('acquireSentinel', () => {
  it('first instance acquires; a second sees other-instance', async () => {
    const first = await acquireSentinel(PORT);
    expect(first.status).toBe('acquired');
    if (first.server) open.push(first.server);

    const second = await acquireSentinel(PORT);
    expect(second.status).toBe('other-instance');
    expect(second.server).toBeUndefined();
  });

  it("a stranger's service on the port is NOT treated as another instance", async () => {
    const stranger = createServer((_req, res) => {
      res.writeHead(200);
      res.end('definitely not that overlay');
    });
    await new Promise<void>((resolve) => stranger.listen(PORT, '127.0.0.1', resolve));
    open.push(stranger);

    const result = await acquireSentinel(PORT);
    expect(result.status).toBe('foreign-port');
  });

  it('the sentinel answers with its signature', async () => {
    const first = await acquireSentinel(PORT);
    if (first.server) open.push(first.server);
    const res = await fetch(`http://127.0.0.1:${PORT}/`);
    expect(await res.text()).toContain(SENTINEL_BODY);
  });
});

describe('packagedAppRunning', () => {
  it('resolves a boolean and never throws', async () => {
    const running = await packagedAppRunning();
    expect(typeof running).toBe('boolean');
  });
});
