import { describe, expect, it } from 'vitest';
import type { ChampionBaseline } from '@arena-brain/shared';
import {
  CHAMPION_FIT_RULES,
  championFit,
  championTagSet,
  damageAxis,
} from '../../src/engine/championFit.js';
import type { EngineContext } from '../../src/engine/rules.js';
import { synergyVerdict } from '../../src/engine/synergyGraph.js';

function champ(overrides: Partial<ChampionBaseline>): ChampionBaseline {
  return {
    championId: 1,
    ddragonId: 'Test',
    name: 'Testy',
    searchName: 'test',
    ap: 0.3,
    ad: 0.3,
    tank: 0.3,
    heal: 0.3,
    cc: 0.3,
    ...overrides,
  };
}

const ctx = (p?: ChampionBaseline): EngineContext =>
  ({ champProfile: p }) as unknown as EngineContext;

const fires = (p: ChampionBaseline, id: string): boolean =>
  CHAMPION_FIT_RULES.find((r) => r.id === id)!.when(p);

describe('championTagSet', () => {
  /*
   * The aliasing is the reason ITEM offers stopped being champion-blind: 76
   * items carry DDragon `Damage` and only 5 carry a curated `ad`; 24 carry
   * `CriticalStrike` and ZERO carry `crit`.
   */
  it('aliases DDragon stat tags onto the curated vocabulary', () => {
    const set = championTagSet(['Damage', 'SpellBlock', 'CriticalStrike']);
    expect(set.has('ad')).toBe(true);
    expect(set.has('mr')).toBe(true);
    expect(set.has('crit')).toBe(true);
  });

  it('keeps the original spellings too', () => {
    expect(championTagSet(['Damage']).has('damage')).toBe(true);
  });

  /*
   * NonbootsMovement rides on 44 of 232 items — the lethality core, tank
   * statlines, attack-speed items alike — so it is not a build signal and must
   * not alias onto `movement`.
   */
  it('does not alias NonbootsMovement onto movement', () => {
    expect(championTagSet(['NonbootsMovement']).has('movement')).toBe(false);
  });
});

describe('damageAxis', () => {
  it('reads damageType when it is decisive', () => {
    expect(damageAxis(champ({ damageType: 'AP' }))).toBe('AP');
    expect(damageAxis(champ({ damageType: 'AD' }))).toBe('AD');
  });

  it('falls back to the raw float gap for the 84 mixed champions', () => {
    expect(damageAxis(champ({ damageType: 'mixed', ap: 0.8, ad: 0.2 }))).toBe('AP');
    expect(damageAxis(champ({ damageType: 'mixed', ap: 0.2, ad: 0.8 }))).toBe('AD');
  });

  it('stays null for a genuinely even mixed kit', () => {
    expect(damageAxis(champ({ damageType: 'mixed', ap: 0.5, ad: 0.5 }))).toBeNull();
    expect(damageAxis(undefined)).toBeNull();
  });
});

