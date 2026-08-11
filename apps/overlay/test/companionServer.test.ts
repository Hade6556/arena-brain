import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import type { IncomingMessage, Server } from 'node:http';
import { get as httpGet, request as httpRequest } from 'node:http';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { OverlayViewModel } from '@arena-brain/shared';

const osState = vi.hoisted(() => ({
  ifaces: null as Record<string, unknown> | null,
}));

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>();
  return {
    ...actual,
    default: actual,
    networkInterfaces: () => osState.ifaces ?? actual.networkInterfaces(),
  };
});

const { CompanionServer, lanUrls } = await import('../src/main/companionServer.js');

// --- fixtures ---------------------------------------------------------------

const VM_A: OverlayViewModel = {
  status: { liveClient: 'live', statsSource: 'snapshot', ocr: 'idle' },
  phase: 'SHOP',
  round: { estimate: 3, confidence: 'high' },
  me: { championName: 'Ashe', gold: 1500, level: 7 },
  enemyIntel: null,
  offerPanel: null,
  goldPlan: null,
  toasts: [],
};

const VM_B: OverlayViewModel = { ...VM_A, phase: 'COMBAT', toasts: ['second frame'] };

// --- helpers ----------------------------------------------------------------

type Companion = InstanceType<typeof CompanionServer>;

const cleanups: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  osState.ifaces = null;
  for (const fn of cleanups.splice(0).reverse()) {
    await fn();
  }
});

function track(server: Companion): Companion {
  cleanups.push(() => server.stop());
  return server;
}

function tempAssetRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'arena-companion-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function occupyPort(): Promise<{ port: number; server: Server }> {
  return new Promise((resolve, reject) => {
    const server = createServer((_req, res) => res.end('blocker'));
    server.once('error', reject);
    server.listen(0, '0.0.0.0', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr !== null ? addr.port : 0;
      cleanups.push(
        () =>
          new Promise<void>((done) => {
            server.close(() => done());
            server.closeAllConnections();
          }),
      );
      resolve({ port, server });
    });
  });
}

/**
 * Bind-then-close probe: answers "was this port released?" — a question about
 * the past, which a probe answers soundly.
 *
 * It does NOT soundly answer "will this port still be free when someone else
 * binds it?"; use occupySpecificPort for that.
 */
function isPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once('error', () => resolve(false));
    probe.listen(port, '0.0.0.0', () => {
      probe.close(() => resolve(true));
    });
  });
}

/**
 * Take a SPECIFIC port and hold it for the rest of the test. False when
 * something outside the test already owns it.
 *
 * Deliberately not a bind-then-close probe. The previous port-fallback test
 * asked "is port+1 free?" by binding and immediately releasing it, then
 * asserted the server would land there — but the release reopens the gap, and
 * on Windows these ephemeral-range ports get reassigned inside it. A port this
 * test still holds cannot be taken away underneath the assertion.
 */
function occupySpecificPort(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer((_req, res) => res.end('blocker'));
    server.once('error', () => resolve(false));
    server.listen(port, '0.0.0.0', () => {
      cleanups.push(
        () =>
          new Promise<void>((done) => {
            server.close(() => done());
            server.closeAllConnections();
          }),
      );
      resolve(true);
    });
  });
}

interface RawResponse {
  status: number;
  body: string;
  headers: IncomingMessage['headers'];
}

