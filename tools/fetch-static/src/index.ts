import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { parseWikiAugmentModule } from './wikiAugments.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

import { buildCatalogs, saveCatalogs, transformToPriors } from '@arena-brain/core';
import type { ChampionStatPriors } from '@arena-brain/shared';

import { parseCliArgs } from './args.js';
import { fetchAugmentIcons, iconTargets } from './icons.js';
import {
  fetchCdragonArena,
  fetchCherryAugments,
  fetchWikiAugmentModule,
  fetchDdragonChampionFull,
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
  const [ddragonItems, ddragonChampions, ddragonChampionFull, cdragonArena, cherryAugments, wikiLua, opggAll] =
    await Promise.all([
      fetchDdragonItems(patch),
      fetchDdragonChampions(patch),
      fetchDdragonChampionFull(patch),
      fetchCdragonArena(),
      fetchCherryAugments(),
      fetchWikiAugmentModule(),
      fetchOpggAll(),
    ]);
  const wikiAugments = wikiLua !== null ? parseWikiAugmentModule(wikiLua) : null;
  return {
    patch, ddragonItems, ddragonChampions, ddragonChampionFull,
    cdragonArena, cherryAugments, wikiAugments, opggAll,
  };
}

/**
 * Community tier letters computed from the aggregated priors — the bundled
 * fallback for the live Blitz scrape. Plays-weighted average placement per
 * augment across every champion, quantiled into S/A/B/C. Letters only: no
 * win-rate-shaped number is ever written (policy firewall).
 */
