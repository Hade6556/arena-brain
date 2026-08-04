import { describe, expect, it } from 'vitest';
import { ALL_GAME_DATA_PATH, AllGameDataSchema } from '@arena-brain/shared';
import type { RawAllGameData } from '@arena-brain/shared';
import { generate } from '../scripts/genSynthetic.js';

const { meta, records } = generate();
const bodies = records.map((r) => r.body as RawAllGameData);

describe('genSynthetic generate()', () => {
  it('emits meta and ~900 allgamedata records at 1000ms cadence', () => {
    expect(meta.patch).toBe('16.15.1');
    expect(meta.notes).toContain('3x6');
    expect(records).toHaveLength(900);
    for (let i = 0; i < records.length; i++) {
      const record = records[i]!;
      expect(record.endpoint).toBe(ALL_GAME_DATA_PATH);
      expect(record.t).toBe(i * 1000);
    }
  });

  it('is deterministic', () => {
    const again = generate();
    expect(JSON.stringify(again.records[899])).toBe(JSON.stringify(records[899]));
    expect(JSON.stringify(again.records[450])).toBe(JSON.stringify(records[450]));
  });

  it('has 18 players all reporting ONE team string (real CHERRY shape), gameMode CHERRY', () => {
    for (const body of bodies) {
      expect(body.allPlayers).toHaveLength(18);
      expect(body.gameData.gameMode).toBe('CHERRY');
    }
    const first = bodies[0]!;
    // Verified against a real recording: the Live Client API reports "ORDER"
    // for every player in Arena — subteam grouping is NOT exposed. The fixture
    // mirrors reality so dev/replay exercises the same code paths as the field.
    const teams = new Set(first.allPlayers.map((p) => p.team));
    expect([...teams]).toEqual(['ORDER']);
    expect(first.allPlayers[0]!.riotId).toBe('You#DEV');
    expect(first.activePlayer?.riotId).toBe('You#DEV');
    const names = new Set(first.allPlayers.map((p) => p.championName));
    expect(names.size).toBe(18);
  });

  it('gameTime advances one second per record', () => {
    expect(bodies[0]!.gameData.gameTime).toBe(0);
    expect(bodies[899]!.gameData.gameTime).toBe(899);
  });

  it('has exactly one +500 edge and three +2500 edges in activePlayer gold', () => {
    const deltas: number[] = [];
    for (let i = 1; i < bodies.length; i++) {
      deltas.push((bodies[i]!.activePlayer?.currentGold ?? 0) - (bodies[i - 1]!.activePlayer?.currentGold ?? 0));
    }
    expect(deltas.filter((d) => d === 500)).toHaveLength(1);
    expect(deltas.filter((d) => d === 2500)).toHaveLength(3);
    expect(deltas.filter((d) => d === -750)).toHaveLength(1);
    expect(deltas.filter((d) => d === -2500)).toHaveLength(1);
    // income edges land at R1 start and R4/R6/R9 shop starts
    expect(deltas[2]).toBe(500); // body 2 -> 3
    expect(deltas[284]).toBe(2500); // s=285, R4 shop start
    expect(deltas[474]).toBe(2500); // s=475, R6 shop start
    expect(deltas[759]).toBe(2500); // s=760, R9 shop start
  });

  it('gold never goes negative and starts at 0', () => {
    expect(bodies[0]!.activePlayer?.currentGold).toBe(0);
    for (const body of bodies) expect(body.activePlayer?.currentGold ?? 0).toBeGreaterThanOrEqual(0);
  });

  it('purchases appear in the active player items after R3/R4 buys', () => {
    const before = bodies[200]!.allPlayers[0]!;
    expect(before.items).toHaveLength(0);
    const afterAnvil = bodies[210]!.allPlayers[0]!;
    expect(afterAnvil.items).toHaveLength(1);
    expect(afterAnvil.items[0]!.price).toBe(750);
    const afterLegendary = bodies[899]!.allPlayers[0]!;
    expect(afterLegendary.items).toHaveLength(2);
    expect(afterLegendary.items[1]!.price).toBe(2500);
    // mirrored on activePlayer (passthrough field)
    const ap = bodies[899]!.activePlayer as unknown as { items: Array<{ itemID: number }> };
    expect(ap.items).toHaveLength(2);
  });

  it('each combat window has 2-6 dead players with counting-down respawn timers', () => {
    for (let round = 1; round <= 9; round++) {
      const combatStart = (round - 1) * 95 + 45;
      const combatLastTick = round * 95 - 1;
      const deadAtEnd = bodies[combatLastTick]!.allPlayers.filter((p) => p.isDead);
      expect(deadAtEnd.length).toBeGreaterThanOrEqual(2);
      expect(deadAtEnd.length).toBeLessThanOrEqual(6);
      for (const p of deadAtEnd) expect(p.respawnTimer).toBeGreaterThan(0);
      // everyone alive again at the next shop tick
      const shopBody = bodies[combatLastTick + 1] ?? bodies[899]!;
      expect(shopBody.allPlayers.every((p) => !p.isDead && p.respawnTimer === 0)).toBe(true);
      // no one dead during shop
      expect(bodies[combatStart - 1]!.allPlayers.every((p) => !p.isDead)).toBe(true);
    }
  });

  it('respawn timer counts down between consecutive combat ticks', () => {
    outer: for (let i = 46; i < 94; i++) {
      const prev = bodies[i]!;
      const next = bodies[i + 1]!;
      for (let p = 0; p < 18; p++) {
        if (prev.allPlayers[p]!.isDead && next.allPlayers[p]!.isDead) {
          expect(next.allPlayers[p]!.respawnTimer).toBe(prev.allPlayers[p]!.respawnTimer - 1);
          break outer;
        }
      }
    }
  });

  it('kills and deaths accumulate on player scores', () => {
    const last = bodies[899]!;
    const totalKills = last.allPlayers.reduce((sum, p) => sum + p.scores.kills, 0);
    const totalDeaths = last.allPlayers.reduce((sum, p) => sum + p.scores.deaths, 0);
    expect(totalKills).toBe(totalDeaths);
    expect(totalDeaths).toBeGreaterThanOrEqual(18); // 9 combats x >=2 deaths
    const killEvents = last.events.Events.filter((e) => e.EventName === 'ChampionKill');
    expect(killEvents).toHaveLength(totalDeaths);
    const start = bodies[0]!;
    expect(start.allPlayers.every((p) => p.scores.kills === 0 && p.scores.deaths === 0)).toBe(true);
  });

  it('every body passes AllGameDataSchema', () => {
    for (const record of records) {
      const parsed = AllGameDataSchema.safeParse(record.body);
      expect(parsed.success).toBe(true);
    }
  });
});
