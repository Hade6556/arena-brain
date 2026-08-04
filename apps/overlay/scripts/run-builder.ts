/**
 * Cross-platform electron-builder launcher.
 *
 * The package.json scripts used to inline the two env vars shell-style:
 *
 *   npm_config_user_agent=npm npm_execpath= electron-builder --win ...
 *
 * That VAR=value prefix is bash syntax. On Windows pnpm runs scripts through
 * cmd.exe, which parses it as a command name, so `pnpm package:win` died with
 *
 *   'npm_config_user_agent' is not recognized as an internal or external command
 *
 * before electron-builder ever started. It only ever worked on the macOS host.
 *
 * The two variables make electron-builder resolve its own tooling through npm
 * instead of pnpm (pnpm's symlinked store confuses its native-dependency
 * handling). Setting them in-process here behaves identically on every platform.
 *
 * Usage: tsx scripts/run-builder.ts --win --config electron-builder.yml
 */
import { spawnSync } from 'node:child_process';

const args = process.argv.slice(2);

if (args.length === 0) {
  console.error('[run-builder] FATAL: expected electron-builder arguments');
  process.exit(1);
}

const result = spawnSync('electron-builder', args, {
  stdio: 'inherit',
  // electron-builder resolves to a .cmd shim on Windows, which Node will not
  // spawn without a shell (CVE-2024-27980 hardening). Args are fixed literals
  // from package.json, so shell concatenation is safe here.
  shell: process.platform === 'win32',
  env: {
    ...process.env,
    npm_config_user_agent: 'npm',
    npm_execpath: '',
  },
});

if (result.error !== undefined) {
  console.error(`[run-builder] FATAL: could not spawn electron-builder: ${result.error.message}`);
  process.exit(1);
}

process.exit(result.status ?? 1);
