import { EventEmitter } from 'node:events';
import type { GameState } from '@arena-brain/shared';

export interface GameStateChange {
  current: GameState;
  previous: GameState | null;
}

export function meaningfulDiff(prev: GameState | null, cur: GameState): boolean {
  if (prev === null) return true;
  if (prev.gameMode !== cur.gameMode) return true;
  if (prev.players.length !== cur.players.length) return true;
  if (prev.activePlayer?.currentGold !== cur.activePlayer?.currentGold) return true;
  for (let i = 0; i < cur.players.length; i++) {
    const a = prev.players[i];
    const b = cur.players[i];
    if (a === undefined || b === undefined) return true;
    if (a.items.length !== b.items.length) return true;
    if (a.level !== b.level) return true;
    if (a.isDead !== b.isDead) return true;
    if (a.scores.kills !== b.scores.kills) return true;
    if (a.scores.deaths !== b.scores.deaths) return true;
  }
  return false;
}

export class GameStateStore extends EventEmitter {
  #current: GameState | null = null;
  #previous: GameState | null = null;

  get current(): GameState | null {
    return this.#current;
  }

  get previous(): GameState | null {
    return this.#previous;
  }

  update(gs: GameState): void {
    const previous = this.#current;
    this.#previous = previous;
    this.#current = gs;
    if (meaningfulDiff(previous, gs)) {
      const change: GameStateChange = { current: gs, previous };
      this.emit('change', change);
    }
  }
}
