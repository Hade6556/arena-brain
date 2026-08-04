import { describe, expect, it } from 'vitest';
import { jaroWinkler, matchText, tokenSetScore } from '../src/matcher.js';
import type { DictEntry } from '../src/matcher.js';
import { loadAugmentDict } from './fixtures.js';

const dict = loadAugmentDict();

function idOf(name: string): number {
  const entry = dict.find((e) => e.name === name);
  if (!entry) throw new Error(`fixture augment missing: ${name}`);
  return entry.id;
}

describe('jaroWinkler', () => {
  it('is 1 for identical strings and 0 for disjoint strings', () => {
    expect(jaroWinkler('feel the burn', 'feel the burn')).toBe(1);
    expect(jaroWinkler('abc', 'xyz')).toBe(0);
    expect(jaroWinkler('', 'abc')).toBe(0);
    expect(jaroWinkler('', '')).toBe(1);
  });

  it('boosts common prefixes (standard MARTHA/MARHTA case)', () => {
    expect(jaroWinkler('martha', 'marhta')).toBeCloseTo(0.9611, 3);
    expect(jaroWinkler('dixon', 'dicksonx')).toBeCloseTo(0.8133, 3);
  });
});

describe('tokenSetScore', () => {
  it('computes Jaccard over whitespace tokens', () => {
    expect(tokenSetScore('feel the burn', 'feel the burn')).toBe(1);
    expect(tokenSetScore('feel the burn', 'burn the feel')).toBe(1);
    expect(tokenSetScore('feel the burn', 'feel the heat')).toBeCloseTo(2 / 4);
    expect(tokenSetScore('abc', 'xyz')).toBe(0);
    expect(tokenSetScore('', '')).toBe(1);
    expect(tokenSetScore('abc', '')).toBe(0);
  });
});

describe('matchText against the full 225-augment dict', () => {
  it('resolves exact names', () => {
    const res = matchText('Feel the Burn', dict);
    expect(res).not.toBeNull();
    expect(res?.id).toBe(idOf('Feel the Burn'));
    expect(res?.score).toBeGreaterThan(0.99);
  });

  it('resolves OCR-garbled names', () => {
    const cases: Array<[garbled: string, expected: string]> = [
      ['Feel the Bum', 'Feel the Burn'],
      ['Heavy Hltter', 'Heavy Hitter'],
      ['Warmup Routlne', 'Warmup Routine'],
      ['Cerberus.', 'Cerberus'],
      ["Quest: Wooglet's Wltchcap", "Quest: Wooglet's Witchcap"],
    ];
    for (const [garbled, expected] of cases) {
      const res = matchText(garbled, dict);
      expect(res, `"${garbled}" should resolve`).not.toBeNull();
      expect(res?.id, `"${garbled}" -> ${res?.name}`).toBe(idOf(expected));
    }
  });

  it('resolves garbled single-token names on plain Jaro-Winkler', () => {
    // Single-token pairs score on jaroWinkler alone: the 0.7/0.3 blend capped
    // them at 0.7 (token Jaccard is 0 for any non-exact garble), which made
    // every one-word name structurally unmatchable. Threshold unchanged: the
    // raw JW must still clear ACCEPT_SCORE=0.75 and the margin rule.
    expect(jaroWinkler('vanlsh', 'vanish')).toBeGreaterThan(0.9);
    expect(matchText('Vanlsh', dict)?.id).toBe(idOf('Vanish'));
    expect(matchText('Goredrlnk', dict)?.id).toBe(idOf('Goredrink'));
  });

  it('rejects garbage text', () => {
    expect(matchText('qqq zzz 777', dict)).toBeNull();
    expect(matchText('qqq zzz', dict)).toBeNull();
    // single-token garbage must not sneak through the plain-JW path either
    expect(matchText('qqqqqq', dict)).toBeNull();
    expect(matchText('', dict)).toBeNull();
    expect(matchText('   ', dict)).toBeNull();
  });

  it('rejects ambiguous input equidistant between two close names', () => {
    const closeDict: DictEntry[] = [
      { id: 1, name: 'Lightning Strikes', searchName: 'lightning strikes' },
      { id: 2, name: 'Lightning Striker', searchName: 'lightning striker' },
    ];
    expect(matchText('Lightning Strike', closeDict)).toBeNull();
  });

  it('uses best score as margin for a single-entry dict', () => {
    const single: DictEntry[] = [
      { id: 42, name: 'Feel the Burn', searchName: 'feel the burn' },
    ];
    const res = matchText('Feel the Burn', single);
    expect(res).not.toBeNull();
    expect(res?.margin).toBeCloseTo(res?.score ?? -1, 10);
  });

  it('returns null for an empty dict', () => {
    expect(matchText('Feel the Burn', [])).toBeNull();
  });

  it('matches 100 inputs against 225 entries in sane time', () => {
    const inputs = dict.filter((_, i) => i % 2 === 0).slice(0, 100);
    const start = performance.now();
    let resolved = 0;
    for (const entry of inputs) {
      if (matchText(entry.name, dict)?.id === entry.id) resolved++;
    }
    const elapsed = performance.now() - start;
    // generous bound: guards against quadratic blowups, tolerant of CI/parallel-suite CPU contention
    expect(elapsed).toBeLessThan(2000);
    expect(resolved).toBeGreaterThan(90);
  });
});
