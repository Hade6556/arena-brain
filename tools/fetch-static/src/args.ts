/** Pure CLI flag parsing for fetch-static. */

export interface FetchStaticArgs {
  offline: boolean;
  champs: number;
  out: string;
}

export const DEFAULT_OUT = 'data/snapshots';

export function parseCliArgs(argv: string[]): FetchStaticArgs {
  const args: FetchStaticArgs = { offline: false, champs: 0, out: DEFAULT_OUT };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    switch (flag) {
      case '--offline':
        args.offline = true;
        break;
      case '--champs': {
        const value = argv[++i];
        const n = Number(value);
        if (value === undefined || !Number.isInteger(n) || n < 0) {
          throw new Error(`--champs expects a non-negative integer, got ${JSON.stringify(value)}`);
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
