import { mkdir, open } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';

export interface JsonlWriter {
  /** Serialized append of one JSON line; safe to call concurrently. */
  write(record: unknown): Promise<void>;
  close(): Promise<void>;
  readonly lines: number;
}

export async function createJsonlWriter(filePath: string): Promise<JsonlWriter> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const handle: FileHandle = await open(filePath, 'a');
  let queue: Promise<void> = Promise.resolve();
  let closed = false;
  let lines = 0;

  const write = (record: unknown): Promise<void> => {
    if (closed) return Promise.reject(new Error(`jsonl writer already closed: ${filePath}`));
    const line = `${JSON.stringify(record)}\n`;
    const next = queue.then(async () => {
      await handle.write(line, null, 'utf8');
      lines++;
    });
    // Keep the chain alive even if one write fails.
    queue = next.catch(() => {});
    return next;
  };

  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    await queue;
    await handle.close();
  };

  return {
    write,
    close,
    get lines() {
      return lines;
    },
  };
}
