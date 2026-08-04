import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLogger } from '../src/main/log.js';

const ISO = String.raw`\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z`;

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'arena-log-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function readLog(path: string): string[] {
  return readFileSync(path, 'utf8').split('\n').filter(Boolean);
}

describe('createLogger — file + path', () => {
  it('exposes <dir>/<name>.log and creates the directory', () => {
    const nested = join(dir, 'a', 'b', 'logs');
    const logger = createLogger({ dir: nested, name: 'main' });
    expect(logger.filePath).toBe(join(nested, 'main.log'));
    logger.info('boot', 'hello');
    expect(existsSync(logger.filePath)).toBe(true);
  });

  it('defaults the file name to main.log', () => {
    const logger = createLogger({ dir });
    expect(logger.filePath).toBe(join(dir, 'main.log'));
  });

  it('appends one line per call', () => {
    const logger = createLogger({ dir });
    logger.info('a', 'one');
    logger.info('a', 'two');
    logger.info('a', 'three');
    expect(readLog(logger.filePath)).toHaveLength(3);
  });
});

describe('createLogger — line format', () => {
  it('formats "ISO LEVEL [scope] msg" and omits the json when data is undefined', () => {
    const logger = createLogger({ dir });
    logger.info('orchestrator', 'poller started');
    const [line] = logger.tail();
    expect(line).toMatch(new RegExp(`^${ISO} INFO \\[orchestrator\\] poller started$`));
    expect(line).not.toContain('|');
  });

  it('appends " | <json>" when data is provided', () => {
    const logger = createLogger({ dir });
    logger.debug('ocr', 'scan', { hits: 2, kind: 'augment' });
    const [line] = logger.tail();
    expect(line).toMatch(
      new RegExp(`^${ISO} DEBUG \\[ocr\\] scan \\| \\{"hits":2,"kind":"augment"\\}$`),
    );
  });

  it('serializes an Error to {name,message,stack}', () => {
    const logger = createLogger({ dir });
    const err = new TypeError('boom');
    logger.error('main', 'uncaughtException', err);
    const [line] = logger.tail();
    const json: unknown = JSON.parse(line!.slice(line!.indexOf('| ') + 2));
    expect(json).toMatchObject({ name: 'TypeError', message: 'boom' });
    expect((json as { stack: string }).stack).toContain('TypeError: boom');
  });

  it('serializes a nested Error inside a data object', () => {
    const logger = createLogger({ dir });
    logger.warn('poller', 'poll failed', { code: 'ECONNREFUSED', err: new Error('nope') });
    const [line] = logger.tail();
    expect(line).toContain('"err":{"name":"Error","message":"nope"');
    expect(line).toContain('"code":"ECONNREFUSED"');
  });

  it('falls back to String(data) on circular data instead of throwing', () => {
    const logger = createLogger({ dir });
    const circular: Record<string, unknown> = { a: 1 };
    circular['self'] = circular;
    expect(() => logger.error('main', 'circular', circular)).not.toThrow();
    const [line] = logger.tail();
    expect(line).toContain('| [object Object]');
  });

  it('logs primitive data payloads', () => {
    const logger = createLogger({ dir });
    logger.info('main', 'port', 17878);
    expect(logger.tail()[0]).toMatch(/\| 17878$/);
  });
});

describe('createLogger — level methods', () => {
  it('maps each helper to its uppercase level', () => {
    const logger = createLogger({ dir });
    logger.debug('s', 'd');
    logger.info('s', 'i');
    logger.warn('s', 'w');
    logger.error('s', 'e');
    expect(logger.tail().map((l) => l.split(' ')[1])).toEqual(['DEBUG', 'INFO', 'WARN', 'ERROR']);
  });

  it('log() accepts the level explicitly', () => {
    const logger = createLogger({ dir });
    logger.log('warn', 'scope', 'msg');
    expect(logger.tail()[0]).toContain('WARN [scope] msg');
  });
});

