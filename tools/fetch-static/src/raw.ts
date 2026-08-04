import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { parsePatchFile } from './patch.js';

/** Filenames inside data/raw — the offline fixture set. */
export const RAW_FILES = {
  patch: 'PATCH',
  ddragonItems: 'ddragon-item.json',
  ddragonChampions: 'ddragon-champion.json',
  cdragonArena: 'cdragon-arena.json',
  opggAll: 'opgg-arena-all.json',
} as const;

export function opggChampionRawFile(id: number): string {
  return `opgg-arena-${id}.json`;
}

export interface StaticBundle {
  patch: string;
  ddragonItems: unknown;
  ddragonChampions: unknown;
  cdragonArena: unknown;
  opggAll: unknown;
}

async function readJson(file: string): Promise<unknown> {
  return JSON.parse(await readFile(file, 'utf8')) as unknown;
}

export async function loadRawPatch(rawDir: string): Promise<string> {
  return parsePatchFile(await readFile(path.join(rawDir, RAW_FILES.patch), 'utf8'));
}

export async function loadRawBundle(rawDir: string): Promise<StaticBundle> {
  const [patch, ddragonItems, ddragonChampions, cdragonArena, opggAll] = await Promise.all([
    loadRawPatch(rawDir),
    readJson(path.join(rawDir, RAW_FILES.ddragonItems)),
    readJson(path.join(rawDir, RAW_FILES.ddragonChampions)),
    readJson(path.join(rawDir, RAW_FILES.cdragonArena)),
    readJson(path.join(rawDir, RAW_FILES.opggAll)),
  ]);
  return { patch, ddragonItems, ddragonChampions, cdragonArena, opggAll };
}

/** Try to load a per-champion raw snapshot fixture; null when absent. */
export async function loadRawOpggChampion(rawDir: string, id: number): Promise<unknown | null> {
  try {
    return await readJson(path.join(rawDir, opggChampionRawFile(id)));
  } catch {
    return null;
  }
}

/** Overwrite the data/raw fixtures after a live fetch (keeps them fresh). */
export async function refreshRawBundle(rawDir: string, bundle: StaticBundle): Promise<number> {
  await mkdir(rawDir, { recursive: true });
  let bytes = 0;
  const writeRaw = async (file: string, content: string): Promise<void> => {
    await writeFile(path.join(rawDir, file), content, 'utf8');
    bytes += Buffer.byteLength(content);
  };
  await writeRaw(RAW_FILES.patch, `${bundle.patch}\n`);
  await writeRaw(RAW_FILES.ddragonItems, JSON.stringify(bundle.ddragonItems));
  await writeRaw(RAW_FILES.ddragonChampions, JSON.stringify(bundle.ddragonChampions));
  await writeRaw(RAW_FILES.cdragonArena, JSON.stringify(bundle.cdragonArena));
  await writeRaw(RAW_FILES.opggAll, JSON.stringify(bundle.opggAll));
  return bytes;
}

export async function refreshRawOpggChampion(rawDir: string, id: number, body: unknown): Promise<void> {
  await writeFile(path.join(rawDir, opggChampionRawFile(id)), JSON.stringify(body), 'utf8');
}
