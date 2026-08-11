import {
  normalizeSearchName,
  type ArenaItemInfo,
  type AugmentInfo,
  type Catalogs,
  type ChampionBaseline,
} from '@arena-brain/shared';

/**
 * Memoised id lookups over the catalogs.
 *
 * The engine ran `catalogs.items.find(...)` once per item per player per tick:
 * a 232-entry linear scan across ~90 held items, at the 3 Hz poll, for every
 * profile axis. That was tolerable with four axes and became the dominant cost
 * as soon as more were added. Keyed on the Catalogs object in a WeakMap, the
 * same pattern archetype.ts already uses for its per-context memo, so a
 * catalog reload (patch refresh) transparently builds a fresh index.
 */

interface CatalogIndex {
  itemById: Map<number, ArenaItemInfo>;
  augmentById: Map<number, AugmentInfo>;
  championById: Map<number, ChampionBaseline>;
  championBySearchName: Map<string, ChampionBaseline>;
}

const indexes = new WeakMap<Catalogs, CatalogIndex>();

function indexFor(catalogs: Catalogs): CatalogIndex {
  const cached = indexes.get(catalogs);
  if (cached !== undefined) return cached;
  const built: CatalogIndex = {
    itemById: new Map(catalogs.items.map((i) => [i.id, i])),
    augmentById: new Map(catalogs.augments.map((a) => [a.id, a])),
    championById: new Map(catalogs.champions.map((c) => [c.championId, c])),
    championBySearchName: new Map(catalogs.champions.map((c) => [c.searchName, c])),
  };
  indexes.set(catalogs, built);
  return built;
}

export function findItem(catalogs: Catalogs, id: number): ArenaItemInfo | undefined {
  return indexFor(catalogs).itemById.get(id);
}

export function findAugment(catalogs: Catalogs, id: number): AugmentInfo | undefined {
  return indexFor(catalogs).augmentById.get(id);
}

export function findChampionById(
  catalogs: Catalogs,
  championId: number | undefined,
): ChampionBaseline | undefined {
  if (championId === undefined) return undefined;
  return indexFor(catalogs).championById.get(championId);
}

/** Id first, then the normalized display name — the join normalize.ts may miss. */
export function findChampion(
  catalogs: Catalogs,
  championId: number | undefined,
  championName?: string,
): ChampionBaseline | undefined {
  const byId = findChampionById(catalogs, championId);
  if (byId !== undefined) return byId;
  if (championName === undefined) return undefined;
  return indexFor(catalogs).championBySearchName.get(normalizeSearchName(championName));
}
