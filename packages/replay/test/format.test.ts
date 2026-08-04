import { describe, expect, it } from 'vitest';
import type { ReplayMeta, ReplayRecord } from '@arena-brain/shared';
import { parseReplayLines, serializeReplay } from '../src/format.js';

const records: ReplayRecord[] = [
  { t: 0, endpoint: '/liveclientdata/allgamedata', body: { gameData: { gameTime: 0 } } },
  { t: 1000, endpoint: '/liveclientdata/allgamedata', body: { gameData: { gameTime: 1 } } },
  { t: 1500, endpoint: '/other', body: null },
];

describe('serializeReplay + parseReplayLines roundtrip', () => {
  it('roundtrips meta and records', () => {
    const meta: ReplayMeta = { patch: '16.15.1', notes: 'test', resolution: { width: 2560, height: 1440 } };
    const text = serializeReplay(meta, records);
    expect(text.endsWith('\n')).toBe(true);
    const parsed = parseReplayLines(text.split('\n'));
    expect(parsed.meta).toEqual(meta);
    expect(parsed.records).toEqual(records);
  });

  it('roundtrips without meta', () => {
    const text = serializeReplay(null, records);
    const parsed = parseReplayLines(text.split('\n'));
    expect(parsed.meta).toBeNull();
    expect(parsed.records).toEqual(records);
  });

  it('serializes empty input to empty string', () => {
    expect(serializeReplay(null, [])).toBe('');
  });
});

describe('parseReplayLines corruption tolerance', () => {
  it('skips blank and corrupt lines', () => {
    const lines = [
      '',
      '{"meta":{"patch":"16.15.1"}}',
      '   ',
      '{"t":0,"endpoint":"/a","body":1}',
      '{not json at all',
      '{"t":"nope","endpoint":"/a","body":1}',
      '{"endpoint":"/a","body":1}',
      '{"t":5,"body":1}',
      '{"t":1000,"endpoint":"/a","body":{"x":2}}',
      '42',
      'null',
    ];
    const { meta, records } = parseReplayLines(lines);
    expect(meta).toEqual({ patch: '16.15.1' });
    expect(records).toEqual([
      { t: 0, endpoint: '/a', body: 1 },
      { t: 1000, endpoint: '/a', body: { x: 2 } },
    ]);
  });

  it('only accepts meta on the first content line', () => {
    const lines = ['{"t":0,"endpoint":"/a","body":1}', '{"meta":{"notes":"late"}}'];
    const { meta, records } = parseReplayLines(lines);
    expect(meta).toBeNull();
    expect(records).toHaveLength(1);
  });

  it('keeps a record that includes a body field set to undefined-ish values', () => {
    const { records: parsed } = parseReplayLines(['{"t":1,"endpoint":"/a","body":null}']);
    expect(parsed).toEqual([{ t: 1, endpoint: '/a', body: null }]);
  });
});
