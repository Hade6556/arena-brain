import type { Clock, GameState, PlayerState } from '@arena-brain/shared';

export interface FakeClock extends Clock {
  t: number;
  advance(ms: number): void;
}

export function mkClock(start = 0): FakeClock {
  return {
    t: start,
    now() {
      return this.t;
    },
    advance(ms: number) {
      this.t += ms;
    },
  };
}

export function mkPlayer(overrides: Partial<PlayerState> = {}): PlayerState {
  return {
    riotId: 'Player#TAG',
    championName: 'Ahri',
    championId: 103,
    team: '1',
    level: 3,
    isBot: false,
    isDead: false,
    respawnTimer: 0,
    items: [],
    scores: { kills: 0, deaths: 0, assists: 0, creepScore: 0, wardScore: 0 },
    isSelf: false,
    ...overrides,
  };
}

export function mkState(overrides: Partial<GameState> = {}): GameState {
  const players = overrides.players ?? [mkPlayer({ isSelf: true })];
  return {
    gameMode: 'CHERRY',
    gameTime: 10,
    players,
    me: players.find((p) => p.isSelf),
    activePlayer: { riotId: 'Player#TAG', level: 3, currentGold: 1000, championStats: {} },
    events: [],
    receivedAt: 0,
    ...overrides,
  };
}

export function withGold(base: GameState, currentGold: number): GameState {
  return {
    ...base,
    activePlayer: { riotId: 'Player#TAG', level: 3, championStats: {}, ...base.activePlayer, currentGold },
  };
}
