import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { parsePatchFile, patchFromVersions } from '../src/patch.js';

const PATCH_FIXTURE = fileURLToPath(new URL('../../../data/raw/PATCH', import.meta.url));

describe('parsePatchFile', () => {
  it('resolves the patch from the data/raw/PATCH fixture', async () => {
    const content = await readFile(PATCH_FIXTURE, 'utf8');
    const patch = parsePatchFile(content);
    expect(patch).toMatch(/^\d+\.\d+(\.\d+)?$/);
    expect(patch).toBe(content.trim());
  });

  it('trims whitespace', () => {
    expect(parsePatchFile('16.15.1\n')).toBe('16.15.1');
    expect(parsePatchFile('  16.15.1  ')).toBe('16.15.1');
  });

  it('rejects garbage', () => {
    expect(() => parsePatchFile('')).toThrow();
    expect(() => parsePatchFile('not-a-patch')).toThrow();
  });
});

describe('patchFromVersions', () => {
  it('takes the first entry of versions.json', () => {
    expect(patchFromVersions(['16.15.1', '16.14.1', '16.13.1'])).toBe('16.15.1');
  });

  it('rejects empty or malformed responses', () => {
    expect(() => patchFromVersions([])).toThrow();
    expect(() => patchFromVersions(null)).toThrow();
    expect(() => patchFromVersions({ latest: '16.15.1' })).toThrow();
    expect(() => patchFromVersions(['lolpatch_7.20'])).toThrow();
  });
});
