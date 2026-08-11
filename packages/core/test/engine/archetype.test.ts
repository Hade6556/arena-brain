import { describe, expect, it } from 'vitest';
import type { ChampionBaseline } from '@arena-brain/shared';
import { buildHint, detectArchetype, pickedTagWeight } from '../../src/engine/archetype.js';
import type { EngineContext } from '../../src/engine/rules.js';
import { makeCatalogs, makeItem, makePlayer, makeResolvedPick } from './fixtures.js';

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

describe('pick history in archetype detection', () => {
  const critPick = makeResolvedPick({
    candidates: [{ id: 111, name: 'Deadly Precision' }],
    resolvedId: 111,
    resolvedName: 'Deadly Precision',
    resolvedVia: 'tray',
    certainty: 1,
  });

  it('weights resolved picks by certainty, per pick', () => {
    const c = ctx({ pickHistory: { picks: [critPick] } });
    expect(pickedTagWeight(c, ['crit'])).toBe(1);
    expect(pickedTagWeight(c, ['burn'])).toBe(0);
  });

  it('one crit item + one resolved crit pick commits the crit build', () => {
    // a single crit item alone is below the commitment threshold...
    expect(detectArchetype(ctx({ me: meWith(1002) }))).toBeNull();
    // ...the resolved pick pushes it over
    const c = ctx({ me: meWith(1002), pickHistory: { picks: [critPick] } });
    expect(detectArchetype(c)?.key).toBe('crit');
  });

  it('buildHint names the anchor pick', () => {
    const c = ctx({ me: meWith(1002), pickHistory: { picks: [critPick] } });
    expect(buildHint(c)).toBe('Your build: Crit carry — building on Deadly Precision (R4)');
  });

  it('the resist-threshold tank fallback still works without any picks', () => {
    const c = ctx({ me: meWith(1007), myStats: { armor: 140, magicResist: 100 } });
    expect(detectArchetype(c)?.key).toBe('tank');
  });
});

