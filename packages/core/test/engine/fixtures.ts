import type {
  Catalogs,
  ChampionStatPriors,
  EnemyIntel,
  GameState,
  PlayerItemState,
  PlayerState,
} from '@arena-brain/shared';

export function makeCatalogs(): Catalogs {
  return {
    patch: '26.9',
    augments: [
      {
        id: 101,
        apiName: 'HealHater',
        name: 'Heal Hater',
        searchName: 'heal hater',
        rarity: 'gold',
        tags: ['antiheal'],
      },
      {
        id: 102,
        apiName: 'PlainBuff',
        name: 'Plain Buff',
        searchName: 'plain buff',
        rarity: 'gold',
        tags: [],
      },
      {
        id: 107,
        apiName: 'NullOrb',
        name: 'Null Orb',
        searchName: 'null orb',
        rarity: 'gold',
        tags: ['mr'],
      },
    ],
    items: [
      { id: 1001, name: 'Deathcap', searchName: 'deathcap', gold: 2500, kind: 'legendary', tags: ['SpellDamage'] },
      { id: 1002, name: 'Infinity Edge', searchName: 'infinity edge', gold: 2500, kind: 'legendary', tags: ['Damage', 'CriticalStrike'] },
      { id: 1003, name: 'Phantom Dancer', searchName: 'phantom dancer', gold: 2500, kind: 'legendary', tags: ['AttackSpeed', 'CriticalStrike'] },
      { id: 1004, name: 'Thornmail', searchName: 'thornmail', gold: 2500, kind: 'legendary', tags: ['Armor', 'Health', 'armor'] },
      { id: 1005, name: 'Spirit Visage', searchName: 'spirit visage', gold: 2500, kind: 'legendary', tags: ['SpellBlock', 'Health', 'mr'] },
      { id: 1006, name: 'Blade of the Ruined King', searchName: 'blade of the ruined king', gold: 2500, kind: 'legendary', tags: ['Damage', 'AttackSpeed', 'LifeSteal'] },
      { id: 1007, name: 'Dorans Blade', searchName: 'dorans blade', gold: 500, kind: 'starter', tags: ['Damage'] },
    ],
    champions: [
      { championId: 103, ddragonId: 'Ahri', name: 'Ahri', searchName: 'ahri', ap: 0.9, ad: 0.1, tank: 0.2, heal: 0.1, cc: 0.5 },
      { championId: 122, ddragonId: 'Darius', name: 'Darius', searchName: 'darius', ap: 0.1, ad: 0.8, tank: 0.6, heal: 0.4, cc: 0.3 },
      { championId: 16, ddragonId: 'Soraka', name: 'Soraka', searchName: 'soraka', ap: 0.7, ad: 0.1, tank: 0.2, heal: 0.9, cc: 0.4 },
      { championId: 86, ddragonId: 'Garen', name: 'Garen', searchName: 'garen', ap: 0.0, ad: 0.6, tank: 0.8, heal: 0.3, cc: 0.2 },
    ],
  };
}

export function makePlayer(
  overrides: Partial<PlayerState> & { championName: string; team: string },
): PlayerState {
  return {
    riotId: `${overrides.championName}#TST`,
    championId: undefined,
    level: 5,
    isBot: false,
    isDead: false,
    respawnTimer: 0,
    items: [],
    scores: { kills: 0, deaths: 0, assists: 0, creepScore: 0, wardScore: 0 },
    isSelf: false,
    ...overrides,
  };
}

export function makeItem(itemId: number, slot = 0): PlayerItemState {
  return { itemId, slot, count: 1, price: 0 };
}

export function makeGameState(players: PlayerState[], overrides: Partial<GameState> = {}): GameState {
  return {
    gameMode: 'CHERRY',
    gameTime: 300,
    players,
    me: players.find((p) => p.isSelf),
    activePlayer: { riotId: 'Me#TST', level: 5, currentGold: 1200, championStats: {} },
    events: [],
    receivedAt: 0,
    ...overrides,
  };
}

export function makeIntel(overrides: Partial<EnemyIntel['overall']> = {}): EnemyIntel {
  return {
    overall: {
      apShare: 0.3,
      adShare: 0.3,
      tankiness: 0.3,
      healing: 0.3,
      cc: 0.3,
      ...overrides,
    },
    teams: [],
  };
}

export function makePriors(overrides: Partial<ChampionStatPriors> = {}): ChampionStatPriors {
  return {
    championId: 86,
    patch: '26.9',
    fetchedAt: 0,
    source: 'snapshot',
    augments: [],
    prismItems: [],
    coreItems: [],
    boots: [],
    starterItems: [],
    synergies: [],
    ...overrides,
  };
}
