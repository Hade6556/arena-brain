import { describe, expect, it } from 'vitest';
import type { ChampionBaseline } from '@arena-brain/shared';
import { buildHint, detectArchetype } from '../../src/engine/archetype.js';
import type { EngineContext } from '../../src/engine/rules.js';
import { makeCatalogs, makeItem, makePlayer } from './fixtures.js';

const catalogs = makeCatalogs();

function ctx(overrides: Partial<EngineContext> = {}): EngineContext {
  return { intel: null, priors: null, catalogs, round: 5, ...overrides };
}

function meWith(...itemIds: number[]) {
  return makePlayer({
    championName: 'Garen',
    team: 'T1',
    isSelf: true,
    items: itemIds.map((id, i) => makeItem(id, i)),
  });
}

describe('detectArchetype', () => {
  it('reads two tank items as the unkillable build', () => {
    // Thornmail (Armor/Health) + Spirit Visage (SpellBlock/Health)
    const archetype = detectArchetype(ctx({ me: meWith(1004, 1005) }));
    expect(archetype?.key).toBe('tank');
    expect(archetype?.label).toBe('Unkillable');
    expect(archetype?.tags).toContain('mr');
  });

  it('reads two crit items as a crit carry', () => {
    // IE + Phantom Dancer (also AttackSpeed — crit still wins at 2 vs 1)
    expect(detectArchetype(ctx({ me: meWith(1002, 1003) }))?.key).toBe('crit');
  });

  it('prefers the damage identity when tank items tie it', () => {
    const archetype = detectArchetype(ctx({ me: meWith(1002, 1003, 1004, 1005) }));
    expect(archetype?.key).toBe('crit');
  });

  it('reads high live resists as tank even without tank items', () => {
    // tank AUGMENTS raise armor/MR without appearing in the item list
    const archetype = detectArchetype(
      ctx({ me: meWith(1007), myStats: { armor: 140, magicResist: 100 } }),
    );
    expect(archetype?.key).toBe('tank');
  });

  it('stays null before the build commits', () => {
    expect(detectArchetype(ctx({ me: meWith(1002), myStats: { armor: 60, magicResist: 40 } }))).toBeNull();
  });
});

describe('buildHint', () => {
  it('labels a committed build', () => {
    expect(buildHint(ctx({ me: meWith(1004, 1005) }))).toBe(
      'Your build: Unkillable — matching picks boosted',
    );
  });

  it('suggests a meta direction from the kit in early rounds', () => {
    const profile = { ...catalogs.champions[0]!, classes: ['Marksman'] } as ChampionBaseline;
    expect(buildHint(ctx({ round: 2, champProfile: profile }))).toBe(
      'Meta direction: On-hit / Crit carry',
    );
  });

  it('suggests unkillable for tank-baseline kits early', () => {
    // Garen baseline: tank 0.8
    const profile = catalogs.champions.find((c) => c.name === 'Garen') as ChampionBaseline;
    expect(buildHint(ctx({ round: 2, champProfile: profile }))).toBe(
      'Meta direction: Unkillable',
    );
  });

  it('stays quiet mid-game with no committed build', () => {
    const profile = catalogs.champions.find((c) => c.name === 'Garen') as ChampionBaseline;
    expect(buildHint(ctx({ round: 6, champProfile: profile }))).toBeNull();
  });
});