describe('new archetypes', () => {
  const guardianPick = (seq: number) =>
    makeResolvedPick({
      seq,
      candidates: [{ id: 113, name: 'Guardian Light' }],
      resolvedId: 113,
      resolvedName: 'Guardian Light',
    });

  it('two resolved burn picks commit the burn build from picks alone', () => {
    // Firebrand (burn/ap) ×2 at 0.9 certainty clears the picks-only commit
    const c = ctx({ pickHistory: { picks: [makeResolvedPick(), makeResolvedPick({ seq: 1 })] } });
    expect(detectArchetype(c)?.key).toBe('burn');
    expect(buildHint(c)).toBe('Your build: Burn mage — building on Firebrand (R4)');
  });

  it('burn-tagged tank items never commit burn (picks-only identity)', () => {
    // Sunfire Aegis carries the burn tag but must read as tank statline
    expect(detectArchetype(ctx({ me: meWith(1010, 1004) }))?.key).toBe('tank');
  });

  it('two drain items read as the drain fighter', () => {
    // BotRK (LifeSteal) + Riftmaker (SpellVamp/sustain)
    expect(detectArchetype(ctx({ me: meWith(1006, 1009) }))?.key).toBe('drain');
  });

  it('drain wins a tie against tank', () => {
    // drain 2 (BotRK, Riftmaker) vs tank 2 (Riftmaker Health, Thornmail)
    expect(detectArchetype(ctx({ me: meWith(1006, 1009, 1004) }))?.key).toBe('drain');
  });

  it('heal/shield picks commit the enchanter build', () => {
    const c = ctx({ pickHistory: { picks: [guardianPick(0), guardianPick(1)] } });
    expect(detectArchetype(c)?.key).toBe('enchanter');
    expect(buildHint(c)).toBe(
      'Your build: Shield & heal support — building on Guardian Light (R4)',
    );
  });

  it('tank items out-count an enchanter pick line', () => {
    // shield picks also feed the tank count; the two items break the tie up
    const c = ctx({
      me: meWith(1004, 1005),
      pickHistory: { picks: [guardianPick(0), guardianPick(1)] },
    });
    expect(detectArchetype(c)?.key).toBe('tank');
  });

  it('a movement statline never commits move (picks-only); a movement pick line does', () => {
    // Dead Man's + Force of Nature: tank 2, move 0 — a tank, not a skirmisher
    expect(detectArchetype(ctx({ me: meWith(1008, 1011) }))?.key).toBe('tank');
    const windrider = (seq: number) =>
      makeResolvedPick({
        seq,
        candidates: [{ id: 114, name: 'Windrider' }],
        resolvedId: 114,
        resolvedName: 'Windrider',
      });
    const c = ctx({ pickHistory: { picks: [windrider(0), windrider(1)] } });
    expect(detectArchetype(c)?.key).toBe('move');
  });

  it('regen-statline tank items never read as drain', () => {
    // Spirit Visage + Unending Despair both carry curated 'sustain' but no
    // LifeSteal/SpellVamp — the standard zero-vamp tank pair stays tank
    expect(detectArchetype(ctx({ me: meWith(1005, 1012) }))?.key).toBe('tank');
  });

  it('support items plus heal/shield picks out-count the AP-burst reading', () => {
    // Moonstone + Dawncore carry SpellDamage (ap 2) AND allysupport; the
    // pick line pushes enchanter to 3.8, strictly past ap
    const c = ctx({
      me: meWith(1013, 1014),
      pickHistory: { picks: [guardianPick(0), guardianPick(1)] },
    });
    expect(detectArchetype(c)?.key).toBe('enchanter');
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
      "Ahri's kit: On-hit / Crit carry",
    );
  });

  it('suggests unkillable for tank-baseline kits early', () => {
    // Garen baseline: tank 0.8
    const profile = catalogs.champions.find((c) => c.name === 'Garen') as ChampionBaseline;
    expect(buildHint(ctx({ round: 2, champProfile: profile }))).toBe(
      "Garen's kit: Unkillable",
    );
  });

  /*
   * INVERTED deliberately. This used to assert silence after round 3, on the
   * rationale "no signal, stay quiet". The champion seed is now a real signal
   * that moves the score, so going quiet mid-game is precisely the "it forgot
   * my champion" failure being fixed — a Garen at round 6 with no committed
   * build still wants tank stats.
   */
  it('keeps naming the kit direction mid-game when no build is committed', () => {
    const profile = catalogs.champions.find((c) => c.name === 'Garen') as ChampionBaseline;
    expect(buildHint(ctx({ round: 6, champProfile: profile }))).toBe("Garen's kit: Unkillable");
  });

  it('stays null when the champion is unknown', () => {
    expect(buildHint(ctx({ round: 6 }))).toBeNull();
  });

  it('suggests shield & heal support for enchanter kits early', () => {
    const lulu = catalogs.champions.find((c) => c.name === 'Lulu') as ChampionBaseline;
    expect(buildHint(ctx({ round: 2, champProfile: lulu }))).toBe(
      "Lulu's kit: Shield & heal support",
    );
  });

  it('suggests mobility for dashing mixed-damage skirmishers early', () => {
    const yasuo = catalogs.champions.find((c) => c.name === 'Yasuo') as ChampionBaseline;
    expect(buildHint(ctx({ round: 2, champProfile: yasuo }))).toBe(
      "Yasuo's kit: Mobile skirmisher",
    );
  });

  it('reads mixed/unclassified damage from the raw ap/ad floats', () => {
    // Ahri fixture has no damageType — previously fell through to null
    const ahri = catalogs.champions.find((c) => c.name === 'Ahri') as ChampionBaseline;
    expect(buildHint(ctx({ round: 2, champProfile: ahri }))).toBe("Ahri's kit: AP burst");
  });

  it('suggests drain fighter for sustain-vamp kits that are not tanks', () => {
    const darius = catalogs.champions.find((c) => c.name === 'Darius') as ChampionBaseline;
    const profile = { ...darius, tank: 0.3, hasSustainVamp: true } as ChampionBaseline;
    expect(buildHint(ctx({ round: 2, champProfile: profile }))).toBe(
      "Darius's kit: Drain fighter",
    );
  });

  it('suggests drain fighter for kit-heal Fighters (Aatrox shape)', () => {
    const darius = catalogs.champions.find((c) => c.name === 'Darius') as ChampionBaseline;
    const profile = {
      ...darius,
      tank: 0.4,
      classes: ['Fighter'],
      hasHeal: true,
      damageType: 'AD',
    } as ChampionBaseline;
    expect(buildHint(ctx({ round: 2, champProfile: profile }))).toBe(
      "Darius's kit: Drain fighter",
    );
  });

  it('sends tank-frontline supports to unkillable, not shield & heal', () => {
    // Leona shape: Support class + hasShield, but Tank class and frontline
    const garen = catalogs.champions.find((c) => c.name === 'Garen') as ChampionBaseline;
    const profile = {
      ...garen,
      tank: 0.5,
      classes: ['Tank', 'Support'],
      engage: 'tank-frontline',
      hasShield: true,
    } as ChampionBaseline;
    expect(buildHint(ctx({ round: 2, champProfile: profile }))).toBe(
      "Garen's kit: Unkillable",
    );
  });
});
