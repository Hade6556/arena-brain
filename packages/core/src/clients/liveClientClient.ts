import { EventEmitter } from 'node:events';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { ALL_GAME_DATA_PATH, ARENA_GAME_MODE, AllGameDataSchema } from '@arena-brain/shared';
import type { Clock, LiveClientStatus, RawAllGameData } from '@arena-brain/shared';

const DEFAULT_TIMEOUT_MS = 1500;
const WAITING_RETRY_MS = 3000;
const WRONG_MODE_RETRY_MS = 10000;

/**
 * Why a poll failed. v0.1 collapsed all seven failure points to `null`, which made
 * the Windows field failure undiagnosable — "waiting" looked identical whether the
 * game was closed, the cert was rejected, or the payload had changed shape.
 */
export type LiveClientErrorCode =
  | 'invalid-url'
  | 'connect'
  | 'timeout'
  | 'http-status'
  | 'body-read'
  | 'invalid-json'
  | 'schema';

export interface LiveClientError {
  code: LiveClientErrorCode;
  message: string;
}

export type FetchResult =
  | { ok: true; data: RawAllGameData }
  | { ok: false; error: LiveClientError };

type BodyResult = { ok: true; text: string } | { ok: false; error: LiveClientError };

function errText(err: unknown): string {
  if (err instanceof Error) {
    const code = (err as NodeJS.ErrnoException).code;
    return code === undefined ? err.message : `${code}: ${err.message}`;
  }
  return String(err);
}

function fail(code: LiveClientErrorCode, message: string): { ok: false; error: LiveClientError } {
  return { ok: false, error: { code, message } };
}

/**
 * Fetch /liveclientdata/allgamedata, reporting a distinct code for every failure mode.
 */
export async function fetchAllGameDataDetailed(
  baseUrl: string,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<FetchResult> {
  let url: URL;
  try {
    url = new URL(ALL_GAME_DATA_PATH, baseUrl);
  } catch (err) {
    return fail('invalid-url', `bad base URL ${JSON.stringify(baseUrl)}: ${errText(err)}`);
  }

  const body = await new Promise<BodyResult>((resolve) => {
    let settled = false;
    // Set before req.destroy() so the resulting 'error' is reported as a timeout
    // rather than a connect failure.
    let destroyedByTimeout = false;
    // A socket failure after headers arrived is a truncated body, not a connect
    // failure — Node surfaces both on the request object.
    let responseStarted = false;
    const done = (value: BodyResult): void => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const failRequest = (err: unknown): BodyResult => {
      if (destroyedByTimeout) return fail('timeout', `no response within ${timeoutMs}ms`);
      if (responseStarted) return fail('body-read', errText(err));
      return fail('connect', errText(err));
    };
    try {
      const isHttps = url.protocol === 'https:';
      // rejectUnauthorized:false is scoped to this one request (Riot self-signed cert).
      const req = (isHttps ? httpsRequest : httpRequest)(
        url,
        isHttps ? { rejectUnauthorized: false } : {},
        (res) => {
          const status = res.statusCode ?? 0;
          if (status < 200 || status >= 300) {
            res.resume();
            done(fail('http-status', `HTTP ${status} from ${url.pathname}`));
            return;
          }
          responseStarted = true;
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => done({ ok: true, text: Buffer.concat(chunks).toString('utf8') }));
          res.on('error', (err) => done(fail('body-read', errText(err))));
        },
      );
      req.on('error', (err) => done(failRequest(err)));
      // Safety net: a destroyed request always closes, even if it never errors.
      req.on('close', () => done(failRequest(new Error('closed before the body was complete'))));
      req.setTimeout(timeoutMs, () => {
        destroyedByTimeout = true;
        req.destroy();
      });
      req.end();
    } catch (err) {
      done(fail('connect', errText(err)));
    }
  });

  if (!body.ok) return body;

  let json: unknown;
  try {
    json = JSON.parse(body.text);
  } catch (err) {
    return fail('invalid-json', errText(err));
  }

  const parsed = AllGameDataSchema.safeParse(json);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .slice(0, 3)
      .map((i) => `${i.path.join('.') || '<root>'}: ${i.message}`)
      .join('; ');
    return fail('schema', detail || 'payload did not match AllGameDataSchema');
  }
  return { ok: true, data: parsed.data };
}

export async function fetchAllGameData(
  baseUrl: string,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<RawAllGameData | null> {
  const result = await fetchAllGameDataDetailed(baseUrl, timeoutMs);
  return result.ok ? result.data : null;
}

export interface LiveClientPollerOptions {
  baseUrl: string;
  intervalMs: number;
  clock: Clock;
  /** Legacy coarse injection point; a null result is reported as code 'connect'. */
  fetchImpl?: (baseUrl: string) => Promise<RawAllGameData | null>;
  /** Preferred injection point — carries the failure code through to 'error'. */
  fetchDetailedImpl?: (baseUrl: string) => Promise<FetchResult>;
}

/**
 * Polls the Live Client Data API on a setTimeout chain whose cadence follows
 * the current status: waiting=3s, wrong-mode=10s, live=intervalMs.
 * Emits 'data' on every successful fetch, 'status' only on change, and 'error'
 * (LiveClientError) on every failed tick.
 */
export class LiveClientPoller extends EventEmitter {
  readonly clock: Clock;
  private readonly baseUrl: string;
  private readonly intervalMs: number;
  private readonly fetchDetailed: (baseUrl: string) => Promise<FetchResult>;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private status: LiveClientStatus | null = null;

  constructor(opts: LiveClientPollerOptions) {
    super();
    this.baseUrl = opts.baseUrl;
    this.intervalMs = opts.intervalMs;
    this.clock = opts.clock;
    const legacy = opts.fetchImpl;
    this.fetchDetailed =
      opts.fetchDetailedImpl ??
      (legacy !== undefined
        ? async (baseUrl: string): Promise<FetchResult> => {
            const data = await legacy(baseUrl);
            return data === null ? fail('connect', 'fetch returned no data') : { ok: true, data };
          }
        : (baseUrl: string): Promise<FetchResult> => fetchAllGameDataDetailed(baseUrl));
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    void this.tick();
  }

  stop(): void {
    this.running = false;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private async tick(): Promise<void> {
    this.timer = null;
    let result: FetchResult;
    try {
      result = await this.fetchDetailed(this.baseUrl);
    } catch (err) {
      result = fail('connect', errText(err));
    }
    if (!this.running) return;

    const data = result.ok ? result.data : null;
    let status: LiveClientStatus;
    let nextDelayMs: number;
    if (data === null) {
      status = 'waiting';
      nextDelayMs = WAITING_RETRY_MS;
    } else if (data.gameData.gameMode !== ARENA_GAME_MODE) {
      status = 'wrong-mode';
      nextDelayMs = WRONG_MODE_RETRY_MS;
    } else {
      status = 'live';
      nextDelayMs = this.intervalMs;
    }

    if (status !== this.status) {
      this.status = status;
      this.emit('status', status);
    }
    if (!result.ok) this.emitError(result.error);
    if (data !== null) this.emit('data', data);

    // A listener may call stop() synchronously during emit.
    if (!this.running) return;
    this.timer = setTimeout(() => {
      void this.tick();
    }, nextDelayMs);
  }

  /** Node throws on an unhandled 'error' emit, so a poll failure must stay silent
   *  when nobody is listening — polling has to survive it either way. */
  private emitError(error: LiveClientError): void {
    if (this.listenerCount('error') > 0) this.emit('error', error);
  }
}
