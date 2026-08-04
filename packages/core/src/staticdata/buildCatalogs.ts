import { parse as parseYaml } from 'yaml';
import { normalizeSearchName } from '@arena-brain/shared';
import type {
  ArenaItemInfo,
  ArenaItemKind,
  AugmentInfo,
  AugmentRarity,
  Catalogs,
  ChampionBaseline,
  ChampionMeta,
  EngagePattern,
} from '@arena-brain/shared';
import { deriveAugmentTags } from './deriveAugmentTags.js';

export interface BuildCatalogsInput {
  patch: string;
  ddragonItems: unknown;
  ddragonChampions: unknown;
  cdragonArena: unknown;
  augmentTagsYaml?: string;
  itemTagsYaml?: string;
  /** DDragon championFull.json — passive/spell text for kit-boolean mining. Optional. */
  ddragonChampionFull?: unknown;
  /** OP.GG all-champions arena payload — meta strength per champion. Optional. */
  opggAll?: unknown;
}

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

function clamp01(x: number): number {
  return Math.max(0, Math.min(1, x));
}

/**
 * Accepts BOTH shapes:
 *  - nested (the real files):   `augments:\n  ADAPt: [ap]`
 *  - flat (older fixtures):     `ADAPt: [ap]`
 *
 * v0.2.1 only handled flat, while data/tags/*.yaml are nested — so every
 * curated tag was silently discarded and the shipped snapshot had 225 augments
 * with zero tags. The two test suites each validated one shape and never
 * crossed over; buildCatalogs.test.ts now runs the REAL files as a regression.
 */
