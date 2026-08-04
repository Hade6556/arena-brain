/**
 * Deterministic generator for fixtures/replays/synthetic-3x6.jsonl.
 * 900s of a 3x6 Arena game (rounds 1-9 + trailing round-10 shop) at 1000ms cadence.
 * Economy script drives downstream phase detection: income edges are EXACTLY one
 * +500 (R1) and three +2500 (R4/R6/R9); combat rewards deliberately avoid 500/2500.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ALL_GAME_DATA_PATH, AllGameDataSchema } from '@arena-brain/shared';
import type { ReplayMeta, ReplayRecord } from '@arena-brain/shared';
import { serializeReplay } from '../src/format.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, '..', '..', '..');
const OUT_FILE = join(REPO_ROOT, 'fixtures', 'replays', 'synthetic-3x6.jsonl');

const SEED = 0x33_c6;
const SHOP_S = 45;
const COMBAT_S = 50;
const ROUND_S = SHOP_S + COMBAT_S;
const COMBAT_ROUNDS = 9;
const TOTAL_S = 900;
const CADENCE_MS = 1000;
const PLAYER_COUNT = 18;
const TEAM_SIZE = 3;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface ChampPick {
  ddragonId: string;
  name: string;
  key: number;
  primaryTag: string;
}

interface DdragonChampion {
  id: string;
  key: string;
  name: string;
  tags: string[];
}

interface DdragonItem {
  name: string;
  gold?: { total?: number; purchasable?: boolean };
  maps?: Record<string, boolean>;
  into?: string[];
  tags?: string[];
}

const TAG_ORDER = ['Fighter', 'Mage', 'Assassin', 'Marksman', 'Tank', 'Support'];

/** 3 champions per primary tag (6 tags x 3 = 18), interleaved so each team of 3 has 3 distinct tags. */
function pickChampions(): ChampPick[] {
  const raw = JSON.parse(readFileSync(join(REPO_ROOT, 'data', 'raw', 'ddragon-champion.json'), 'utf8')) as {
    data: Record<string, DdragonChampion>;
  };
  const byTag = new Map<string, ChampPick[]>();
  for (const champ of Object.values(raw.data)) {
    // Jade_* entries are event variants that duplicate real champions.
    if (champ.id.startsWith('Jade_')) continue;
    const tag = champ.tags[0];
    if (tag === undefined) continue;
    let bucket = byTag.get(tag);
    if (bucket === undefined) {
      bucket = [];
      byTag.set(tag, bucket);
    }
    bucket.push({ ddragonId: champ.id, name: champ.name, key: Number(champ.key), primaryTag: tag });
  }
  const picks: ChampPick[] = [];
  for (let slot = 0; slot < TEAM_SIZE; slot++) {
    for (const tag of TAG_ORDER) {
      const bucket = (byTag.get(tag) ?? []).sort((a, b) => a.ddragonId.localeCompare(b.ddragonId));
      const pick = bucket[slot];
      if (pick === undefined) throw new Error(`not enough champions with primary tag ${tag}`);
      picks.push(pick);
    }
  }
  return picks;
}

interface PurchasedItem {
  itemID: number;
  price: number;
  displayName: string;
}

function pickItems(rand: () => number): { statAnvil: PurchasedItem; legendary: PurchasedItem } {
  const raw = JSON.parse(readFileSync(join(REPO_ROOT, 'data', 'raw', 'ddragon-item.json'), 'utf8')) as {
    data: Record<string, DdragonItem>;
  };
  let statAnvil: PurchasedItem | null = null;
  const legendaries: PurchasedItem[] = [];
  for (const [id, item] of Object.entries(raw.data)) {
    if (item.maps?.['30'] !== true) continue;
    const total = item.gold?.total ?? 0;
    if (item.name === 'Stat Bonus' && total === 750) {
      statAnvil = { itemID: Number(id), price: total, displayName: item.name };
    }
    const isLegendary =
      total === 2500 &&
      item.gold?.purchasable !== false &&
      (item.into === undefined || item.into.length === 0) &&
      (item.tags?.length ?? 0) > 0;
    if (isLegendary) legendaries.push({ itemID: Number(id), price: total, displayName: item.name });
  }
  if (statAnvil === null) throw new Error('Stat Bonus (750g map-30) not found in ddragon-item.json');
  if (legendaries.length === 0) throw new Error('no map-30 legendaries found in ddragon-item.json');
  legendaries.sort((a, b) => a.itemID - b.itemID);
  const legendary = legendaries[Math.floor(rand() * legendaries.length)] as PurchasedItem;
  return { statAnvil, legendary };
}

