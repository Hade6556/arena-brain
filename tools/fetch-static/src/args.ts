/** Pure CLI flag parsing for fetch-static. */

export interface FetchStaticArgs {
  offline: boolean;
  /** 'all' fetches priors for every champion — required for a release build. */
  champs: number | 'all';
  out: string;
  /**
   * Download augment icon PNGs into data/raw/icons/augments (for the tray
   * dHash index). Default OFF so normal snapshot runs stay image-free.
   */
  icons: boolean;
}

export const DEFAULT_OUT = 'data/snapshots';

export function parseCliArgs(argv: string[]): FetchStaticArgs {
  const args: FetchStaticArgs = { offline: false, champs: 0, out: DEFAULT_OUT, icons: false };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    switch (flag) {
      case '--':
        // pnpm's pass-through separator can arrive literally when scripts nest.
        break;
      case '--offline':
        args.offline = true;
        break;
      case '--icons':
        args.icons = true;
        break;
      case '--champs': {
        const value = argv[++i];
        if (value === 'all') {
          args.champs = 'all';
          break;
        }
        const n = Number(value);
        if (value === undefined || !Number.isInteger(n) || n < 0) {
          throw new Error(
            `--champs expects a non-negative integer or 'all', got ${JSON.stringify(value)}`,
          );
        }
        args.champs = n;
        break;
      }
      case '--out': {
        const value = argv[++i];
        if (value === undefined || value.startsWith('--')) {
          throw new Error('--out expects a directory path');
        }
        args.out = value;
        break;
      }
      default:
        throw new Error(`Unknown flag: ${flag}`);
    }
  }
  return args;
}