describe('champion fit rules', () => {
  it('returns exactly nothing without a champion profile', () => {
    expect(championFit(ctx(), ['ap', 'crit', 'heal'])).toEqual({
      boost: 0,
      penalty: 0,
      hits: [],
    });
  });

  it('an AP kit is boosted by AP and penalised by crit/AD', () => {
    const fit = championFit(ctx(champ({ damageType: 'AP' })), ['ap', 'crit']);
    expect(fit.boost).toBe(6);
    expect(fit.penalty).toBe(5);
  });

  /*
   * The penalties are the only thing that makes an off-kit card actively LOSE
   * points at round 1 with zero build evidence. Without them the engine can
   * promote but never demote.
   */
  it('an off-axis card takes penalty with no boost', () => {
    const fit = championFit(ctx(champ({ damageType: 'AD' })), ['ap']);
    expect(fit.boost).toBe(0);
    expect(fit.penalty).toBe(5);
  });

  /*
   * The `?? 0` trap: `(attackRange ?? 0) < 350` would flag the ENTIRE roster
   * as melee until the snapshot is rebuilt. Absence must mean unknown.
   */
  it('an absent attackRange fires neither melee nor ranged', () => {
    const p = champ({});
    expect(fires(p, 'kit-melee')).toBe(false);
    expect(fires(p, 'kit-ranged')).toBe(false);
    expect(fires(p, 'kit-immobile')).toBe(false);
  });

  it('classifies melee and ranged from attackRange', () => {
    expect(fires(champ({ attackRange: 125 }), 'kit-melee')).toBe(true);
    expect(fires(champ({ attackRange: 550 }), 'kit-ranged')).toBe(true);
  });

  it('leaves the 350-499 band unclassified on purpose', () => {
    const p = champ({ attackRange: 400 });
    expect(fires(p, 'kit-melee')).toBe(false);
    expect(fires(p, 'kit-ranged')).toBe(false);
  });

  it('a dashless melee champion values move speed', () => {
    expect(fires(champ({ attackRange: 125, hasDash: false }), 'kit-immobile')).toBe(true);
    expect(fires(champ({ attackRange: 125, hasDash: true }), 'kit-immobile')).toBe(false);
  });

  it('assassins are penalised for sustained-DPS cards', () => {
    const fit = championFit(ctx(champ({ classes: ['Assassin'] })), ['onhit', 'attackspeed']);
    expect(fit.penalty).toBe(9);
  });

  it('every reason names the champion', () => {
    const p = champ({ damageType: 'AP', hasHeal: true, attackRange: 550, hasHardCc: false });
    const fit = championFit(ctx(p), ['ap', 'heal', 'cc', 'crit']);
    expect(fit.hits.length).toBeGreaterThan(1);
    for (const hit of fit.hits) expect(hit.text).toContain('Testy');
  });

  /*
   * Worst-case co-fire must not exceed CHAMP_MAX_PENALTY (18) in scoring.ts —
   * beyond that the extra penalty is silently discarded and the magnitudes
   * here would be lying about their effect.
   */
  it('worst-case penalty stays within the scorer cap', () => {
    const apAssassin = champ({ damageType: 'AP', classes: ['Assassin'] });
    const fit = championFit(ctx(apAssassin), ['ad', 'crit', 'onhit', 'attackspeed']);
    expect(fit.penalty).toBeLessThanOrEqual(18);
  });
});

/*
 * The champion's kit is a capability provider for the synergy graph.
 *
 * Regression: a CC-payoff augment offered to a champion whose kit is entirely
 * crowd control (Maokai, cc 1.0, hasHardCc true) was marked dead-without-CC —
 * full DEAD_PENALTY plus the reason "Needs crowd control — you have none yet".
 * The graph only asked what the BUILD provided and never what the CHAMPION did.
 */
describe('champion kit as a capability source', () => {
  const ccPayoff = {
    id: 9101,
    apiName: 'ChainReaction',
    name: 'Chain Reaction',
    searchName: 'chain reaction',
    rarity: 'gold' as const,
    tags: ['cc'],
    capabilities: { provides: [], wants: [], deadWithout: ['cc-source' as const] },
  };
  const catalogs = {
    patch: '26.9',
    augments: [ccPayoff],
    items: [],
    champions: [] as ChampionBaseline[],
  };
  const base = (over: Partial<ChampionBaseline>) => champ(over);

  it('a hard-CC kit satisfies a cc-source requirement', () => {
    const withCc = synergyVerdict(
      { catalogs, champProfile: base({ hasHardCc: true }) } as unknown as EngineContext,
      ccPayoff.id,
    );
    expect(withCc.penalty).toBe(0);
    expect(withCc.reasons.join(' ')).not.toContain('none yet');
  });

  it('a kit without hard CC still reads as dead', () => {
    const withoutCc = synergyVerdict(
      { catalogs, champProfile: base({ hasHardCc: false }) } as unknown as EngineContext,
      ccPayoff.id,
    );
    expect(withoutCc.penalty).toBeGreaterThan(0);
  });

  it('an unknown champion behaves as before', () => {
    const unknown = synergyVerdict({ catalogs } as unknown as EngineContext, ccPayoff.id);
    expect(unknown.penalty).toBeGreaterThan(0);
  });
});
