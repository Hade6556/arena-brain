import { NEUTRAL_COUNTER_AXES } from '@arena-brain/shared';
import type {
  Catalogs,
  ChampionStatPriors,
  CounterAxes,
  EnemyIntel,
  GameState,
  PlayerItemState,
  PlayerState,
  TeamThreat,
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
      {
        id: 108,
        apiName: 'Firebrand',
        name: 'Firebrand',
        searchName: 'firebrand',
        rarity: 'gold',
        tags: ['burn', 'ap'],
      },
      {
        id: 110,
        apiName: 'WildFire',
        name: 'Wild Fire',
        searchName: 'wild fire',
        rarity: 'gold',
        tags: ['burn'],
      },
      {
        id: 111,
        apiName: 'DeadlyPrecision',
        name: 'Deadly Precision',
        searchName: 'deadly precision',
        rarity: 'gold',
        tags: ['crit'],
      },
      {
        id: 112,
        apiName: 'VampiricRune',
        name: 'Vampiric Rune',
        searchName: 'vampiric rune',
        rarity: 'gold',
        tags: ['sustain'],
      },
      {
        id: 113,
        apiName: 'GuardianLight',
        name: 'Guardian Light',
        searchName: 'guardian light',
        rarity: 'gold',
        tags: ['heal', 'shield'],
      },
      {
        id: 114,
        apiName: 'Windrider',
        name: 'Windrider',
        searchName: 'windrider',
        rarity: 'gold',
        tags: ['movement', 'dash'],
      },
      {
        id: 115,
        apiName: 'BloodPact',
        name: 'Blood Pact',
        searchName: 'blood pact',
        rarity: 'gold',
        tags: ['sustain'],
      },
      {
        id: 116,
        apiName: 'Typhoon',
        name: 'Typhoon',
        searchName: 'typhoon',
        rarity: 'silver',
        tags: ['onhit'],
      },
      {
        id: 117,
        apiName: 'BluntEdge',
        name: 'Blunt Edge',
        searchName: 'blunt edge',
        rarity: 'silver',
        tags: ['ad'],
      },
    ],
    items: [
      { id: 1001, name: 'Deathcap', searchName: 'deathcap', gold: 2500, kind: 'legendary', tags: ['SpellDamage'] },
      { id: 1002, name: 'Infinity Edge', searchName: 'infinity edge', gold: 2500, kind: 'legendary', tags: ['Damage', 'CriticalStrike'] },
      { id: 1003, name: 'Phantom Dancer', searchName: 'phantom dancer', gold: 2500, kind: 'legendary', tags: ['AttackSpeed', 'CriticalStrike'] },
      { id: 1004, name: 'Thornmail', searchName: 'thornmail', gold: 2500, kind: 'legendary', tags: ['Armor', 'Health', 'armor'] },
      { id: 1005, name: 'Spirit Visage', searchName: 'spirit visage', gold: 2500, kind: 'legendary', tags: ['SpellBlock', 'Health', 'mr', 'heal', 'sustain', 'tank'] },
      { id: 1006, name: 'Blade of the Ruined King', searchName: 'blade of the ruined king', gold: 2500, kind: 'legendary', tags: ['Damage', 'AttackSpeed', 'LifeSteal'] },
      { id: 1007, name: 'Dorans Blade', searchName: 'dorans blade', gold: 500, kind: 'starter', tags: ['Damage'] },
      { id: 1008, name: "Dead Man's Plate", searchName: 'dead mans plate', gold: 2500, kind: 'legendary', tags: ['Armor', 'Health', 'NonbootsMovement', 'movement', 'tank'] },
      { id: 1009, name: 'Riftmaker', searchName: 'riftmaker', gold: 2500, kind: 'legendary', tags: ['Health', 'SpellDamage', 'SpellVamp', 'sustain'] },
      { id: 1010, name: 'Sunfire Aegis', searchName: 'sunfire aegis', gold: 2500, kind: 'legendary', tags: ['Armor', 'Health', 'burn', 'tank'] },
      { id: 1011, name: 'Force of Nature', searchName: 'force of nature', gold: 2500, kind: 'legendary', tags: ['SpellBlock', 'Health', 'NonbootsMovement', 'movement', 'tank'] },
      { id: 1012, name: 'Unending Despair', searchName: 'unending despair', gold: 2500, kind: 'legendary', tags: ['Armor', 'Health', 'sustain', 'tank'] },
      { id: 1013, name: 'Moonstone Renewer', searchName: 'moonstone renewer', gold: 2500, kind: 'legendary', tags: ['Health', 'SpellDamage', 'ManaRegen', 'allysupport', 'heal'] },
      { id: 1014, name: 'Dawncore', searchName: 'dawncore', gold: 2500, kind: 'legendary', tags: ['SpellDamage', 'ManaRegen', 'allysupport', 'heal'] },
      { id: 1015, name: "Nashor's Tooth", searchName: 'nashors tooth', gold: 2500, kind: 'legendary', tags: ['AttackSpeed', 'SpellDamage', 'OnHit', 'onhit'] },
    ],
    champions: [
      { championId: 103, ddragonId: 'Ahri', name: 'Ahri', searchName: 'ahri', ap: 0.9, ad: 0.1, tank: 0.2, heal: 0.1, cc: 0.5 },
      { championId: 122, ddragonId: 'Darius', name: 'Darius', searchName: 'darius', ap: 0.1, ad: 0.8, tank: 0.6, heal: 0.4, cc: 0.3 },
      { championId: 16, ddragonId: 'Soraka', name: 'Soraka', searchName: 'soraka', ap: 0.7, ad: 0.1, tank: 0.2, heal: 0.9, cc: 0.4 },
      { championId: 86, ddragonId: 'Garen', name: 'Garen', searchName: 'garen', ap: 0.0, ad: 0.6, tank: 0.8, heal: 0.3, cc: 0.2 },
      { championId: 117, ddragonId: 'Lulu', name: 'Lulu', searchName: 'lulu', ap: 0.7, ad: 0.1, tank: 0.2, heal: 0.6, cc: 0.7, classes: ['Support', 'Mage'], engage: 'enchanter', hasHeal: true, hasShield: true },
      { championId: 157, ddragonId: 'Yasuo', name: 'Yasuo', searchName: 'yasuo', ap: 0.4, ad: 0.5, tank: 0.3, heal: 0.1, cc: 0.3, damageType: 'mixed', hasDash: true, engage: 'skirmisher' },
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

export function makeAxes(overrides: Partial<CounterAxes> = {}): CounterAxes {
  return { ...NEUTRAL_COUNTER_AXES, ...overrides };
}

/**
 * Overrides apply to `overall` (the common case); pass `intel` for the
 * per-team fields so a test that only cares about the lobby mix stays a
 * one-liner.
 */
export function makeIntel(
  overrides: Partial<EnemyIntel['overall']> = {},
  intel: Partial<Omit<EnemyIntel, 'overall'>> = {},
): EnemyIntel {
  return {
    overall: {
      apShare: 0.3,
      adShare: 0.3,
      tankiness: 0.3,
      healing: 0.3,
      cc: 0.3,
      ...overrides,
    },
    overallAxes: makeAxes(),
    teams: [],
    liveTeamCount: 0,
    grouping: 'unknown',
    ...intel,
  };
}

export function makeTeamThreat(
  overrides: Partial<TeamThreat> & { teamKey: string },
): TeamThreat {
  return {
    champions: [],
    kills: 0,
    profile: { apShare: 0.3, adShare: 0.3, tankiness: 0.3, healing: 0.3, cc: 0.3 },
    axes: makeAxes(),
    eliminated: false,
    aliveCount: 3,
    ...overrides,
  };
}

export function makeResolvedPick(
  overrides: Partial<import('@arena-brain/shared').PickRecord> = {},
): import('@arena-brain/shared').PickRecord {
  return {
    seq: 0,
    kind: 'augment',
    round: 4,
    roundConfidence: 'high',
    candidates: [{ id: 108, name: 'Firebrand' }],
    unknownSlotCount: 0,
    resolvedId: 108,
    resolvedName: 'Firebrand',
    resolvedVia: 'elimination',
    certainty: 0.9,
    recordedAt: 0,
    ...overrides,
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