/** Raw request so the path is sent verbatim (no client-side normalisation). */
function rawGet(port: number, path: string): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, method: 'GET' }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => {
        body += chunk;
      });
      res.on('end', () => {
        resolve({ status: res.statusCode ?? 0, body, headers: res.headers });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

/** An open SSE connection that buffers decoded `data:` payloads. */
class SseClient {
  readonly frames: string[] = [];
  private buffer = '';
  private req: ReturnType<typeof httpGet> | null = null;
  private readonly waiters: Array<{ count: number; resolve: () => void }> = [];

  static open(port: number, path = '/events'): Promise<SseClient> {
    const client = new SseClient();
    return new Promise((resolve, reject) => {
      const req = httpGet({ host: '127.0.0.1', port, path }, (res) => {
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => client.ingest(chunk));
        resolve(client);
      });
      client.req = req;
      req.on('error', reject);
      cleanups.push(() => client.close());
    });
  }

  private ingest(chunk: string): void {
    this.buffer += chunk;
    let sep = this.buffer.indexOf('\n\n');
    while (sep !== -1) {
      const block = this.buffer.slice(0, sep);
      this.buffer = this.buffer.slice(sep + 2);
      const data = block
        .split('\n')
        .filter((line) => line.startsWith('data: '))
        .map((line) => line.slice('data: '.length))
        .join('\n');
      if (data.length > 0) {
        this.frames.push(data);
        for (const waiter of this.waiters.splice(0)) {
          if (this.frames.length >= waiter.count) waiter.resolve();
          else this.waiters.push(waiter);
        }
      }
      sep = this.buffer.indexOf('\n\n');
    }
  }

  waitForFrames(count: number, timeoutMs = 3000): Promise<void> {
    if (this.frames.length >= count) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`timed out waiting for ${count} SSE frames (got ${this.frames.length})`));
      }, timeoutMs);
      this.waiters.push({
        count,
        resolve: () => {
          clearTimeout(timer);
          resolve();
        },
      });
    });
  }

  close(): void {
    this.req?.destroy();
    this.req = null;
  }
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('condition not met in time');
    await new Promise((r) => setTimeout(r, 10));
  }
}

// --- tests ------------------------------------------------------------------

describe('CompanionServer port binding', () => {
  it('scans upward past a run of occupied ports', async () => {
    // Hold a contiguous run, not just one port, so this proves the scan keeps
    // walking rather than only handling a single collision. Every port here
    // stays bound until afterEach, so "occupied" is a fact for the whole test
    // and the assertions below cannot race the OS for them.
    const blocked = await occupyPort();
    const held = new Set<number>([blocked.port]);
    for (const candidate of [blocked.port + 1, blocked.port + 2]) {
      if (await occupySpecificPort(candidate)) held.add(candidate);
    }

    const server = track(new CompanionServer({ port: blocked.port, assetRoot: tempAssetRoot() }));
    const { port } = await server.start();

    for (const taken of held) expect(port).not.toBe(taken);
    expect(port).toBeGreaterThan(blocked.port);
    expect(port).toBeLessThanOrEqual(blocked.port + 9);
    expect(server.port).toBe(port);
  });

  it('start() is idempotent and stop() releases the port', async () => {
    const server = track(new CompanionServer({ port: 0, assetRoot: tempAssetRoot() }));
    const first = await server.start();
    const second = await server.start();
    expect(second.port).toBe(first.port);
    expect(first.port).toBeGreaterThan(0);

    await server.stop();
    expect(server.port).toBe(0);
    await expect(isPortFree(first.port)).resolves.toBe(true);
  });
});

describe('CompanionServer static assets', () => {
  async function serveFixture(): Promise<{ server: Companion; port: number; root: string }> {
    const root = tempAssetRoot();
    writeFileSync(
      join(root, 'phone.html'),
      '<!doctype html><html><head><script type="module" src="./assets/phone-abc123.js"></script></head><body><div id="root"></div></body></html>',
    );
    mkdirSync(join(root, 'assets'));
    writeFileSync(join(root, 'assets', 'phone-abc123.js'), 'export const phone = 1;\n');
    const server = track(new CompanionServer({ port: 0, assetRoot: root }));
    const { port } = await server.start();
    return { server, port, root };
  }

  it('serves phone.html at /', async () => {
    const { port } = await serveFixture();
    const res = await rawGet(port, '/');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.body).toContain('phone-abc123.js');
    expect(res.headers['access-control-allow-origin']).toBe('*');
  });

  it('serves nested assets with a sane content-type', async () => {
    const { port } = await serveFixture();
    const res = await rawGet(port, '/assets/phone-abc123.js');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('javascript');
    expect(res.body).toContain('export const phone');
  });

  it('rejects path traversal instead of serving files outside the asset root', async () => {
    const { port } = await serveFixture();
    for (const path of [
      '/../../package.json',
      '/../../../etc/passwd',
      '/%2e%2e/%2e%2e/package.json',
      '/assets/../../package.json',
      // %2f survives URL normalisation, so this one exercises the explicit guard
      '/..%2f..%2fpackage.json',
    ]) {
      const res = await rawGet(port, path);
      expect([400, 403, 404]).toContain(res.status);
      expect(res.body).not.toContain('"name"');
      expect(res.body).not.toContain('arena-brain');
    }
    // the resolve()+startsWith guard (not just URL normalisation) must be live
    expect((await rawGet(port, '/..%2f..%2fpackage.json')).status).toBe(403);
  });

  it('404s unknown assets but explains itself when the bundle is missing', async () => {
    const { port } = await serveFixture();
    expect((await rawGet(port, '/assets/nope.js')).status).toBe(404);

    const empty = track(new CompanionServer({ port: 0, assetRoot: join(tempAssetRoot(), 'gone') }));
    const started = await empty.start();
    const res = await rawGet(started.port, '/');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/plain');
    expect(res.body).toContain('pnpm --filter @arena-brain/overlay build');
  });
});

