/**
 * Phone mode ("companion") — a tiny LAN HTTP server that serves the built phone
 * page and streams the OverlayViewModel over SSE.
 *
 * Why: League in Exclusive Fullscreen hides every desktop overlay. Serving the
 * same UI to a phone on the same Wi-Fi keeps the advice visible without the
 * overlay window fighting the game for the screen.
 *
 * Constraints honoured here:
 *  - node:http only, ZERO new dependencies (no ws, no express).
 *  - never throws out of a request handler; a broken client can't kill the app.
 *  - `logger` is structural so the main-process Logger drops in without an import.
 */
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { createReadStream, statSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { extname, resolve, sep } from 'node:path';
import type { OverlayViewModel } from '@arena-brain/shared';

/** Structural subset of the main-process Logger (workstream 2) — no import needed. */
export interface CompanionLogger {
  info(scope: string, msg: string, data?: unknown): void;
  warn(scope: string, msg: string, data?: unknown): void;
  error(scope: string, msg: string, data?: unknown): void;
}

export interface CompanionServerOpts {
  port: number;
  /** directory holding the built renderer (phone.html + assets/) */
  assetRoot: string;
  logger?: CompanionLogger;
  /** reported by /healthz; defaults to the app version baked in below */
  version?: string;
}

const LOG_SCOPE = 'companion';
const DEFAULT_VERSION = '0.2.0';
const DEFAULT_PORT = 17878;
/** port, port+1 .. port+PORT_FALLBACK_TRIES */
const PORT_FALLBACK_TRIES = 9;
const SSE_PING_MS = 15_000;
const SSE_RETRY_MS = 2000;
const INDEX_FILE = 'phone.html';

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.map': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
};

function contentTypeFor(file: string): string {
  return CONTENT_TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream';
}

function errorCode(err: unknown): string {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { code?: unknown }).code;
    if (typeof code === 'string') return code;
  }
  return '';
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function sanitizePort(port: number): number {
  return Number.isInteger(port) && port >= 0 && port <= 65535 ? port : DEFAULT_PORT;
}

/** Every non-internal IPv4 address as a phone-openable URL. */
export function lanUrls(port: number): string[] {
  const out = new Set<string>();
  let ifaces: ReturnType<typeof networkInterfaces>;
  try {
    ifaces = networkInterfaces();
  } catch {
    return [];
  }
  for (const list of Object.values(ifaces)) {
    if (!list) continue;
    for (const info of list) {
      if (info.internal) continue;
      // family is 'IPv4' on modern node, 4 on older runtimes — accept both
      const family = String(info.family);
      if (family !== 'IPv4' && family !== '4') continue;
      if (!info.address) continue;
      out.add(`http://${info.address}:${port}`);
    }
  }
  return [...out];
}

export class CompanionServer {
  private readonly assetRoot: string;
  private readonly logger: CompanionLogger | undefined;
  private readonly version: string;
  private readonly requestedPort: number;
  private readonly server: Server;
  private readonly clients = new Set<ServerResponse>();

  private lastVm: OverlayViewModel | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private startPromise: Promise<{ port: number }> | null = null;
  private boundPort = 0;
  private listening = false;

  constructor(opts: CompanionServerOpts) {
    this.assetRoot = resolve(opts.assetRoot);
    this.logger = opts.logger;
    this.version = opts.version ?? DEFAULT_VERSION;
    this.requestedPort = sanitizePort(opts.port);
    this.server = createServer((req, res) => {
      this.handle(req, res);
    });
    // a malformed request must never bubble into an uncaught exception
    this.server.on('clientError', (_err, socket) => {
      try {
        socket.destroy();
      } catch {
        /* degrade */
      }
    });
  }

  get port(): number {
    return this.boundPort;
  }

  get clientCount(): number {
    return this.clients.size;
  }

  async start(): Promise<{ port: number }> {
    if (this.listening) return { port: this.boundPort };
    // a settings save that restarts the server must not race a second listen()
    if (this.startPromise !== null) return this.startPromise;
    this.startPromise = this.startInternal();
    try {
      return await this.startPromise;
    } finally {
      this.startPromise = null;
    }
  }

