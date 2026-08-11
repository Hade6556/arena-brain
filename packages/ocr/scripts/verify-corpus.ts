/**
 * The "is my OCR still accurate" button.
 *
 * Runs the real-recordings regression suite (probe verdicts + full scanFrame
 * recognition) against the labeled corpus and FAILS LOUDLY when the corpus is
 * missing. The suite itself skips silently by design — that is right for CI on
 * a machine with no recordings, and exactly wrong here: asking to verify the
 * corpus and getting a green "no tests" is the same silent-degradation trap
 * this tool exists to eliminate.
 *
 * Run: pnpm verify:corpus  [recordingsRoot]
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const LABELS_PATH = fileURLToPath(new URL('../test/fixtures/recording-labels.json', import.meta.url));
const packageRoot = fileURLToPath(new URL('..', import.meta.url));

const root =
  process.argv[2] ??
  process.env['ARENA_RECORDINGS_DIR'] ??
  join(homedir(), 'Documents', 'ArenaBrain', 'recordings');

const labels = (JSON.parse(readFileSync(LABELS_PATH, 'utf8')) as { frames: Array<{ shot: string }> })
  .frames;
const present = labels.filter((l) => existsSync(join(root, l.shot)));

console.log(`corpus root : ${root}`);
console.log(`labeled     : ${labels.length} frames`);
console.log(`on disk     : ${present.length} frames`);

if (present.length === 0) {
  console.error(
    `\nFAIL: none of the ${labels.length} labeled frames exist under ${root}.\n` +
      `The accuracy harness verified NOTHING. Record games (recording enabled in\n` +
      `Settings), then re-label via test/fixtures/recording-labels.json, or point\n` +
      `this at another corpus: pnpm verify:corpus <path>  (or ARENA_RECORDINGS_DIR).`,
  );
  process.exit(1);
}

if (present.length < labels.length) {
  const missing = labels.length - present.length;
  console.warn(`\nWARN: ${missing} labeled frame(s) missing — coverage is partial.\n`);
}

const result = spawnSync(
  'npx',
  ['vitest', 'run', 'test/recordings.e2e.test.ts', '--reporter=verbose'],
  { cwd: packageRoot, stdio: 'inherit', shell: true, env: { ...process.env, ARENA_RECORDINGS_DIR: root } },
);
process.exit(result.status ?? 1);