function computeAugmentTiers(priorsById: Record<number, ChampionStatPriors>): Record<number, string> {
  const agg = new Map<number, { placeSum: number; plays: number }>();
  for (const priors of Object.values(priorsById)) {
    for (const augment of priors.augments) {
      const entry = agg.get(augment.id) ?? { placeSum: 0, plays: 0 };
      entry.placeSum += augment.avgPlace * augment.plays;
      entry.plays += augment.plays;
      agg.set(augment.id, entry);
    }
  }
  const rows = [...agg.entries()]
    .filter(([, v]) => v.plays >= 100)
    .map(([id, v]) => ({ id, avgPlace: v.placeSum / v.plays }))
    .sort((a, b) => a.avgPlace - b.avgPlace);
  const out: Record<number, string> = {};
  rows.forEach((row, i) => {
    const q = (i + 1) / rows.length;
    out[row.id] = q <= 0.15 ? 'S' : q <= 0.4 ? 'A' : q <= 0.75 ? 'B' : 'C';
  });
  return out;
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

  const [augmentTagsYaml, itemTagsYaml, augmentCapabilitiesYaml, itemCapabilitiesYaml, inferredTagsYaml, inferredCapabilitiesYaml] =
    await Promise.all([
    readOptional(path.join(TAGS_DIR, 'augments.yaml')),
    readOptional(path.join(TAGS_DIR, 'items.yaml')),
    readOptional(path.join(TAGS_DIR, 'capabilities.yaml')),
    readOptional(path.join(TAGS_DIR, 'item-capabilities.yaml')),
    readOptional(path.join(TAGS_DIR, 'inferred-augments.yaml')),
    readOptional(path.join(TAGS_DIR, 'inferred-capabilities.yaml')),
  ]);

  const catalogs = buildCatalogs({
    patch: bundle.patch,
    ddragonItems: bundle.ddragonItems,
    ddragonChampions: bundle.ddragonChampions,
    cdragonArena: bundle.cdragonArena,
    cherryAugments: bundle.cherryAugments ?? undefined,
    wikiAugments: bundle.wikiAugments ?? undefined,
    augmentTagsYaml,
    augmentCapabilitiesYaml,
    itemTagsYaml,
    itemCapabilitiesYaml,
    inferredTagsYaml,
    inferredCapabilitiesYaml,
    ddragonChampionFull: bundle.ddragonChampionFull ?? undefined,
    opggAll: bundle.opggAll,
  });
  saveCatalogs(outDir, catalogs, Date.now());
  bytes += Buffer.byteLength(JSON.stringify(catalogs));

  // Opt-in icon download for the tray dHash index. Explicitly requested, so it
  // runs even under --offline (skip-existing makes re-runs nearly free); only
  // augments present in the just-built snapshot are fetched.
  let iconLine = '';
  if (args.icons) {
    const targets = iconTargets(catalogs.augments);
    const icons = await fetchAugmentIcons(targets, path.join(RAW_DIR, 'icons', 'augments'));
    iconLine =
      ` icons=${icons.fetched}+${icons.skipped}skip` +
      (icons.failed > 0 ? `/${icons.failed}FAILED(${icons.failures.join(',')})` : '');
  }

  const opggAll = shapeOpggAll(bundle.opggAll);
  const opggAllJson = JSON.stringify(opggAll);
  await writeFile(path.join(outDir, 'opgg-all.json'), opggAllJson, 'utf8');
  bytes += Buffer.byteLength(opggAllJson);

  const champIds = pickTopChampionIds(opggAll, args.champs);
  const allMode = args.champs === 'all';
  const priorsById: Record<number, ChampionStatPriors> = {};
  let snapshots = 0;
  if (champIds.length > 0) {
    const champDir = path.join(outDir, 'opgg');
    if (!allMode) await mkdir(champDir, { recursive: true });
    const now = Date.now();
    for (const [i, id] of champIds.entries()) {
      let body: unknown;
      if (args.offline) {
        body = await loadRawOpggChampion(RAW_DIR, id);
        if (body === null) continue;
      } else {
        if (i > 0) await sleep(OPGG_DELAY_MS);
        try {
          body = await fetchOpggChampion(id);
        } catch (err) {
          // All-mode covers 233 champions; one refusal must not kill the run.
          console.warn(`[fetch-static] champion ${id} fetch failed, skipping:`, err);
          continue;
        }
        // Raw per-champion fixtures stay small and curated: numeric mode only.
        if (!allMode) await refreshRawOpggChampion(RAW_DIR, id, body);
      }
      const priors = transformToPriors(body, id, catalogs.patch, now);
      if (priors !== null) priorsById[id] = priors;
      if (!allMode) {
        const json = JSON.stringify(body);
        await writeFile(path.join(champDir, `${id}.json`), json, 'utf8');
        bytes += Buffer.byteLength(json);
      }
      snapshots++;
    }
  }

  // The all-champion priors bundle is what the runtime actually consumes
  // (CachedStatsProvider's bundled fallback). Written whenever ANY champion
  // priors were produced, so numeric dev runs exercise the same path.
  const priorCount = Object.keys(priorsById).length;
  if (priorCount > 0) {
    const priorsJson = JSON.stringify(priorsById);
    await writeFile(path.join(outDir, 'priors.json'), priorsJson, 'utf8');
    bytes += Buffer.byteLength(priorsJson);

    const tiers = computeAugmentTiers(priorsById);
    const tiersJson = JSON.stringify(tiers);
    await writeFile(path.join(outDir, 'augment-tiers.json'), tiersJson, 'utf8');
    bytes += Buffer.byteLength(tiersJson);
  }

  const coverage = catalogs.champions.length > 0 ? priorCount / catalogs.champions.length : 0;
  if (allMode && coverage < 0.95) {
    console.warn(
      `[fetch-static] WARNING: priors cover only ${priorCount}/${catalogs.champions.length} ` +
        `champions (${Math.round(coverage * 100)}%) — a release build wants >=95%`,
    );
  }

  console.log(
    `[fetch-static] patch=${catalogs.patch} augments=${catalogs.augments.length} ` +
      `items=${catalogs.items.length} champions=${catalogs.champions.length} ` +
      `opggChampions=${opggAll.data.length} champSnapshots=${snapshots} ` +
      `priors=${priorCount} bytes=${bytes} out=${outDir} offline=${args.offline}${iconLine}`,
  );
}

main().catch((err: unknown) => {
  console.error('[fetch-static] failed:', err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
