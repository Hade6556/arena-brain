import { isMetaRecord } from '@arena-brain/shared';
import type { ReplayMeta, ReplayRecord } from '@arena-brain/shared';

function isReplayRecord(x: unknown): x is ReplayRecord {
  if (typeof x !== 'object' || x === null) return false;
  const r = x as { t?: unknown; endpoint?: unknown };
  return (
    typeof r.t === 'number' &&
    Number.isFinite(r.t) &&
    typeof r.endpoint === 'string' &&
    r.endpoint.length > 0 &&
    'body' in x
  );
}

export function parseReplayLines(lines: string[]): { meta: ReplayMeta | null; records: ReplayRecord[] } {
  let meta: ReplayMeta | null = null;
  const records: ReplayRecord[] = [];
  // Only the first non-blank line is eligible to be the meta record.
  let firstContentLine = true;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === '') continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      firstContentLine = false;
      continue;
    }
    if (firstContentLine && isMetaRecord(parsed)) {
      meta = parsed.meta;
      firstContentLine = false;
      continue;
    }
    firstContentLine = false;
    if (isReplayRecord(parsed)) records.push(parsed);
  }
  return { meta, records };
}

export function serializeReplay(meta: ReplayMeta | null, records: ReplayRecord[]): string {
  const lines: string[] = [];
  if (meta !== null) lines.push(JSON.stringify({ meta }));
  for (const record of records) lines.push(JSON.stringify(record));
  return lines.length === 0 ? '' : `${lines.join('\n')}\n`;
}
