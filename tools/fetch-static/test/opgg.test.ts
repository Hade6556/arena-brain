import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';

import { pickTopChampionIds, shapeOpggAll } from '../src/opgg.js';
import type { OpggAllResponse } from '../src/opgg.js';

const FIXTURE = fileURLToPath(new URL('../../../data/raw/opgg-arena-all.json', import.meta.url));

let raw: unknown;
let all: OpggAllResponse;

beforeAll(async () => {
  raw = JSON.parse(await readFile(FIXTURE, 'utf8'));
  all = shapeOpggAll(raw);
});

describe('shapeOpggAll', () => {
  it('passes the real fixture through untouched', () => {
    expect(all).toBe(raw);
    expect(all.data.length).toBeGreaterThan(100);
    expect(all.meta?.version).toBeDefined();
    for (const entry of all.data) {
      expect(typeof entry.id).toBe('number');
    }
  });

  it('rejects malformed payloads', () => {
    expect(() => shapeOpggAll(null)).toThrow();
    expect(() => shapeOpggAll({})).toThrow();
    expect(() => shapeOpggAll({ data: 'nope' })).toThrow();
    expect(() => shapeOpggAll({ data: [{ name: 'no-id' }] })).toThrow();
  });
});

describe('pickTopChampionIds', () => {
  it('returns the ids with the highest play counts, descending', () => {
    const ids = pickTopChampionIds(all, 3);
    expect(ids).toHaveLength(3);
    const playOf = (id: number): number =>
      all.data.find((c) => c.id === id)?.average_stats?.play ?? 0;
    const plays = ids.map(playOf);
    expect([...plays].sort((a, b) => b - a)).toEqual(plays);
    const maxPlay = Math.max(...all.data.map((c) => c.average_stats?.play ?? 0));
    expect(playOf(ids[0]!)).toBe(maxPlay);
  });

  it('returns [] for n=0 (the default) and clamps to available champions', () => {
    expect(pickTopChampionIds(all, 0)).toEqual([]);
    expect(pickTopChampionIds(all, -5)).toEqual([]);
    expect(pickTopChampionIds(all, 10_000)).toHaveLength(all.data.length);
  });

  it('does not mutate the input ordering', () => {
    const before = all.data.map((c) => c.id);
    pickTopChampionIds(all, 5);
    expect(all.data.map((c) => c.id)).toEqual(before);
  });
});
