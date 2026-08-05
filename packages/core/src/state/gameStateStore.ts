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
    // Length alone missed equal-length in-place swaps (anvil pick replacing
    // an item with no gold movement) — the exact ticks the engine's own-build
    // rules need. championStats stays deliberately un-compared: float stats
    // jitter every tick and would turn the gate into a firehose.
    for (let j = 0; j < a.items.length; j++) {
      if (a.items[j]?.itemId !== b.items[j]?.itemId) return true;
      if (a.items[j]?.count !== b.items[j]?.count) return true;
    }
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
