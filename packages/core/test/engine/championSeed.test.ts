import { describe, expect, it } from 'vitest';
import type { ChampionBaseline } from '@arena-brain/shared';
import { championSeed } from '../../src/engine/championSeed.js';

/*
 * Ladder ORDER is the whole risk here — each row below encodes a trap that the
 * original buildHint comments called out by name. If a future edit reorders
 * the ladder, these are what catch it.
 */

function champ(overrides: Partial<ChampionBaseline>): ChampionBaseline {
  return {
    championId: 1,
    ddragonId: 'Test',
    name: 'Test',
    searchName: 'test',
    ap: 0.3,
    ad: 0.3,
    tank: 0.3,
    heal: 0.3,
    cc: 0.3,
    ...overrides,
  };
}

describe('championSeed ladder', () => {
  it('returns null for an unknown champion', () => {
    expect(championSeed(undefined)).toBeNull();
  });

  it('returns null when no row matches', () => {
    // Flat 0.3/0.3, no classes, no flags — nothing to say.
    expect(championSeed(champ({}))).toBeNull();
  });

  it('marksman first', () => {
    const seed = championSeed(champ({ classes: ['Marksman'], damageType: 'AD' }));
    expect(seed).toMatchObject({ key: 'crit', label: 'On-hit / Crit carry' });
  });

  /*
   * Leona/Nautilus/Braum: Support-classed but tank-frontline. In Arena they
   * build unkillable, so they must FALL THROUGH the enchanter row.
   */
  it('sends tank-frontline supports to Unkillable, not enchanter', () => {
    const seed = championSeed(
      champ({ classes: ['Support', 'Tank'], engage: 'tank-frontline', hasShield: true, tank: 0.8 }),
    );
    expect(seed?.label).toBe('Unkillable');
  });

  /*
   * The mirror trap: Karma/Renata are true enchanters that often carry
   * tank >= 0.6, so the enchanter row must be checked BEFORE the tank row.
   */
  it('catches true enchanters before the tank bucket', () => {
    const seed = championSeed(champ({ engage: 'enchanter', tank: 0.7, classes: ['Support'] }));
    expect(seed?.label).toBe('Shield & heal support');
  });

  it('kit-heal Fighters read as drain (the Aatrox shape)', () => {
    const seed = championSeed(
      champ({ classes: ['Fighter'], hasHeal: true, damageType: 'AD', heal: 0.6 }),
    );
    expect(seed).toMatchObject({ key: 'drain', label: 'Drain fighter' });
  });

  it('an AP kit never reads as drain', () => {
    const seed = championSeed(champ({ classes: ['Fighter'], hasHeal: true, damageType: 'AP' }));
    expect(seed?.label).toBe('AP burst');
  });

  /*
   * damageType is 'mixed' for 84 of 233 champions, so the raw-float fallback
   * is what keeps a third of the roster from having no direction at all.
   */
  it('falls back to the raw ap/ad gap for mixed damage', () => {
    expect(championSeed(champ({ damageType: 'mixed', ap: 0.8, ad: 0.2 }))?.label).toBe('AP burst');
    expect(championSeed(champ({ damageType: 'mixed', ap: 0.2, ad: 0.8 }))?.label).toBe('AD carry');
  });

  it('dashing skirmishers with no damage lean read as mobility', () => {
    const seed = championSeed(
      champ({ damageType: 'mixed', ap: 0.4, ad: 0.5, hasDash: true, engage: 'skirmisher' }),
    );
    expect(seed).toMatchObject({ key: 'move', label: 'Mobile skirmisher' });
  });

  /*
   * Rows 5-8 must carry NO boosts: kit-ap / kit-ad own the damage axis and
   * fire independently of ladder position. Otherwise an AP tank (Malphite:
   * tank 0.9, ap 0.7) would lose its AP boost to the tank branch.
   */
  it('damage-only rows contribute no tag boosts', () => {
    expect(championSeed(champ({ damageType: 'AP' }))?.tagBoosts).toEqual({});
    expect(championSeed(champ({ damageType: 'AD' }))?.tagBoosts).toEqual({});
  });

  it('an AP tank still lands on the tank row (kit-ap supplies the AP half)', () => {
    const seed = championSeed(champ({ classes: ['Tank'], tank: 0.9, ap: 0.7, damageType: 'AP' }));
    expect(seed?.key).toBe('tank');
  });

  it('the AD carry row has no archetype counterpart, by design', () => {
    // ARCHETYPE_TABLE has no plain-AD row; adding one would re-shuffle
    // item-based detection roster-wide (DDragon `Damage` is on 76 items).
    expect(championSeed(champ({ damageType: 'AD' }))?.key).toBeNull();
  });
});