function parseTagsYaml(
  source: string | undefined,
  rootKey: 'augments' | 'items',
): Record<string, string[]> {
  if (source === undefined || source.trim() === '') return {};
  let parsed: unknown;
  try {
    parsed = parseYaml(source);
  } catch {
    return {};
  }
  if (!isRecord(parsed)) return {};
  const nested = parsed[rootKey];
  const map = isRecord(nested) ? nested : parsed;
  const out: Record<string, string[]> = {};
  for (const [key, value] of Object.entries(map)) {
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
  // <br> becomes a real break first — plain tag-stripping ran paragraphs
  // together ("Summoner Spell.Channel your inner dancer...").
  return desc
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * A few Arena exclusives ship a whole CDragon tooltip as their DDragon name:
 * "<rarityLegendary>Fire at Will</rarityLegendary><br><subtitleLeft>...".
 * Plain stripMarkup keeps the subtitle ("Fire at Will\n500 Silver Serpents"),
 * whose searchName scores a margin-fragile ~0.76 against the OCR'd card title
 * — so only the first <br>-delimited line survives.
 */
function cleanItemName(raw: string): string {
  const firstLine = raw.split(/<br\s*\/?>/i, 1)[0] ?? raw;
  return stripMarkup(firstLine);
}

function buildAugments(
  cdragonArena: unknown,
  curatedByApiName: Record<string, string[]>,
): AugmentInfo[] {
  if (!isRecord(cdragonArena) || !Array.isArray(cdragonArena['augments'])) return [];
  // Curated YAML wins WHOLESALE per apiName (a human reviewed the whole
  // effect); derivation only fills the gaps it left.
  const derivedByApiName = deriveAugmentTags(cdragonArena);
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
    const curated = curatedByApiName[apiName];
    const derived = derivedByApiName[apiName];
    const tags = curated ?? derived ?? [];
    out.push({
      id,
      apiName,
      name,
      searchName: normalizeSearchName(name),
      rarity: RARITY_BY_CODE[rarityCode] ?? 'event',
      ...(desc !== undefined ? { description: stripMarkup(desc) } : {}),
      ...(iconSmall !== undefined ? { iconPath: iconSmall } : {}),
      tags,
      ...(curated !== undefined
        ? { tagSource: 'curated' as const }
        : derived !== undefined
          ? { tagSource: 'derived' as const }
          : {}),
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
    const name = typeof value['name'] === 'string' ? cleanItemName(value['name']) : '';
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

/** Kit booleans mined from championFull.json passive + spell description text. */
interface KitProfile {
  hasHardCc: boolean;
  hasDash: boolean;
  hasShield: boolean;
  hasHeal: boolean;
  hasExecute: boolean;
  hasTrueDamage: boolean;
  hasSustainVamp: boolean;
  hasInvuln: boolean;
  attackRange: number;
}

const KIT_RULES: Array<{ key: keyof Omit<KitProfile, 'attackRange'>; pattern: RegExp }> = [
  {
    key: 'hasHardCc',
    // `knock\w*` matches alone: kit text phrases it as "knocking enemies into
    // the air" (Malphite R) as often as "knock up", and DDragon ability text
    // uses knock* exclusively for displacement CC.
    pattern: /\b(stun|root|snare|charm|fear|terrif|taunt|knock\w*|airborne|into the air|suppress|sleep|polymorph)/i,
  },
  { key: 'hasDash', pattern: /\b(dash|blink|leap|lunge|vault|charges? (at|to|toward))/i },
  { key: 'hasShield', pattern: /\bshield/i },
  // hasHeal is handled separately (per-spell, with a healing-reduction guard).
  { key: 'hasExecute', pattern: /\bexecut|missing health/i },
  { key: 'hasTrueDamage', pattern: /true damage/i },
  { key: 'hasSustainVamp', pattern: /life ?steal|omnivamp|spell ?vamp|drain/i },
  { key: 'hasInvuln', pattern: /untargetable|invulnerab|stasis|immune to/i },
];

/**
 * hasHeal needs care the other booleans don't: "reduces healing received" and
 * "reduces ... regeneration" describe ANTI-heal, and matching them flagged
 * ~45% of the roster as healers (Varus, etc.). Evaluated per spell description
 * so one anti-heal passive cannot poison — or excuse — the rest of the kit.
 */
const HEAL_POSITIVE = /\bheal(s|ing)?\b|restor(es|ing) .{0,24}health|regenerates? \w{0,12} ?health/i;
const HEAL_NEGATIVE = /(reduc\w+|less|cut)\s+(\w+\s+){0,3}(self )?heal|healing (received|reduc)|grievous|reduc\w+\s+(\w+\s+){0,3}regenerat/i;

function spellHeals(description: string): boolean {
  return HEAL_POSITIVE.test(description) && !HEAL_NEGATIVE.test(description);
}

/** ddragonId -> concatenated, markup-stripped kit text + attack range. */
function mineKitProfiles(ddragonChampionFull: unknown): Map<string, KitProfile> {
  const out = new Map<string, KitProfile>();
  if (!isRecord(ddragonChampionFull) || !isRecord(ddragonChampionFull['data'])) return out;
  for (const [ddragonId, value] of Object.entries(ddragonChampionFull['data'])) {
    if (!isRecord(value)) continue;
    const parts: string[] = [];
    const passive = value['passive'];
    if (isRecord(passive) && typeof passive['description'] === 'string') {
      parts.push(passive['description']);
    }
    if (Array.isArray(value['spells'])) {
      for (const spell of value['spells']) {
        if (isRecord(spell) && typeof spell['description'] === 'string') {
          parts.push(spell['description']);
        }
      }
    }
    const text = parts.join('\n').replace(/<[^>]*>/g, ' ');
    const stats = isRecord(value['stats']) ? value['stats'] : {};
    const attackRange = typeof stats['attackrange'] === 'number' ? stats['attackrange'] : 0;
    const profile: KitProfile = {
      hasHardCc: false,
      hasDash: false,
      hasShield: false,
      hasHeal: parts.some((p) => spellHeals(p.replace(/<[^>]*>/g, ' '))),
      hasExecute: false,
      hasTrueDamage: false,
      hasSustainVamp: false,
      hasInvuln: false,
      attackRange,
    };
    for (const rule of KIT_RULES) profile[rule.key] = rule.pattern.test(text);
    out.set(ddragonId, profile);
  }
  return out;
}

/**
 * Coarse engage-pattern heuristic from class tags + kit. Deliberately simple —
 * it feeds counter rules that name a threat CLASS, never a guarantee.
 */
function engagePattern(tags: string[], kit: KitProfile | undefined): EngagePattern {
  if (tags.includes('Assassin')) return 'assassin';
  if (tags.includes('Tank')) return 'tank-frontline';
  if (tags.includes('Support')) {
    return kit !== undefined && (kit.hasHeal || kit.hasShield) ? 'enchanter' : 'poke';
  }
  if (tags.includes('Mage')) {
    return kit !== undefined && kit.attackRange >= 600 ? 'artillery' : 'poke';
  }
  if (tags.includes('Marksman')) return 'skirmisher';
  if (kit?.hasDash === true) return 'diver';
  return 'skirmisher';
}

/** championId -> meta strength from the OP.GG all-champions payload. */
function mineChampionMeta(opggAll: unknown): Map<number, ChampionMeta> {
  const out = new Map<number, ChampionMeta>();
  if (!isRecord(opggAll) || !Array.isArray(opggAll['data'])) return out;
  for (const entry of opggAll['data']) {
    if (!isRecord(entry)) continue;
    const id = entry['id'];
    if (typeof id !== 'number') continue;
    const stats = isRecord(entry['average_stats']) ? entry['average_stats'] : {};
    const num = (k: string): number | null => (typeof stats[k] === 'number' ? (stats[k] as number) : null);
    const play = num('play');
    const totalPlace = num('total_place');
    const firstPlace = num('first_place');
    // NOTE: the payload also carries `win` — deliberately NOT read. Win rates
    // never enter the catalogs (Riot policy firewall).
    out.set(id, {
      tier: num('tier'),
      rank: num('rank'),
      pickRate: num('pick_rate'),
      banRate: num('ban_rate'),
      avgPlace: play !== null && play > 0 && totalPlace !== null ? totalPlace / play : null,
      top1Rate: play !== null && play > 0 && firstPlace !== null ? firstPlace / play : null,
      plays: play,
    });
  }
  return out;
}

function buildChampions(
  ddragonChampions: unknown,
  ddragonChampionFull?: unknown,
  opggAll?: unknown,
): ChampionBaseline[] {
  if (!isRecord(ddragonChampions) || !isRecord(ddragonChampions['data'])) return [];
  const kits = mineKitProfiles(ddragonChampionFull);
  const metas = mineChampionMeta(opggAll);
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
    const kit = kits.get(ddragonId);
    const meta = metas.get(championId);
    out.push({
      championId,
      ddragonId,
      name,
      searchName: normalizeSearchName(name),
      ap: magic / 10,
      ad: attack / 10,
      tank: defense / 10,
      // kit text beats the class-tag heuristic when we have it
      heal: kit !== undefined ? (kit.hasHeal ? 0.6 : 0.2) : isSupport ? 0.6 : 0.2,
      cc: clamp01(
        (defense / 10) * 0.5 +
          (isTank ? 0.3 : 0) +
          (isSupport ? 0.2 : 0) +
          (kit?.hasHardCc === true ? 0.2 : 0),
      ),
      ...(tags.length > 0 ? { classes: tags } : {}),
      ...(kit !== undefined
        ? {
            hasHardCc: kit.hasHardCc,
            hasDash: kit.hasDash,
            hasShield: kit.hasShield,
            hasHeal: kit.hasHeal,
            hasExecute: kit.hasExecute,
            hasTrueDamage: kit.hasTrueDamage,
            hasSustainVamp: kit.hasSustainVamp,
            hasInvuln: kit.hasInvuln,
            damageType:
              magic >= 7 && attack <= 4
                ? ('AP' as const)
                : attack >= 7 && magic <= 4
                  ? ('AD' as const)
                  : ('mixed' as const),
            engage: engagePattern(tags, kit),
          }
        : {}),
      ...(meta !== undefined ? { meta } : {}),
    });
  }
  return out;
}

export function buildCatalogs(input: BuildCatalogsInput): Catalogs {
  return {
    patch: input.patch,
    augments: buildAugments(input.cdragonArena, parseTagsYaml(input.augmentTagsYaml, 'augments')),
    items: buildItems(input.ddragonItems, parseTagsYaml(input.itemTagsYaml, 'items')),
    champions: buildChampions(input.ddragonChampions, input.ddragonChampionFull, input.opggAll),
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
