import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { findLockfile, parseLockfile } from '../../src/clients/lcuClient.js';

describe('parseLockfile', () => {
  it('parses the standard riot lockfile format', () => {
    const conn = parseLockfile('LeagueClient:9876:52341:abcDEF123==:https');
    expect(conn).toEqual({ port: 52341, password: 'abcDEF123==', protocol: 'https' });
  });

  it('keeps colons inside the password', () => {
    const conn = parseLockfile('LeagueClient:1:2999:pa:ss:word:https');
    expect(conn).toEqual({ port: 2999, password: 'pa:ss:word', protocol: 'https' });
  });

  it('tolerates surrounding whitespace', () => {
    const conn = parseLockfile('  LeagueClient:1:443:pw:https\n');
    expect(conn).toEqual({ port: 443, password: 'pw', protocol: 'https' });
  });

  it('rejects malformed content', () => {
    expect(parseLockfile('')).toBeNull();
    expect(parseLockfile('a:b:c')).toBeNull();
    expect(parseLockfile('name:pid:notaport:pw:https')).toBeNull();
    expect(parseLockfile('name:1:0:pw:https')).toBeNull();
    expect(parseLockfile('name:1:70000:pw:https')).toBeNull();
    expect(parseLockfile('name:1:443::https')).toBeNull();
  });
});

describe('findLockfile', () => {
  let dir: string | null = null;

  afterEach(() => {
    if (dir !== null) rmSync(dir, { recursive: true, force: true });
    dir = null;
  });

  it('returns null when no candidate exists', () => {
    expect(findLockfile(['/nonexistent/path/one', '/nonexistent/path/two'])).toBeNull();
  });

  it('reads and parses the first existing valid lockfile', () => {
    dir = mkdtempSync(join(tmpdir(), 'arena-lcu-'));
    const file = join(dir, 'lockfile');
    writeFileSync(file, 'LeagueClient:4242:55555:secretpw:https');
    const conn = findLockfile(['/nonexistent/path', file]);
    expect(conn).toEqual({ port: 55555, password: 'secretpw', protocol: 'https' });
  });

  it('skips existing but invalid lockfiles', () => {
    dir = mkdtempSync(join(tmpdir(), 'arena-lcu-'));
    const bad = join(dir, 'bad');
    const good = join(dir, 'good');
    writeFileSync(bad, 'garbage');
    writeFileSync(good, 'LeagueClient:1:1234:pw:https');
    const conn = findLockfile([bad, good]);
    expect(conn).toEqual({ port: 1234, password: 'pw', protocol: 'https' });
  });
});
