import { describe, expect, it } from 'vitest';

import { LIVE_CLIENT_BASE_URL } from '@arena-brain/shared';

import { parseRecorderArgs } from '../src/args.js';
import { resolveEndpointUrl } from '../src/liveClient.js';

describe('parseRecorderArgs', () => {
  it('defaults to the real live client url, auto shots, timestamp dir', () => {
    expect(parseRecorderArgs([])).toEqual({ url: LIVE_CLIENT_BASE_URL, shots: 'auto' });
  });

  it('parses all flags', () => {
    expect(
      parseRecorderArgs(['--url', 'https://127.0.0.1:3999', '--dir', 'out/rec', '--shots', 'always']),
    ).toEqual({ url: 'https://127.0.0.1:3999', dir: 'out/rec', shots: 'always' });
    expect(parseRecorderArgs(['--shots', 'off']).shots).toBe('off');
  });

  it('rejects bad values', () => {
    expect(() => parseRecorderArgs(['--shots', 'sometimes'])).toThrow();
    expect(() => parseRecorderArgs(['--url'])).toThrow();
    expect(() => parseRecorderArgs(['--wat'])).toThrow();
  });
});

describe('resolveEndpointUrl', () => {
  it('appends the allgamedata path to a base url', () => {
    expect(resolveEndpointUrl('https://127.0.0.1:2999')).toBe(
      'https://127.0.0.1:2999/liveclientdata/allgamedata',
    );
    expect(resolveEndpointUrl('https://127.0.0.1:2999/')).toBe(
      'https://127.0.0.1:2999/liveclientdata/allgamedata',
    );
  });

  it('leaves a full endpoint url untouched', () => {
    expect(resolveEndpointUrl('https://localhost:3999/liveclientdata/allgamedata')).toBe(
      'https://localhost:3999/liveclientdata/allgamedata',
    );
  });
});