describe('CompanionServer SSE', () => {
  it('replays the cached vm on connect and broadcasts later pushes', async () => {
    const server = track(new CompanionServer({ port: 0, assetRoot: tempAssetRoot() }));
    const { port } = await server.start();

    server.pushVm(VM_A);

    const client = await SseClient.open(port);
    await client.waitForFrames(1);
    expect(JSON.parse(client.frames[0] ?? 'null')).toEqual(VM_A);

    await waitFor(() => server.clientCount === 1);
    server.pushVm(VM_B);
    await client.waitForFrames(2);
    expect(JSON.parse(client.frames[1] ?? 'null')).toEqual(VM_B);
  });

  it('reports SSE headers and drops clients on disconnect', async () => {
    const server = track(new CompanionServer({ port: 0, assetRoot: tempAssetRoot() }));
    const { port } = await server.start();
    expect(server.clientCount).toBe(0);

    const headers = await new Promise<IncomingMessage['headers']>((resolve, reject) => {
      const req = httpGet({ host: '127.0.0.1', port, path: '/events' }, (res) => {
        resolve(res.headers);
        res.resume();
        setTimeout(() => req.destroy(), 20);
      });
      req.on('error', () => {
        /* destroyed on purpose */
      });
      setTimeout(() => reject(new Error('no SSE response')), 2000);
    });
    expect(headers['content-type']).toContain('text/event-stream');
    expect(headers['cache-control']).toContain('no-cache');
    expect(headers['connection']).toBe('keep-alive');

    await waitFor(() => server.clientCount === 0);
  });

  it('pushVm before any client connects does not throw', async () => {
    const server = track(new CompanionServer({ port: 0, assetRoot: tempAssetRoot() }));
    await server.start();
    expect(() => server.pushVm(VM_A)).not.toThrow();
    expect(server.clientCount).toBe(0);
  });
});

describe('CompanionServer /healthz', () => {
  it('returns the health shape the release gate probes', async () => {
    const server = track(new CompanionServer({ port: 0, assetRoot: tempAssetRoot(), version: '9.9.9' }));
    const { port } = await server.start();

    const before = await rawGet(port, '/healthz');
    expect(before.status).toBe(200);
    expect(before.headers['content-type']).toContain('application/json');
    expect(JSON.parse(before.body)).toEqual({
      ok: true,
      version: '9.9.9',
      clients: 0,
      hasVm: false,
    });

    server.pushVm(VM_A);
    const client = await SseClient.open(port);
    await client.waitForFrames(1);

    const after = JSON.parse((await rawGet(port, '/healthz')).body) as Record<string, unknown>;
    expect(after['hasVm']).toBe(true);
    expect(after['clients']).toBe(1);
  });
});

describe('lanUrls', () => {
  it('maps non-internal IPv4 interfaces to http URLs', () => {
    osState.ifaces = {
      lo0: [{ address: '127.0.0.1', family: 'IPv4', internal: true }],
      en0: [
        { address: '192.168.1.23', family: 'IPv4', internal: false },
        { address: 'fe80::1', family: 'IPv6', internal: false },
      ],
      en1: [{ address: '10.0.0.7', family: 'IPv4', internal: false }],
    };
    expect(lanUrls(17878)).toEqual(['http://192.168.1.23:17878', 'http://10.0.0.7:17878']);
  });

  it('tolerates the legacy numeric family and empty interface lists', () => {
    osState.ifaces = {
      en0: [{ address: '192.168.4.4', family: 4, internal: false }],
      down: undefined,
    };
    expect(lanUrls(1234)).toEqual(['http://192.168.4.4:1234']);
  });

  it('returns well-formed URLs for the real host interfaces', () => {
    for (const url of lanUrls(17878)) {
      expect(url).toMatch(/^http:\/\/\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}:17878$/);
      expect(url).not.toContain('127.0.0.1');
    }
  });
});