describe('createLogger — rotation', () => {
  it('rotates to <file>.1 once the file reaches maxBytes', () => {
    const logger = createLogger({ dir, maxBytes: 300 });
    const rotated = `${logger.filePath}.1`;

    // one ~125-byte line is well under the 300-byte cap
    logger.info('bulk', `line-0-${'x'.repeat(80)}`);
    expect(existsSync(rotated)).toBe(false);

    for (let i = 1; i < 12; i++) logger.info('bulk', `line-${i}-${'x'.repeat(80)}`);

    expect(existsSync(rotated)).toBe(true);
    expect(statSync(logger.filePath).size).toBeLessThan(300 + 200);
    // only one backup generation is kept; the live file holds the newest line
    expect(readLog(rotated).length).toBeGreaterThan(0);
    expect(readLog(logger.filePath).at(-1)).toContain('line-11-');
    // and the ring still has everything recent
    expect(logger.tail(20).at(-1)).toContain('line-11-');
  });

  it('replaces an existing <file>.1 on the next rotation', () => {
    const logger = createLogger({ dir, maxBytes: 200 });
    const rotated = `${logger.filePath}.1`;
    writeFileSync(rotated, 'STALE\n', 'utf8');

    for (let i = 0; i < 12; i++) logger.info('bulk', `line-${i}-${'y'.repeat(60)}`);

    expect(readFileSync(rotated, 'utf8')).not.toContain('STALE');
  });

  it('rotates an already-oversized file at construction time', () => {
    const filePath = join(dir, 'main.log');
    writeFileSync(filePath, `${'z'.repeat(1000)}\n`, 'utf8');

    const logger = createLogger({ dir, maxBytes: 500 });

    expect(existsSync(`${filePath}.1`)).toBe(true);
    expect(existsSync(filePath)).toBe(false);
    logger.info('boot', 'fresh');
    expect(readLog(filePath)).toHaveLength(1);
  });

  it('defaults maxBytes to 5MB (no rotation for ordinary volumes)', () => {
    const logger = createLogger({ dir });
    for (let i = 0; i < 200; i++) logger.info('bulk', `line-${i}`);
    expect(existsSync(`${logger.filePath}.1`)).toBe(false);
  });
});

describe('createLogger — tail ring', () => {
  it('returns the last 100 lines by default', () => {
    const logger = createLogger({ dir });
    for (let i = 0; i < 150; i++) logger.info('ring', `n${i}`);
    const tail = logger.tail();
    expect(tail).toHaveLength(100);
    expect(tail[0]).toContain('n50');
    expect(tail.at(-1)).toContain('n149');
  });

  it('caps the ring at 200 lines', () => {
    const logger = createLogger({ dir });
    for (let i = 0; i < 500; i++) logger.info('ring', `n${i}`);
    const tail = logger.tail(1000);
    expect(tail).toHaveLength(200);
    expect(tail[0]).toContain('n300');
  });

  it('returns everything when fewer lines exist than requested', () => {
    const logger = createLogger({ dir });
    logger.info('ring', 'only');
    expect(logger.tail(50)).toHaveLength(1);
  });

  it('tolerates 0 and nonsense line counts', () => {
    const logger = createLogger({ dir });
    logger.info('ring', 'x');
    expect(logger.tail(0)).toEqual([]);
    expect(logger.tail(-5)).toEqual([]);
    expect(logger.tail(Number.NaN)).toHaveLength(1);
  });
});

describe('createLogger — never throws', () => {
  it('survives an unwritable directory (path is an existing file)', () => {
    const blocker = join(dir, 'not-a-dir');
    writeFileSync(blocker, 'x', 'utf8');

    const logger = createLogger({ dir: blocker });
    expect(() => logger.error('main', 'still works')).not.toThrow();
    // the ring keeps the line even though the file write failed
    expect(logger.tail()[0]).toContain('[main] still works');
  });

  it('survives a directory deleted underneath it', () => {
    const logger = createLogger({ dir });
    logger.info('main', 'before');
    rmSync(dir, { recursive: true, force: true });
    expect(() => logger.info('main', 'after')).not.toThrow();
    expect(logger.tail()).toHaveLength(2);
  });

  it('survives a payload whose toJSON and toString both throw', () => {
    const logger = createLogger({ dir });
    const hostile = {
      toJSON(): never {
        throw new Error('no json');
      },
      toString(): never {
        throw new Error('no string');
      },
    };
    expect(() => logger.info('main', 'hostile', hostile)).not.toThrow();
    expect(logger.tail()[0]).toContain('[main] hostile');
  });
});