  private async startInternal(): Promise<{ port: number }> {
    const base = this.requestedPort;
    let lastErr: unknown = null;
    // port 0 means "ephemeral" — the OS always finds one, no fallback needed
    const tries = base === 0 ? 0 : PORT_FALLBACK_TRIES;

    for (let i = 0; i <= tries; i += 1) {
      const candidate = base === 0 ? 0 : base + i;
      if (candidate > 65535) break;
      try {
        await this.listenOnce(candidate);
        this.listening = true;
        this.boundPort = this.readBoundPort(candidate);
        this.startPinger();
        this.log('info', `listening on 0.0.0.0:${String(this.boundPort)}`, {
          requested: base,
          urls: lanUrls(this.boundPort),
        });
        return { port: this.boundPort };
      } catch (err) {
        lastErr = err;
        if (errorCode(err) !== 'EADDRINUSE') break;
        this.log('warn', `port ${String(candidate)} in use, trying next`);
      }
    }

    const detail = lastErr === null ? 'unknown error' : errorMessage(lastErr);
    const range = base === 0 ? '0' : `${String(base)}..${String(base + tries)}`;
    const message = `companion server failed to bind port ${range}: ${detail}`;
    this.log('error', message);
    throw new Error(message);
  }

  async stop(): Promise<void> {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    for (const res of this.clients) {
      try {
        res.end();
      } catch {
        /* degrade */
      }
    }
    this.clients.clear();
    if (!this.listening) return;
    this.listening = false;
    await new Promise<void>((done) => {
      this.server.close(() => {
        done();
      });
      try {
        this.server.closeAllConnections();
      } catch {
        /* older runtimes: sockets drain on their own */
      }
    });
    this.log('info', `stopped (was on port ${String(this.boundPort)})`);
    this.boundPort = 0;
  }

  /** Cache + fan out the latest view-model to every connected phone. */
  pushVm(vm: OverlayViewModel): void {
    this.lastVm = vm;
    if (this.clients.size === 0) return;
    const frame = this.encodeVm(vm);
    if (frame === null) return;
    for (const res of [...this.clients]) {
      this.writeFrame(res, frame);
    }
  }

  // --- internals -------------------------------------------------------------

  private listenOnce(port: number): Promise<void> {
    return new Promise<void>((done, fail) => {
      const onError = (err: unknown): void => {
        this.server.removeListener('listening', onListening);
        fail(err);
      };
      const onListening = (): void => {
        this.server.removeListener('error', onError);
        done();
      };
      this.server.once('error', onError);
      this.server.once('listening', onListening);
      this.server.listen(port, '0.0.0.0');
    });
  }

  private readBoundPort(fallback: number): number {
    const addr = this.server.address();
    if (addr !== null && typeof addr === 'object' && typeof addr.port === 'number') return addr.port;
    return fallback;
  }

  private startPinger(): void {
    if (this.pingTimer) return;
    this.pingTimer = setInterval(() => {
      for (const res of [...this.clients]) {
        this.writeFrame(res, ': ping\n\n');
      }
    }, SSE_PING_MS);
    // never hold the process open just to ping
    this.pingTimer.unref?.();
  }

  private encodeVm(vm: OverlayViewModel): string | null {
    try {
      return `data: ${JSON.stringify(vm)}\n\n`;
    } catch (err) {
      this.log('warn', `failed to serialize vm: ${errorMessage(err)}`);
      return null;
    }
  }

  private writeFrame(res: ServerResponse, frame: string): void {
    try {
      if (res.writableEnded || res.destroyed) {
        this.clients.delete(res);
        return;
      }
      res.write(frame);
    } catch {
      this.clients.delete(res);
    }
  }

  private handle(req: IncomingMessage, res: ServerResponse): void {
    let pathname: string;
    try {
      const url = new URL(req.url ?? '/', 'http://companion.local');
      pathname = decodeURIComponent(url.pathname);
    } catch {
      this.plain(res, 400, 'Bad request');
      return;
    }

    try {
      res.setHeader('Access-Control-Allow-Origin', '*');
      const method = req.method ?? 'GET';
      if (method !== 'GET' && method !== 'HEAD') {
        this.plain(res, 405, 'Method not allowed');
        return;
      }
      if (pathname === '/events') {
        this.handleEvents(req, res);
        return;
      }
      if (pathname === '/healthz') {
        this.handleHealth(res, method);
        return;
      }
      if (pathname === '/' || pathname === `/${INDEX_FILE}` || pathname === '/index.html') {
        this.serveAsset(INDEX_FILE, res, method, true);
        return;
      }
      this.serveAsset(pathname, res, method, false);
    } catch (err) {
      this.log('error', `request handler crashed for ${pathname}: ${errorMessage(err)}`);
      this.plain(res, 500, 'Internal error');
    }
  }

