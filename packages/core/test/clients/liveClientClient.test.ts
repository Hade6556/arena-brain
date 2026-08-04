import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AllGameDataSchema } from '@arena-brain/shared';
import type { LiveClientStatus, RawAllGameData } from '@arena-brain/shared';
import {
  LiveClientPoller,
  fetchAllGameData,
  fetchAllGameDataDetailed,
} from '../../src/clients/liveClientClient.js';
import type { FetchResult, LiveClientError } from '../../src/clients/liveClientClient.js';

const cherryData = (): RawAllGameData =>
  AllGameDataSchema.parse({ gameData: { gameMode: 'CHERRY', gameTime: 12 } });

const aramData = (): RawAllGameData =>
  AllGameDataSchema.parse({ gameData: { gameMode: 'ARAM', gameTime: 30 } });

const okResult = (data: RawAllGameData): FetchResult => ({ ok: true, data });
const errResult = (error: LiveClientError): FetchResult => ({ ok: false, error });

describe('fetchAllGameDataDetailed', () => {
  let server: Server | null = null;
  let baseUrl = '';

  async function serve(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<void> {
    server = createServer(handler);
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  }

  afterEach(async () => {
    const s = server;
    server = null;
    if (s !== null) {
      s.closeAllConnections();
      await new Promise<void>((resolve) => s.close(() => resolve()));
    }
  });

  it('returns ok with parsed data on a healthy response', async () => {
    await serve((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ gameData: { gameMode: 'CHERRY', gameTime: 42 } }));
    });
    const result = await fetchAllGameDataDetailed(baseUrl);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data.gameData.gameMode).toBe('CHERRY');
  });

  it('requests the allgamedata path', async () => {
    const paths: string[] = [];
    await serve((req, res) => {
      paths.push(req.url ?? '');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{}');
    });
    await fetchAllGameDataDetailed(baseUrl);
    expect(paths).toEqual(['/liveclientdata/allgamedata']);
  });

  it('reports invalid-url for a base URL the URL ctor rejects', async () => {
    const result = await fetchAllGameDataDetailed('not-a-url');
    expect(result).toMatchObject({ ok: false, error: { code: 'invalid-url' } });
  });

  it('reports connect when nothing is listening', async () => {
    // Bind then release a port so we know it is closed.
    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const port = (probe.address() as AddressInfo).port;
    await new Promise<void>((resolve) => probe.close(() => resolve()));

    const result = await fetchAllGameDataDetailed(`http://127.0.0.1:${port}`, 2000);
    expect(result).toMatchObject({ ok: false, error: { code: 'connect' } });
    if (!result.ok) expect(result.error.message).toMatch(/ECONNREFUSED/);
  });

  it('reports timeout when the server never responds', async () => {
    await serve(() => {
      /* deliberately never respond */
    });
    const result = await fetchAllGameDataDetailed(baseUrl, 80);
    expect(result).toMatchObject({ ok: false, error: { code: 'timeout' } });
    if (!result.ok) expect(result.error.message).toContain('80ms');
  });

  it('reports http-status with the status code in the message', async () => {
    await serve((_req, res) => {
      res.writeHead(503);
      res.end('nope');
    });
    const result = await fetchAllGameDataDetailed(baseUrl);
    expect(result).toMatchObject({ ok: false, error: { code: 'http-status' } });
    if (!result.ok) expect(result.error.message).toContain('503');
  });

  it('reports body-read when the connection dies mid-body', async () => {
    // Headers + a partial body reach the client, then the socket dies. Node emits
    // neither req 'error' nor res 'error' here — only 'close' — so this also proves
    // the fetch cannot hang forever on a truncated response.
    await serve((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': '4096' });
      res.flushHeaders();
      res.write('{"gameData"');
      setTimeout(() => res.socket?.destroy(), 20);
    });
    const result = await fetchAllGameDataDetailed(baseUrl, 2000);
    expect(result).toMatchObject({ ok: false, error: { code: 'body-read' } });
  });

  it('reports invalid-json for a non-JSON body', async () => {
    await serve((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('<html>not json</html>');
    });
    const result = await fetchAllGameDataDetailed(baseUrl);
    expect(result).toMatchObject({ ok: false, error: { code: 'invalid-json' } });
  });

  it('reports schema when the payload is valid JSON of the wrong shape', async () => {
    await serve((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('123');
    });
    const result = await fetchAllGameDataDetailed(baseUrl);
    expect(result).toMatchObject({ ok: false, error: { code: 'schema' } });
    if (!result.ok) expect(result.error.message.length).toBeGreaterThan(0);
  });

  it('fetchAllGameData still collapses every failure to null and passes data through', async () => {
    await serve((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ gameData: { gameMode: 'CHERRY', gameTime: 7 } }));
    });
    const good = await fetchAllGameData(baseUrl);
    expect(good?.gameData.gameTime).toBe(7);
    expect(await fetchAllGameData('not-a-url')).toBeNull();
  });
});

