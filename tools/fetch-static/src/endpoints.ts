import { patchFromVersions } from './patch.js';

const USER_AGENT = 'arena-brain/0.1 (personal project)';
const TIMEOUT_MS = 10_000;

export const DDRAGON_VERSIONS_URL = 'https://ddragon.leagueoflegends.com/api/versions.json';
export const CDRAGON_ARENA_URL = 'https://raw.communitydragon.org/latest/cdragon/arena/en_us.json';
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

export async function fetchOpggChampion(id: number): Promise<unknown> {
  return fetchJson(`${OPGG_ARENA_BASE}/${id}`);
}
