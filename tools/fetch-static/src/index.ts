import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

import { buildCatalogs, saveCatalogs } from '@arena-brain/core';

import { parseCliArgs } from './args.js';
import {
  fetchCdragonArena,
  fetchDdragonChampions,
  fetchDdragonItems,
  fetchLatestPatch,
  fetchOpggAll,
  fetchOpggChampion,
} from './endpoints.js';
import { pickTopChampionIds, shapeOpggAll } from './opgg.js';
import {
  loadRawBundle,
  loadRawOpggChampion,
  refreshRawBundle,
  refreshRawOpggChampion,
  type StaticBundle,
} from './raw.js';

const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const RAW_DIR = path.join(REPO_ROOT, 'data', 'raw');
const TAGS_DIR = path.join(REPO_ROOT, 'data', 'tags');
/** Polite spacing between per-champion OP.GG requests. */
const OPGG_DELAY_MS = 1100;

async function readOptional(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, 'utf8');
  } catch {
    return undefined;
  }
}

async function loadOnlineBundle(): Promise<StaticBundle> {
  const patch = await fetchLatestPatch();
  const [ddragonItems, ddragonChampions, cdragonArena, opggAll] = await Promise.all([
    fetchDdragonItems(patch),
    fetchDdragonChampions(patch),
    fetchCdragonArena(),
    fetchOpggAll(),
  ]);
  return { patch, ddragonItems, ddragonChampions, cdragonArena, opggAll };
}

async function main(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2));
  const outDir = path.isAbsolute(args.out) ? args.out : path.join(REPO_ROOT, args.out);
  await mkdir(outDir, { recursive: true });

  const bundle = args.offline ? await loadRawBundle(RAW_DIR) : await loadOnlineBundle();
  let bytes = 0;
  if (!args.offline) {
    bytes += await refreshRawBundle(RAW_DIR, bundle);
  }

  const [augmentTagsYaml, itemTagsYaml] = await Promise.all([
    readOptional(path.join(TAGS_DIR, 'augments.yaml')),
    readOptional(path.join(TAGS_DIR, 'items.yaml')),
  ]);

  const catalogs = buildCatalogs({
    patch: bundle.patch,
    ddragonItems: bundle.ddragonItems,
    ddragonChampions: bundle.ddragonChampions,
    cdragonArena: bundle.cdragonArena,
    augmentTagsYaml,
    itemTagsYaml,
  });
  saveCatalogs(outDir, catalogs, Date.now());
  bytes += Buffer.byteLength(JSON.stringify(catalogs));

  const opggAll = shapeOpggAll(bundle.opggAll);
  const opggAllJson = JSON.stringify(opggAll);
  await writeFile(path.join(outDir, 'opgg-all.json'), opggAllJson, 'utf8');
  bytes += Buffer.byteLength(opggAllJson);

  const champIds = pickTopChampionIds(opggAll, args.champs);
  let snapshots = 0;
  if (champIds.length > 0) {
    const champDir = path.join(outDir, 'opgg');
    await mkdir(champDir, { recursive: true });
    for (const [i, id] of champIds.entries()) {
      let body: unknown;
      if (args.offline) {
        body = await loadRawOpggChampion(RAW_DIR, id);
        if (body === null) continue;
      } else {
        if (i > 0) await sleep(OPGG_DELAY_MS);
        body = await fetchOpggChampion(id);
        await refreshRawOpggChampion(RAW_DIR, id, body);
      }
      const json = JSON.stringify(body);
      await writeFile(path.join(champDir, `${id}.json`), json, 'utf8');
      bytes += Buffer.byteLength(json);
      snapshots++;
    }
  }

  console.log(
    `[fetch-static] patch=${catalogs.patch} augments=${catalogs.augments.length} ` +
      `items=${catalogs.items.length} champions=${catalogs.champions.length} ` +
      `opggChampions=${opggAll.data.length} champSnapshots=${snapshots} ` +
      `bytes=${bytes} out=${outDir} offline=${args.offline}`,
  );
}

main().catch((err: unknown) => {
  console.error('[fetch-static] failed:', err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
