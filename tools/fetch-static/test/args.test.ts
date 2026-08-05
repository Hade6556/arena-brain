import { describe, expect, it } from 'vitest';

import { parseCliArgs } from '../src/args.js';

describe('parseCliArgs', () => {
  it('defaults: online, 0 champs, data/snapshots, no icons', () => {
    expect(parseCliArgs([])).toEqual({
      offline: false,
      champs: 0,
      out: 'data/snapshots',
      icons: false,
    });
  });

  it('parses all flags', () => {
    expect(parseCliArgs(['--offline', '--champs', '5', '--out', 'tmp/snap', '--icons'])).toEqual({
      offline: true,
      champs: 5,
      out: 'tmp/snap',
      icons: true,
    });
  });

  it('rejects bad values', () => {
    expect(() => parseCliArgs(['--champs'])).toThrow();
    expect(() => parseCliArgs(['--champs', '-1'])).toThrow();
    expect(() => parseCliArgs(['--champs', 'many'])).toThrow();
  });

  it("accepts --champs all (the release sentinel)", () => {
    expect(parseCliArgs(['--champs', 'all']).champs).toBe('all');
    expect(() => parseCliArgs(['--out'])).toThrow();
    expect(() => parseCliArgs(['--wat'])).toThrow();
  });
});
