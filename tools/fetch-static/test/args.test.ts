import { describe, expect, it } from 'vitest';

import { parseCliArgs } from '../src/args.js';

describe('parseCliArgs', () => {
  it('defaults: online, 0 champs, data/snapshots', () => {
    expect(parseCliArgs([])).toEqual({ offline: false, champs: 0, out: 'data/snapshots' });
  });

  it('parses all flags', () => {
    expect(parseCliArgs(['--offline', '--champs', '5', '--out', 'tmp/snap'])).toEqual({
      offline: true,
      champs: 5,
      out: 'tmp/snap',
    });
  });

  it('rejects bad values', () => {
    expect(() => parseCliArgs(['--champs'])).toThrow();
    expect(() => parseCliArgs(['--champs', '-1'])).toThrow();
    expect(() => parseCliArgs(['--champs', 'many'])).toThrow();
    expect(() => parseCliArgs(['--out'])).toThrow();
    expect(() => parseCliArgs(['--wat'])).toThrow();
  });
});
