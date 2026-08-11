/**
 * Print the History tab's view of the recordings corpus from the terminal —
 * the same indexer the tab uses, so a mismatch here is a real bug.
 * Run: tsx scripts/index-recordings.ts [recordingsRoot]
 */
import { homedir } from 'node:os';
import { join } from 'node:path';
import { listSessions } from '../src/main/history.js';

const root =
  process.argv[2] ??
  process.env['ARENA_RECORDINGS_DIR'] ??
  join(homedir(), 'Documents', 'ArenaBrain', 'recordings');

const sessions = listSessions(root);
console.log(`root: ${root}`);
console.log(`sessions: ${sessions.length}`);
let total = 0;
for (const s of sessions) {
  total += s.sizeBytes;
  const m = s.summary;
  const agree = m ? `${m.engineAgreement.took}/${m.engineAgreement.decided}` : '-';
  console.log(
    `  ${s.name} | ${(s.sizeBytes / 1048576).toFixed(0)}MB | ${s.shotCount} shots | ` +
      `champ=${m?.championName ?? '?'} | kda=${m?.kda ?? '?'} | picks=${m?.picks.length ?? 0} | ` +
      `tookRec=${agree} | placement=${m?.placement ?? '-'}`,
  );
  for (const p of m?.picks ?? []) {
    console.log(
      `      R${p.round ?? '?'} ${p.kind}: ${p.resolvedName ?? '(unresolved)'}` +
        (p.tookEngineTop === false ? `  [engine: ${p.engineTopName ?? '?'}]` : ''),
    );
  }
}
console.log(`TOTAL: ${(total / 1048576).toFixed(0)} MB`);