  private handleHealth(res: ServerResponse, method: string): void {
    const body = JSON.stringify({
      ok: true,
      version: this.version,
      clients: this.clients.size,
      hasVm: this.lastVm !== null,
    });
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': Buffer.byteLength(body),
      'cache-control': 'no-store',
    });
    res.end(method === 'HEAD' ? undefined : body);
  }

  private handleEvents(req: IncomingMessage, res: ServerResponse): void {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'access-control-allow-origin': '*',
      // defensive: stops any intermediate proxy from buffering the stream
      'x-accel-buffering': 'no',
    });
    try {
      req.socket.setNoDelay(true);
      req.socket.setKeepAlive(true);
    } catch {
      /* degrade */
    }

    res.write(`retry: ${String(SSE_RETRY_MS)}\n\n`);
    this.clients.add(res);
    this.log('info', `phone connected (${String(this.clients.size)} total)`);

    if (this.lastVm !== null) {
      const frame = this.encodeVm(this.lastVm);
      if (frame !== null) this.writeFrame(res, frame);
    }

    const cleanup = (): void => {
      if (this.clients.delete(res)) {
        this.log('info', `phone disconnected (${String(this.clients.size)} left)`);
      }
    };
    req.on('close', cleanup);
    req.on('error', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);
  }

  /**
   * Resolve a URL path inside assetRoot. Returns null for anything that escapes
   * the root (../, absolute paths, NUL bytes) — the traversal guard.
   */
  private resolveAsset(pathname: string): string | null {
    if (pathname.includes('\0')) return null;
    const rel = pathname.replace(/^[/\\]+/, '');
    if (rel.length === 0) return null;
    const target = resolve(this.assetRoot, rel);
    const rootPrefix = this.assetRoot.endsWith(sep) ? this.assetRoot : this.assetRoot + sep;
    if (!target.startsWith(rootPrefix)) return null;
    return target;
  }

  private serveAsset(pathname: string, res: ServerResponse, method: string, isIndex: boolean): void {
    const file = this.resolveAsset(pathname);
    if (file === null) {
      this.log('warn', `rejected path outside asset root: ${pathname}`);
      this.plain(res, 403, 'Forbidden');
      return;
    }

    let size: number | null = null;
    try {
      const st = statSync(file);
      if (st.isFile()) size = st.size;
    } catch {
      size = null;
    }

    if (size === null) {
      if (isIndex) {
        this.serveMissingBundleNotice(res, method);
        return;
      }
      this.plain(res, 404, 'Not found');
      return;
    }

    res.writeHead(200, {
      'content-type': contentTypeFor(file),
      'content-length': size,
      'cache-control': 'no-cache',
    });
    if (method === 'HEAD') {
      res.end();
      return;
    }
    const stream = createReadStream(file);
    stream.on('error', (err: unknown) => {
      this.log('warn', `read failed for ${file}: ${errorMessage(err)}`);
      res.end();
    });
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  }

  /** Dev mode: the renderer was never built. Explain instead of 404ing. */
  private serveMissingBundleNotice(res: ServerResponse, method: string): void {
    const body = [
      'ArenaBrain phone mode is running, but the phone UI bundle is missing.',
      '',
      `Looked in: ${this.assetRoot}`,
      '',
      'Build the renderer, then reload this page:',
      '  pnpm --filter @arena-brain/overlay build',
      '',
      `Live data is still available at /events and /healthz (version ${this.version}).`,
      '',
    ].join('\n');
    this.plain(res, 200, body, method);
  }

  private plain(res: ServerResponse, status: number, body: string, method = 'GET'): void {
    try {
      const text = body.endsWith('\n') ? body : `${body}\n`;
      res.writeHead(status, {
        'content-type': 'text/plain; charset=utf-8',
        'content-length': Buffer.byteLength(text),
        'cache-control': 'no-store',
      });
      res.end(method === 'HEAD' ? undefined : text);
    } catch {
      try {
        res.end();
      } catch {
        /* degrade */
      }
    }
  }

  private log(level: 'info' | 'warn' | 'error', msg: string, data?: unknown): void {
    try {
      this.logger?.[level](LOG_SCOPE, msg, data);
    } catch {
      /* a broken logger must never take the server down */
    }
  }
}
