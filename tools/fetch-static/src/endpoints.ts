import { patchFromVersions } from './patch.js';
import { WIKI_AUGMENT_DATA_URL } from './wikiAugments.js';

const USER_AGENT = 'arena-brain/0.1 (personal project)';
const TIMEOUT_MS = 10_000;

export const DDRAGON_VERSIONS_URL = 'https://ddragon.leagueoflegends.com/api/versions.json';
export const CDRAGON_ARENA_URL = 'https://raw.communitydragon.org/latest/cdragon/arena/en_us.json';
/**
 * The AUTHORITATIVE augment list. cdragon/arena/en_us.json is a curated subset
 * that lags the live game (it shipped 225 while Glass Cannon, Mercy, Pinball,
 * Kill Secured and ~300 others were already in rotation), so every one of those
 * cards read fine on screen and then failed to match anything. This file has
 * name + rarity + icon for all of them; it carries no description, so merged-in
 * entries are recognizable but untagged.
 */
export const CDRAGON_CHERRY_AUGMENTS_URL =
  'https://raw.communitydragon.org/latest/plugins/rcp-be-lol-game-data/global/default/v1/cherry-augments.json';
export const OPGG_ARENA_BASE = 'https://lol-api-champion.op.gg/api/global/champions/arena';

async function fetchJson(url: string): Promise<unknown> {
  const res = await fetch(url, {
    headers: { 'user-agent': USER_AGENT, accept: 'application/json' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`GET ${url} -> ${res.status} ${res.statusText}`);
  }
  return res.json();
}

export async function fetchLatestPatch(): Promise<string> {
  return patchFromVersions(await fetchJson(DDRAGON_VERSIONS_URL));
}

export async function fetchDdragonItems(patch: string): Promise<unknown> {
  return fetchJson(`https://ddragon.leagueoflegends.com/cdn/${patch}/data/en_US/item.json`);
}

export async function fetchDdragonChampions(patch: string): Promise<unknown> {
  return fetchJson(`https://ddragon.leagueoflegends.com/cdn/${patch}/data/en_US/champion.json`);
}

export async function fetchCdragonArena(): Promise<unknown> {
  return fetchJson(CDRAGON_ARENA_URL);
}

export async function fetchOpggAll(): Promise<unknown> {
  return fetchJson(OPGG_ARENA_BASE);
}

export async function fetchDdragonChampionFull(patch: string): Promise<unknown> {
  return fetchJson(`https://ddragon.leagueoflegends.com/cdn/${patch}/data/en_US/championFull.json`);
}

/**
 * Narrowly-scoped retry (2 attempts, small jitter) for the bulk per-champion
 * path only: with --champs all a single transient failure used to silently and
 * permanently drop that champion from the shipped snapshot.
 */
export async function fetchOpggChampion(id: number): Promise<unknown> {
  try {
    return await fetchJson(`${OPGG_ARENA_BASE}/${id}`);
  } catch (firstError) {
    await new Promise((r) => setTimeout(r, 500 + Math.floor(Math.random() * 500)));
    try {
      return await fetchJson(`${OPGG_ARENA_BASE}/${id}`);
    } catch {
      throw firstError;
    }
  }
}

export async function fetchCherryAugments(): Promise<unknown> {
  return fetchJson(CDRAGON_CHERRY_AUGMENTS_URL);
}

/**
 * The wiki Lua module is TEXT, not JSON — fetched separately from fetchJson.
 * Best-effort: a wiki outage must never fail a catalog build, so callers treat
 * a null as "no fallback descriptions this run".
 */
export async function fetchWikiAugmentModule(): Promise<string | null> {
  try {
    const res = await fetch(WIKI_AUGMENT_DATA_URL, {
      headers: { 'user-agent': USER_AGENT },
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  }
}
