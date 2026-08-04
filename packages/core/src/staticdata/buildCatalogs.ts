import { parse as parseYaml } from 'yaml';
import { normalizeSearchName } from '@arena-brain/shared';
import type {
  ArenaItemInfo,
  ArenaItemKind,
  AugmentInfo,
  AugmentRarity,
  Catalogs,
  ChampionBaseline,
} from '@arena-brain/shared';

export interface BuildCatalogsInput {
  patch: string;
  ddragonItems: unknown;
  ddragonChampions: unknown;
  cdragonArena: unknown;
  augmentTagsYaml?: string;
  itemTagsYaml?: string;
}

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

function clamp01(x: number): number {
  return Math.max(0, Math.min(1, x));
}

function parseTagsYaml(source: string | undefined): Record<string, string[]> {
  if (source === undefined || source.trim() === '') return {};
  let parsed: unknown;
  try {
    parsed = parseYaml(source);
  } catch {
    return {};
  }
  if (!isRecord(parsed)) return {};
  const out: Record<string, string[]> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (Array.isArray(value)) {
      out[key] = value.filter((v): v is string => typeof v === 'string');
    }
  }
  return out;
}

const RARITY_BY_CODE: Record<number, AugmentRarity> = {
  0: 'silver',
  1: 'gold',
  2: 'prismatic',
  4: 'event',
};

function stripMarkup(desc: string): string {
  return desc.replace(/<[^>]*>/g, '');
}

function buildAugments(cdragonArena: unknown, tagsByApiName: Record<string, string[]>): AugmentInfo[] {
  if (!isRecord(cdragonArena) || !Array.isArray(cdragonArena['augments'])) return [];
  const out: AugmentInfo[] = [];
  for (const entry of cdragonArena['augments']) {
    if (!isRecord(entry)) continue;
    const id = entry['id'];
    const apiName = entry['apiName'];
    const name = entry['name'];
    if (typeof id !== 'number' || typeof apiName !== 'string' || typeof name !== 'string') continue;
    const rarityCode = typeof entry['rarity'] === 'number' ? entry['rarity'] : -1;
    const desc = typeof entry['desc'] === 'string' ? entry['desc'] : undefined;
    const iconSmall = typeof entry['iconSmall'] === 'string' ? entry['iconSmall'] : undefined;
    out.push({
      id,
      apiName,
      name,
      searchName: normalizeSearchName(name),
      rarity: RARITY_BY_CODE[rarityCode] ?? 'event',
      ...(desc !== undefined ? { description: stripMarkup(desc) } : {}),
      ...(iconSmall !== undefined ? { iconPath: iconSmall } : {}),
      tags: tagsByApiName[apiName] ?? [],
    });
  }
  return out;
}

const ANVIL_ID_MIN = 220000;
const ANVIL_ID_MAX = 220011;

function itemKind(id: number, tags: string[], goldTotal: number): ArenaItemKind {
  if (id >= ANVIL_ID_MIN && id <= ANVIL_ID_MAX) return 'anvil';
  if (String(id).startsWith('44')) return 'prismatic';
  if (tags.includes('Boots')) return 'boots';
  if (tags.includes('Consumable')) return 'consumable';
  if (goldTotal >= 2000) return 'legendary';
  if (goldTotal <= 600) return 'starter';
  return 'other';
}

function buildItems(ddragonItems: unknown, extraTags: Record<string, string[]>): ArenaItemInfo[] {
  if (!isRecord(ddragonItems) || !isRecord(ddragonItems['data'])) return [];
  const out: ArenaItemInfo[] = [];
  for (const [key, value] of Object.entries(ddragonItems['data'])) {
    if (!isRecord(value)) continue;
    const maps = value['maps'];
    if (!isRecord(maps) || maps['30'] !== true) continue;
    const id = Number(key);
    if (!Number.isFinite(id)) continue;
    const name = typeof value['name'] === 'string' ? value['name'] : '';
    const ddragonTags = Array.isArray(value['tags'])
      ? value['tags'].filter((t): t is string => typeof t === 'string')
      : [];
    const gold = isRecord(value['gold']) && typeof value['gold']['total'] === 'number' ? value['gold']['total'] : 0;
    const extras = extraTags[String(id)] ?? extraTags[name] ?? [];
    out.push({
      id,
      name,
      searchName: normalizeSearchName(name),
      gold,
      kind: itemKind(id, ddragonTags, gold),
      tags: [...ddragonTags, ...extras],
    });
  }
  return out;
}

function buildChampions(ddragonChampions: unknown): ChampionBaseline[] {
  if (!isRecord(ddragonChampions) || !isRecord(ddragonChampions['data'])) return [];
  const out: ChampionBaseline[] = [];
  for (const value of Object.values(ddragonChampions['data'])) {
    if (!isRecord(value)) continue;
    const championId = Number(value['key']);
    const ddragonId = value['id'];
    const name = value['name'];
    if (!Number.isFinite(championId) || typeof ddragonId !== 'string' || typeof name !== 'string') continue;
    const info = isRecord(value['info']) ? value['info'] : {};
    const tags = Array.isArray(value['tags'])
      ? value['tags'].filter((t): t is string => typeof t === 'string')
      : [];
    const attack = typeof info['attack'] === 'number' ? info['attack'] : 0;
    const defense = typeof info['defense'] === 'number' ? info['defense'] : 0;
    const magic = typeof info['magic'] === 'number' ? info['magic'] : 0;
    const isSupport = tags.includes('Support');
    const isTank = tags.includes('Tank');
    out.push({
      championId,
      ddragonId,
      name,
      searchName: normalizeSearchName(name),
      ap: magic / 10,
      ad: attack / 10,
      tank: defense / 10,
      heal: isSupport ? 0.6 : 0.2,
      cc: clamp01((defense / 10) * 0.5 + (isTank ? 0.3 : 0) + (isSupport ? 0.2 : 0)),
    });
  }
  return out;
}

export function buildCatalogs(input: BuildCatalogsInput): Catalogs {
  return {
    patch: input.patch,
    augments: buildAugments(input.cdragonArena, parseTagsYaml(input.augmentTagsYaml)),
    items: buildItems(input.ddragonItems, parseTagsYaml(input.itemTagsYaml)),
    champions: buildChampions(input.ddragonChampions),
  };
}

export interface CatalogIndexes {
  augmentById: Map<number, AugmentInfo>;
  augmentBySearchName: Map<string, AugmentInfo>;
  itemById: Map<number, ArenaItemInfo>;
  itemBySearchName: Map<string, ArenaItemInfo>;
  championById: Map<number, ChampionBaseline>;
  championBySearchName: Map<string, ChampionBaseline>;
}

export function catalogIndexes(c: Catalogs): CatalogIndexes {
  const augmentById = new Map<number, AugmentInfo>();
  const augmentBySearchName = new Map<string, AugmentInfo>();
  for (const augment of c.augments) {
    augmentById.set(augment.id, augment);
    augmentBySearchName.set(augment.searchName, augment);
  }
  const itemById = new Map<number, ArenaItemInfo>();
  const itemBySearchName = new Map<string, ArenaItemInfo>();
  for (const item of c.items) {
    itemById.set(item.id, item);
    itemBySearchName.set(item.searchName, item);
  }
  const championById = new Map<number, ChampionBaseline>();
  const championBySearchName = new Map<string, ChampionBaseline>();
  for (const champion of c.champions) {
    championById.set(champion.championId, champion);
    championBySearchName.set(champion.searchName, champion);
  }
  return { augmentById, augmentBySearchName, itemById, itemBySearchName, championById, championBySearchName };
}