interface Segment {
  round: number;
  phase: 'shop' | 'combat';
  start: number;
  end: number;
}

function segmentAt(s: number): Segment {
  if (s >= COMBAT_ROUNDS * ROUND_S) {
    return { round: COMBAT_ROUNDS + 1, phase: 'shop', start: COMBAT_ROUNDS * ROUND_S, end: TOTAL_S };
  }
  const round = Math.floor(s / ROUND_S) + 1;
  const roundStart = (round - 1) * ROUND_S;
  const within = s - roundStart;
  return within < SHOP_S
    ? { round, phase: 'shop', start: roundStart, end: roundStart + SHOP_S }
    : { round, phase: 'combat', start: roundStart + SHOP_S, end: roundStart + ROUND_S };
}

interface DeathScript {
  victim: number;
  killer: number;
  deathS: number;
  combatEnd: number;
}

export function generate(): { meta: ReplayMeta; records: ReplayRecord[] } {
  const rand = mulberry32(SEED);
  const champions = pickChampions();
  const { statAnvil, legendary } = pickItems(rand);

  // Gold deltas keyed by gameTime second. Only income edges are exactly 500/2500.
  const goldDeltas = new Map<number, number>();
  goldDeltas.set(3, 500); // R1 payout, single-tick jump shortly after game start
  goldDeltas.set(3 * ROUND_S, 2500); // R4 shop start (s=285)
  goldDeltas.set(5 * ROUND_S, 2500); // R6 shop start (s=475)
  goldDeltas.set(8 * ROUND_S, 2500); // R9 shop start (s=760)
  const anvilBuyS = 2 * ROUND_S + 15; // mid R3 shop (s=205)
  const legendaryBuyS = 3 * ROUND_S + 15; // mid R4 shop (s=300)
  goldDeltas.set(anvilBuyS, -statAnvil.price);
  goldDeltas.set(legendaryBuyS, -legendary.price);

  // Combat scripts: deaths + an end-of-combat gold reward in [200,449] (never 500/2500).
  const deaths: DeathScript[] = [];
  for (let round = 1; round <= COMBAT_ROUNDS; round++) {
    const combatStart = (round - 1) * ROUND_S + SHOP_S;
    const combatEnd = round * ROUND_S;
    goldDeltas.set(combatEnd - 1, 200 + Math.floor(rand() * 250));
    const deadCount = 2 + Math.floor(rand() * 5);
    const order = Array.from({ length: PLAYER_COUNT }, (_, i) => i);
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      const tmp = order[i] as number;
      order[i] = order[j] as number;
      order[j] = tmp;
    }
    for (let d = 0; d < deadCount; d++) {
      const victim = order[d] as number;
      let killer = Math.floor(rand() * PLAYER_COUNT);
      while (Math.floor(killer / TEAM_SIZE) === Math.floor(victim / TEAM_SIZE)) {
        killer = Math.floor(rand() * PLAYER_COUNT);
      }
      deaths.push({ victim, killer, deathS: combatStart + 3 + Math.floor(rand() * 40), combatEnd });
    }
  }
  deaths.sort((a, b) => a.deathS - b.deathS);

  const records: ReplayRecord[] = [];
  const kills = new Array<number>(PLAYER_COUNT).fill(0);
  const deathCounts = new Array<number>(PLAYER_COUNT).fill(0);
  const events: Array<Record<string, unknown>> = [{ EventID: 0, EventName: 'GameStart', EventTime: 0 }];
  let gold = 0;
  let nextDeathIdx = 0;

  for (let t = 0; t < TOTAL_S * CADENCE_MS; t += CADENCE_MS) {
    const s = t / CADENCE_MS;
    const seg = segmentAt(s);
    gold += goldDeltas.get(s) ?? 0;
    while (nextDeathIdx < deaths.length && (deaths[nextDeathIdx] as DeathScript).deathS <= s) {
      const death = deaths[nextDeathIdx] as DeathScript;
      kills[death.killer] = (kills[death.killer] ?? 0) + 1;
      deathCounts[death.victim] = (deathCounts[death.victim] ?? 0) + 1;
      events.push({
        EventID: events.length,
        EventName: 'ChampionKill',
        EventTime: death.deathS,
        KillerName: playerRiotId(champions, death.killer),
        VictimName: playerRiotId(champions, death.victim),
      });
      nextDeathIdx++;
    }

    const level = Math.min(18, 2 + seg.round);
    const youItems: Array<Record<string, unknown>> = [];
    if (s >= anvilBuyS) youItems.push(itemBody(statAnvil, 0));
    if (s >= legendaryBuyS) youItems.push(itemBody(legendary, 1));

    const allPlayers = champions.map((champ, i) => {
      const activeDeath =
        seg.phase === 'combat'
          ? deaths.find((d) => d.victim === i && d.deathS <= s && s < d.combatEnd && d.combatEnd === seg.end)
          : undefined;
      return {
        championName: champ.name,
        rawChampionName: `game_character_displayname_${champ.ddragonId}`,
        riotId: playerRiotId(champions, i),
        riotIdGameName: i === 0 ? 'You' : champ.ddragonId,
        riotIdTagLine: i === 0 ? 'DEV' : 'SYN',
        summonerName: i === 0 ? 'You' : champ.ddragonId,
        // Real CHERRY payloads report ONE team string for all 18 players
        // (verified against recordings/20260804-055957: every player "ORDER").
        // The fixture must mirror reality or dev/replay behaviour diverges
        // from the field — the old `T1..T6` keys hid exactly that divergence.
        team: 'ORDER',
        level,
        isBot: false,
        isDead: activeDeath !== undefined,
        respawnTimer: activeDeath !== undefined ? seg.end - s : 0,
        items: i === 0 ? youItems : [],
        scores: {
          kills: kills[i] ?? 0,
          deaths: deathCounts[i] ?? 0,
          assists: 0,
          creepScore: 0,
          wardScore: 0,
        },
        skinID: 0,
      };
    });

    const maxHealth = 640 + level * 92;
    const youDead = allPlayers[0]?.isDead === true;
    const body = {
      activePlayer: {
        riotId: 'You#DEV',
        summonerName: 'You',
        level,
        currentGold: gold,
        championStats: {
          abilityPower: 0,
          attackDamage: 60 + level * 4,
          attackSpeed: 0.65 + level * 0.02,
          armor: 33 + level * 4,
          magicResist: 32 + level * 2,
          maxHealth,
          currentHealth: youDead ? 0 : maxHealth,
          moveSpeed: 345,
          critChance: 0,
        },
        items: youItems,
      },
      allPlayers,
      events: { Events: events.slice() },
      gameData: {
        gameMode: 'CHERRY',
        gameTime: s,
        mapName: 'Map30',
        mapNumber: 30,
        mapTerrain: 'Default',
      },
    };

    const parsed = AllGameDataSchema.safeParse(body);
    if (!parsed.success) {
      throw new Error(`generated body at t=${t} failed AllGameDataSchema: ${parsed.error.message}`);
    }
    records.push({ t, endpoint: ALL_GAME_DATA_PATH, body });
  }

  return { meta: { patch: '16.15.1', notes: 'synthetic 3x6 arena, rounds 1-9' }, records };
}

function playerRiotId(champions: ChampPick[], i: number): string {
  return i === 0 ? 'You#DEV' : `${(champions[i] as ChampPick).ddragonId}#SYN`;
}

function itemBody(item: PurchasedItem, slot: number): Record<string, unknown> {
  return {
    itemID: item.itemID,
    slot,
    count: 1,
    price: item.price,
    displayName: item.displayName,
    canUse: false,
    consumable: false,
  };
}

function main(): void {
  const { meta, records } = generate();
  mkdirSync(dirname(OUT_FILE), { recursive: true });
  writeFileSync(OUT_FILE, serializeReplay(meta, records));
  console.log(`wrote ${records.length} records to ${OUT_FILE}`);
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
