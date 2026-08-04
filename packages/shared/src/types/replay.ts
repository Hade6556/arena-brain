/** JSONL replay format shared by tools/recorder, apps/replay-server and tests. */

export interface ReplayRecord {
  /** milliseconds since recording start */
  t: number;
  /** e.g. "/liveclientdata/allgamedata" */
  endpoint: string;
  body: unknown;
}

export interface ReplayMeta {
  recordedAt?: string;
  patch?: string;
  resolution?: { width: number; height: number };
  notes?: string;
}

/** First line of a .jsonl replay file may be a meta record. */
export interface ReplayMetaRecord {
  meta: ReplayMeta;
}

export function isMetaRecord(x: unknown): x is ReplayMetaRecord {
  return typeof x === 'object' && x !== null && 'meta' in x;
}
