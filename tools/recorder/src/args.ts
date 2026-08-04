import { LIVE_CLIENT_BASE_URL } from '@arena-brain/shared';

import type { ShotsMode } from './goldTrigger.js';

export interface RecorderArgs {
  /** Live client base url (or full allgamedata url). */
  url: string;
  /** Recording output directory; default fixtures/recordings/<timestamp>. */
  dir?: string;
  shots: ShotsMode;
}

const SHOTS_MODES: readonly ShotsMode[] = ['auto', 'always', 'off'];

export function parseRecorderArgs(argv: string[]): RecorderArgs {
  const args: RecorderArgs = { url: LIVE_CLIENT_BASE_URL, shots: 'auto' };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    switch (flag) {
      case '--url': {
        const value = argv[++i];
        if (value === undefined || value.startsWith('--')) throw new Error('--url expects a url');
        args.url = value;
        break;
      }
      case '--dir': {
        const value = argv[++i];
        if (value === undefined || value.startsWith('--')) throw new Error('--dir expects a path');
        args.dir = value;
        break;
      }
      case '--shots': {
        const value = argv[++i];
        if (!SHOTS_MODES.includes(value as ShotsMode)) {
          throw new Error(`--shots expects auto|always|off, got ${JSON.stringify(value)}`);
        }
        args.shots = value as ShotsMode;
        break;
      }
      default:
        throw new Error(`Unknown flag: ${flag}`);
    }
  }
  return args;
}
