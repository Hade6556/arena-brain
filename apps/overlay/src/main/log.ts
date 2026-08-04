import { appendFileSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Crash-proof file logger for the Electron main process.
 *
 * Deliberately imports NOTHING from electron so it can be unit-tested under
 * plain node (vitest). The caller supplies the directory.
 *
 * Contract: logging must NEVER throw. A broken disk, a read-only directory or
 * a circular payload degrades the log line, never the app. v0.1.0 shipped with
 * zero logging and the field failure could only be diagnosed by source audit —
 * that must not happen again.
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface Logger {
  log(level: LogLevel, scope: string, msg: string, data?: unknown): void;
  debug(scope: string, msg: string, data?: unknown): void;
  info(scope: string, msg: string, data?: unknown): void;
  warn(scope: string, msg: string, data?: unknown): void;
  error(scope: string, msg: string, data?: unknown): void;
  /** Most recent lines from the in-memory ring, oldest first. */
  tail(lines?: number): string[];
  readonly filePath: string;
}

export interface LoggerOptions {
  dir: string;
  /** base file name without extension; default 'main' -> main.log */
  name?: string;
  /** rotate when the file reaches this size; default 5MB */
  maxBytes?: number;
}

const DEFAULT_NAME = 'main';
const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;
const RING_CAPACITY = 200;
const DEFAULT_TAIL = 100;

function serializeError(err: Error): { name: string; message: string; stack?: string } {
  return {
    name: err.name,
    message: err.message,
    ...(err.stack !== undefined ? { stack: err.stack } : {}),
  };
}

/** JSON with Errors expanded; falls back to String(data) on circular/unserializable input. */
export function serializeData(data: unknown): string {
  if (data instanceof Error) {
    try {
      return JSON.stringify(serializeError(data));
    } catch {
      return String(data);
    }
  }
  try {
    const json = JSON.stringify(data, (_key, value: unknown) =>
      value instanceof Error ? serializeError(value) : value,
    );
    return json === undefined ? String(data) : json;
  } catch {
    // circular structures, BigInt, hostile toJSON, ...
    try {
      return String(data);
    } catch {
      return '[unserializable]';
    }
  }
}

/** "2026-08-04T12:00:00.000Z INFO [scope] message | {"k":1}" */
export function formatLine(level: LogLevel, scope: string, msg: string, data?: unknown): string {
  const head = `${new Date().toISOString()} ${level.toUpperCase()} [${scope}] ${msg}`;
  return data === undefined ? head : `${head} | ${serializeData(data)}`;
}

export function createLogger(opts: LoggerOptions): Logger {
  const name = opts.name ?? DEFAULT_NAME;
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  const filePath = join(opts.dir, `${name}.log`);
  const rotatedPath = `${filePath}.1`;
  const ring: string[] = [];

  try {
    mkdirSync(opts.dir, { recursive: true });
  } catch {
    // appendFileSync below will fail per-line and be swallowed
  }

  function sizeOf(): number {
    try {
      return statSync(filePath).size;
    } catch {
      return 0;
    }
  }

  function rotateIfNeeded(): void {
    try {
      if (sizeOf() < maxBytes) return;
      try {
        rmSync(rotatedPath, { force: true });
      } catch {
        // renameSync replaces on POSIX; the rm is belt-and-braces for Windows
      }
      renameSync(filePath, rotatedPath);
    } catch {
      // rotation is best-effort; never block a log line
    }
  }

  rotateIfNeeded();

  function push(line: string): void {
    ring.push(line);
    if (ring.length > RING_CAPACITY) ring.splice(0, ring.length - RING_CAPACITY);
  }

  const logger: Logger = {
    filePath,
    log(level: LogLevel, scope: string, msg: string, data?: unknown): void {
      let line: string;
      try {
        line = formatLine(level, scope, msg, data);
      } catch {
        line = `${new Date().toISOString()} ${level.toUpperCase()} [${scope}] <unformattable log line>`;
      }
      push(line);
      try {
        rotateIfNeeded();
        appendFileSync(filePath, `${line}\n`, 'utf8');
      } catch {
        // disk full / no permission / dir vanished — the ring still has it
      }
    },
    debug(scope: string, msg: string, data?: unknown): void {
      logger.log('debug', scope, msg, data);
    },
    info(scope: string, msg: string, data?: unknown): void {
      logger.log('info', scope, msg, data);
    },
    warn(scope: string, msg: string, data?: unknown): void {
      logger.log('warn', scope, msg, data);
    },
    error(scope: string, msg: string, data?: unknown): void {
      logger.log('error', scope, msg, data);
    },
    tail(lines = DEFAULT_TAIL): string[] {
      const n = Number.isFinite(lines) ? Math.max(0, Math.floor(lines)) : DEFAULT_TAIL;
      return n === 0 ? [] : ring.slice(-n);
    },
  };

  return logger;
}