describe('LiveClientPoller', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function makePoller(intervalMs = 1000) {
    let response: RawAllGameData | null = null;
    let fetchCount = 0;
    const poller = new LiveClientPoller({
      baseUrl: 'https://127.0.0.1:2999',
      intervalMs,
      clock: { now: () => Date.now() },
      fetchImpl: async () => {
        fetchCount += 1;
        return response;
      },
    });
    const statuses: LiveClientStatus[] = [];
    const dataEvents: RawAllGameData[] = [];
    poller.on('status', (s: LiveClientStatus) => statuses.push(s));
    poller.on('data', (d: RawAllGameData) => dataEvents.push(d));
    return {
      poller,
      statuses,
      dataEvents,
      setResponse: (r: RawAllGameData | null) => {
        response = r;
      },
      getFetchCount: () => fetchCount,
    };
  }

  function makeDetailedPoller(intervalMs = 1000) {
    let result: FetchResult = errResult({ code: 'connect', message: 'nothing yet' });
    let fetchCount = 0;
    const poller = new LiveClientPoller({
      baseUrl: 'https://127.0.0.1:2999',
      intervalMs,
      clock: { now: () => Date.now() },
      fetchDetailedImpl: async () => {
        fetchCount += 1;
        return result;
      },
    });
    const statuses: LiveClientStatus[] = [];
    const dataEvents: RawAllGameData[] = [];
    const errors: LiveClientError[] = [];
    poller.on('status', (s: LiveClientStatus) => statuses.push(s));
    poller.on('data', (d: RawAllGameData) => dataEvents.push(d));
    poller.on('error', (e: LiveClientError) => errors.push(e));
    return {
      poller,
      statuses,
      dataEvents,
      errors,
      setResult: (r: FetchResult) => {
        result = r;
      },
      getFetchCount: () => fetchCount,
    };
  }

  it('emits waiting -> wrong-mode -> live with cadence following state', async () => {
    const h = makePoller(1000);
    h.poller.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.statuses).toEqual(['waiting']);
    expect(h.dataEvents).toHaveLength(0);

    // waiting retries every 3000ms
    await vi.advanceTimersByTimeAsync(2999);
    expect(h.getFetchCount()).toBe(1);
    h.setResponse(aramData());
    await vi.advanceTimersByTimeAsync(1);
    expect(h.getFetchCount()).toBe(2);
    expect(h.statuses).toEqual(['waiting', 'wrong-mode']);

    // wrong-mode polls every 10000ms
    await vi.advanceTimersByTimeAsync(9999);
    expect(h.getFetchCount()).toBe(2);
    h.setResponse(cherryData());
    await vi.advanceTimersByTimeAsync(1);
    expect(h.getFetchCount()).toBe(3);
    expect(h.statuses).toEqual(['waiting', 'wrong-mode', 'live']);

    // live polls at intervalMs
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.getFetchCount()).toBe(4);
    expect(h.statuses).toEqual(['waiting', 'wrong-mode', 'live']);
    expect(h.dataEvents.length).toBeGreaterThanOrEqual(2);

    h.poller.stop();
  });

  it('only emits status on change', async () => {
    const h = makePoller(500);
    h.setResponse(cherryData());
    h.poller.start();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(500);
    await vi.advanceTimersByTimeAsync(500);
    expect(h.statuses).toEqual(['live']);
    expect(h.dataEvents).toHaveLength(3);
    h.poller.stop();
  });

  it('goes back to waiting when the endpoint disappears', async () => {
    const h = makePoller(500);
    h.setResponse(cherryData());
    h.poller.start();
    await vi.advanceTimersByTimeAsync(0);
    h.setResponse(null);
    await vi.advanceTimersByTimeAsync(500);
    expect(h.statuses).toEqual(['live', 'waiting']);
    h.poller.stop();
  });

  it('treats a throwing fetchImpl as waiting', async () => {
    const poller = new LiveClientPoller({
      baseUrl: 'https://127.0.0.1:2999',
      intervalMs: 500,
      clock: { now: () => Date.now() },
      fetchImpl: async () => {
        throw new Error('boom');
      },
    });
    const statuses: LiveClientStatus[] = [];
    poller.on('status', (s: LiveClientStatus) => statuses.push(s));
    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(statuses).toEqual(['waiting']);
    poller.stop();
  });

  it('stops polling after stop()', async () => {
    const h = makePoller(500);
    h.setResponse(cherryData());
    h.poller.start();
    await vi.advanceTimersByTimeAsync(0);
    const countAtStop = h.getFetchCount();
    h.poller.stop();
    await vi.advanceTimersByTimeAsync(60000);
    expect(h.getFetchCount()).toBe(countAtStop);
  });

  it('start() is idempotent while running', async () => {
    const h = makePoller(500);
    h.setResponse(cherryData());
    h.poller.start();
    h.poller.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.getFetchCount()).toBe(1);
    h.poller.stop();
  });

  it('emits the failure code on every failed tick and stops once data flows', async () => {
    const h = makeDetailedPoller(500);
    h.setResult(errResult({ code: 'timeout', message: 'no response within 1500ms' }));
    h.poller.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.errors).toEqual([{ code: 'timeout', message: 'no response within 1500ms' }]);
    expect(h.statuses).toEqual(['waiting']);

    // waiting cadence: a second failure re-emits 'error' but not 'status'
    h.setResult(errResult({ code: 'schema', message: 'gameData: bad' }));
    await vi.advanceTimersByTimeAsync(3000);
    expect(h.errors.map((e) => e.code)).toEqual(['timeout', 'schema']);
    expect(h.statuses).toEqual(['waiting']);

    h.setResult(okResult(cherryData()));
    await vi.advanceTimersByTimeAsync(3000);
    expect(h.statuses).toEqual(['waiting', 'live']);
    expect(h.dataEvents).toHaveLength(1);
    expect(h.errors).toHaveLength(2);

    // A successful tick emits no error at all.
    await vi.advanceTimersByTimeAsync(500);
    expect(h.errors).toHaveLength(2);
    h.poller.stop();
  });

  it('keeps status semantics unchanged for wrong-mode data (no error emitted)', async () => {
    const h = makeDetailedPoller(500);
    h.setResult(okResult(aramData()));
    h.poller.start();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(10000);
    expect(h.statuses).toEqual(['wrong-mode']);
    expect(h.errors).toEqual([]);
    expect(h.dataEvents).toHaveLength(2);
    h.poller.stop();
  });

  it('reports a throwing fetchDetailedImpl as a connect error', async () => {
    const poller = new LiveClientPoller({
      baseUrl: 'https://127.0.0.1:2999',
      intervalMs: 500,
      clock: { now: () => Date.now() },
      fetchDetailedImpl: async () => {
        throw new Error('boom');
      },
    });
    const errors: LiveClientError[] = [];
    const statuses: LiveClientStatus[] = [];
    poller.on('error', (e: LiveClientError) => errors.push(e));
    poller.on('status', (s: LiveClientStatus) => statuses.push(s));
    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(errors).toEqual([{ code: 'connect', message: 'boom' }]);
    expect(statuses).toEqual(['waiting']);
    poller.stop();
  });

  it('wraps a legacy fetchImpl null result as a connect error', async () => {
    const poller = new LiveClientPoller({
      baseUrl: 'https://127.0.0.1:2999',
      intervalMs: 500,
      clock: { now: () => Date.now() },
      fetchImpl: async () => null,
    });
    const errors: LiveClientError[] = [];
    poller.on('error', (e: LiveClientError) => errors.push(e));
    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(errors.map((e) => e.code)).toEqual(['connect']);
    poller.stop();
  });

  it('prefers fetchDetailedImpl when both injection points are supplied', async () => {
    let legacyCalls = 0;
    const poller = new LiveClientPoller({
      baseUrl: 'https://127.0.0.1:2999',
      intervalMs: 500,
      clock: { now: () => Date.now() },
      fetchImpl: async () => {
        legacyCalls += 1;
        return cherryData();
      },
      fetchDetailedImpl: async () => errResult({ code: 'http-status', message: 'HTTP 404' }),
    });
    const errors: LiveClientError[] = [];
    poller.on('error', (e: LiveClientError) => errors.push(e));
    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(legacyCalls).toBe(0);
    expect(errors.map((e) => e.code)).toEqual(['http-status']);
    poller.stop();
  });

  it('keeps polling when nobody listens for error (unhandled-error hazard)', async () => {
    const poller = new LiveClientPoller({
      baseUrl: 'https://127.0.0.1:2999',
      intervalMs: 500,
      clock: { now: () => Date.now() },
      fetchDetailedImpl: async () => errResult({ code: 'connect', message: 'down' }),
    });
    const statuses: LiveClientStatus[] = [];
    poller.on('status', (s: LiveClientStatus) => statuses.push(s));
    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(3000);
    await vi.advanceTimersByTimeAsync(3000);
    expect(statuses).toEqual(['waiting']);
    poller.stop();
  });
});
