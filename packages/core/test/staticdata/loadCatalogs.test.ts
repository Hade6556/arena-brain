import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Catalogs } from '@arena-brain/shared';
import { loadCatalogsFromSnapshotDir, saveCatalogs } from '../../src/staticdata/loadCatalogs.js';

const sample: Catalogs = {
  patch: '16.15.1',
  augments: [
    {
      id: 93,
      apiName: 'WarmupRoutine',
      name: 'Warmup Routine',
      searchName: 'warmup routine',
      rarity: 'silver',
      description: 'Gain the Warmup Routine Summoner Spell.',
      iconPath: 'assets/ux/cherry/augments/icons/warmuproutine_small.png',
      tags: ['rampup'],
    },
  ],
  items: [
    {
      id: 223006,
      name: "Berserker's Greaves",
      searchName: 'berserker s greaves',
      gold: 1100,
      kind: 'boots',
      tags: ['Boots', 'AttackSpeed'],
    },
  ],
  champions: [
    {
      championId: 266,
      ddragonId: 'Aatrox',
      name: 'Aatrox',
      searchName: 'aatrox',
      ap: 0.3,
      ad: 0.8,
      tank: 0.4,
      heal: 0.2,
      cc: 0.2,
    },
  ],
};

describe('saveCatalogs / loadCatalogsFromSnapshotDir', () => {
  const dirs: string[] = [];

  function tmpDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'arena-catalogs-'));
    dirs.push(dir);
    return dir;
  }

  afterEach(() => {
    while (dirs.length > 0) rmSync(dirs.pop() as string, { recursive: true, force: true });
  });

  it('round-trips catalogs through a snapshot dir', () => {
    const dir = join(tmpDir(), 'snapshot');
    saveCatalogs(dir, sample, 1_755_000_000_000);
    const loaded = loadCatalogsFromSnapshotDir(dir);
    expect(loaded).toEqual(sample);
  });

  it('writes a manifest with patch, counts, and the injected generatedAt', () => {
    const dir = tmpDir();
    saveCatalogs(dir, sample, 42);
    const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    expect(manifest).toEqual({
      patch: '16.15.1',
      counts: { augments: 1, items: 1, champions: 1 },
      generatedAt: 42,
    });
  });

  it('returns null for a missing dir', () => {
    expect(loadCatalogsFromSnapshotDir('/nonexistent/arena-catalogs')).toBeNull();
  });

  it('returns null when a snapshot file is corrupt', () => {
    const dir = tmpDir();
    saveCatalogs(dir, sample, 1);
    writeFileSync(join(dir, 'augments.json'), '{not json');
    expect(loadCatalogsFromSnapshotDir(dir)).toBeNull();
  });

  it('returns null when the manifest is malformed', () => {
    const dir = tmpDir();
    saveCatalogs(dir, sample, 1);
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ counts: {} }));
    expect(loadCatalogsFromSnapshotDir(dir)).toBeNull();
  });
});
