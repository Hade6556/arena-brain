import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { AllGameDataSchema, normalizeSearchName } from '@arena-brain/shared';
import type { Catalogs, ChampionBaseline } from '@arena-brain/shared';
import { normalizeAllGameData } from '../../src/state/normalize.js';

interface DdragonChampionFile {
  data: Record<string, { id: string; key: string; name: string }>;
}

const ddragon = JSON.parse(
  readFileSync(new URL('../../../../data/raw/ddragon-champion.json', import.meta.url), 'utf8'),
) as DdragonChampionFile;

// The raw fixture contains event reskins (e.g. Jade_Ahri key 60103) sharing a
// display name with the canonical champion — keep the lowest key per searchName.
const bySearchName = new Map<string, ChampionBaseline>();
for (const c of Object.values(ddragon.data)) {
  const searchName = normalizeSearchName(c.name);
  const championId = Number(c.key);
  const existing = bySearchName.get(searchName);
  if (existing && existing.championId <= championId) continue;
  bySearchName.set(searchName, {
    championId,
    ddragonId: c.id,
    name: c.name,
    searchName,
    ap: 0.5,
    ad: 0.5,
    tank: 0.5,
    heal: 0,
    cc: 0,
  });
}
const champions: ChampionBaseline[] = [...bySearchName.values()];

const catalogs: Catalogs = { patch: '16.15.1', augments: [], items: [], champions };

function mkRawPlayer(i: number, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    championName: 'Ahri',
    riotId: `Filler${i}#EUW`,
    summonerName: `Filler${i}#EUW`,
    team: String(Math.floor(i / 3) + 1),
    level: 3,
    isBot: false,
    isDead: false,
    respawnTimer: 0,
    items: [],
    scores: { kills: 0, deaths: 0, assists: 0, creepScore: 0, wardScore: 0 },
    ...overrides,
  };
}

function buildRaw() {
  const special = [
    mkRawPlayer(0, {
      championName: 'Miss Fortune',
      riotId: 'SelfName#EUW',
      summonerName: 'SelfName#EUW',
      level: 7,
      isDead: true,
      respawnTimer: 4.2,
      items: [
        { itemID: 3031, slot: 0, count: 1, price: 2500, displayName: 'Infinity Edge' },
        { itemID: 2010, slot: 1, count: 3, price: 50, consumable: true },
      ],
      scores: { kills: 5, deaths: 2, assists: 1, creepScore: 12, wardScore: 0 },
    }),
    mkRawPlayer(1, {
      championName: "Kha'Zix",
      riotId: undefined,
      riotIdGameName: 'Bravo',
      riotIdTagLine: 'NA1',
      summonerName: 'ShouldNotBeUsed',
    }),
    mkRawPlayer(2, {
      riotId: undefined,
      riotIdGameName: 'NoTagLine',
      summonerName: 'FallbackSummoner',
    }),
    mkRawPlayer(3, {
      championName: 'Not A Champion',
      riotId: undefined,
      summonerName: undefined,
    }),
  ];
  const fillers = Array.from({ length: 14 }, (_, k) => mkRawPlayer(k + 4));
  return AllGameDataSchema.parse({
    activePlayer: {
      riotId: 'SelfName#EUW',
      summonerName: 'SelfName#EUW',
      level: 7,
      currentGold: 1234.5,
      championStats: {
        attackDamage: 63.5,
        abilityPower: 0,
        armor: 38,
        magicResist: Number.NaN,
        attackSpeed: Number.POSITIVE_INFINITY,
        resourceType: 'MANA',
        nested: { a: 1 },
        maybeNull: null,
      },
    },
    allPlayers: [...special, ...fillers],
    events: {
      Events: [
        { EventID: 0, EventName: 'GameStart', EventTime: 0.05 },
        { EventID: 1, EventName: 'ChampionKill', EventTime: 61.3 },
      ],
    },
    gameData: { gameMode: 'CHERRY', gameTime: 123.45, mapName: 'Map30', mapNumber: 30 },
  });
}

describe('normalizeAllGameData', () => {
  it('normalizes an 18-player snapshot with catalogs', () => {
    const gs = normalizeAllGameData(buildRaw(), catalogs, 777);

    expect(gs.players).toHaveLength(18);
    expect(gs.gameMode).toBe('CHERRY');
    expect(gs.gameTime).toBe(123.45);
    expect(gs.mapNumber).toBe(30);
    expect(gs.receivedAt).toBe(777);
  });

  it('resolves riotId through every fallback branch', () => {
    const gs = normalizeAllGameData(buildRaw(), catalogs, 0);
    expect(gs.players[0]?.riotId).toBe('SelfName#EUW');
    expect(gs.players[1]?.riotId).toBe('Bravo#NA1');
    expect(gs.players[2]?.riotId).toBe('FallbackSummoner');
    expect(gs.players[3]?.riotId).toBe('unknown');
  });

  it('marks isSelf by matching activePlayer identity and sets me', () => {
    const gs = normalizeAllGameData(buildRaw(), catalogs, 0);
    expect(gs.players[0]?.isSelf).toBe(true);
    expect(gs.players.filter((p) => p.isSelf)).toHaveLength(1);
    expect(gs.me).toBe(gs.players[0]);
    expect(gs.activePlayer?.riotId).toBe('SelfName#EUW');
  });

  it('resolves championId via catalogs and leaves unknown champions undefined', () => {
    const gs = normalizeAllGameData(buildRaw(), catalogs, 0);
    expect(gs.players[0]?.championId).toBe(21);
    expect(gs.players[1]?.championId).toBe(121);
    expect(gs.players[3]?.championId).toBeUndefined();
    expect(gs.players[4]?.championId).toBe(103);
  });

  it('leaves championId undefined when catalogs are null', () => {
    const gs = normalizeAllGameData(buildRaw(), null, 0);
    expect(gs.players.every((p) => p.championId === undefined)).toBe(true);
  });

  it('keeps only finite numeric championStats', () => {
    const gs = normalizeAllGameData(buildRaw(), catalogs, 0);
    expect(gs.activePlayer?.championStats).toEqual({
      attackDamage: 63.5,
      abilityPower: 0,
      armor: 38,
    });
    expect(gs.activePlayer?.currentGold).toBe(1234.5);
    expect(gs.activePlayer?.level).toBe(7);
  });

  it('maps items, scores and events', () => {
    const gs = normalizeAllGameData(buildRaw(), catalogs, 0);
    expect(gs.players[0]?.items).toEqual([
      { itemId: 3031, slot: 0, count: 1, price: 2500 },
      { itemId: 2010, slot: 1, count: 3, price: 50 },
    ]);
    expect(gs.players[0]?.scores).toEqual({
      kills: 5,
      deaths: 2,
      assists: 1,
      creepScore: 12,
      wardScore: 0,
    });
    expect(gs.players[0]?.isDead).toBe(true);
    expect(gs.events).toEqual([
      { id: 0, name: 'GameStart', time: 0.05 },
      { id: 1, name: 'ChampionKill', time: 61.3 },
    ]);
  });

  it('handles a snapshot without activePlayer', () => {
    const raw = AllGameDataSchema.parse({
      allPlayers: [mkRawPlayer(0)],
      gameData: { gameMode: 'CHERRY', gameTime: 1 },
    });
    const gs = normalizeAllGameData(raw, catalogs, 5);
    expect(gs.activePlayer).toBeUndefined();
    expect(gs.me).toBeUndefined();
    expect(gs.players[0]?.isSelf).toBe(false);
  });
});
