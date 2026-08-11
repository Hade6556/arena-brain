import { describe, expect, it } from 'vitest';
import { OverlayViewModelSchema } from '../src/types/viewModel.js';

/**
 * Riot policy: win rates for Arena augments/items must never be displayed.
 * The view model is the only thing the renderer sees, so we prove structurally
 * that (a) no key anywhere in the schema is win-rate-shaped and (b) unknown
 * keys (e.g. a future `winRate`) are rejected at runtime.
 */

const WIN_RATE_PATTERN = /win.?rate|winrate|\bwins?\b|win.?pct|wr\b/i;

function collectKeys(schema: unknown, keys: Set<string> = new Set()): Set<string> {
  if (typeof schema !== 'object' || schema === null) return keys;
  const def = (schema as { _def?: Record<string, unknown> })._def;
  if (!def) return keys;
  const typeName = def.typeName as string | undefined;
  if (typeName === 'ZodObject') {
    const shape = (def.shape as () => Record<string, unknown>)();
    for (const [k, v] of Object.entries(shape)) {
      keys.add(k);
      collectKeys(v, keys);
    }
  } else if (typeName === 'ZodArray') {
    collectKeys(def.type, keys);
  } else if (typeName === 'ZodOptional' || typeName === 'ZodNullable' || typeName === 'ZodDefault') {
    collectKeys(def.innerType, keys);
  } else if (typeName === 'ZodUnion') {
    for (const opt of def.options as unknown[]) collectKeys(opt, keys);
  }
  return keys;
}

describe('policy firewall', () => {
  it('no view-model key is win-rate-shaped', () => {
    const keys = [...collectKeys(OverlayViewModelSchema)];
    expect(keys.length).toBeGreaterThan(10);
    const offenders = keys.filter((k) => WIN_RATE_PATTERN.test(k));
    expect(offenders).toEqual([]);
  });

  it('strict schemas reject smuggled win-rate fields', () => {
    const minimal = {
      status: { liveClient: 'live', statsSource: 'opgg', ocr: 'ok' },
      phase: 'SHOP',
      round: { estimate: 5, confidence: 'high' },
      me: null,
      enemyIntel: null,
      offerPanel: {
        kind: 'augment',
        options: [
          {
            slot: 0,
            name: 'Feel the Burn',
            tier: 'S',
            score: 91,
            reasons: [],
            badges: [],
            // smuggled field must cause rejection:
            winRate: 0.61,
          },
        ],
        detectedAgo: 1.2,
      },
      goldPlan: null,
      toasts: [],
    };
    const result = OverlayViewModelSchema.safeParse(minimal);
    expect(result.success).toBe(false);
  });

  /*
   * Key names alone stopped being sufficient once free-text fields appeared in
   * the view model (reason lines, threat `shape`, the footer hint). A string
   * VALUE reading "61% WR" would pass every check above. This walks the parsed
   * object and asserts no rendered text is win-rate-shaped.
   */
  it('no view-model VALUE is win-rate-shaped', () => {
    const vm = OverlayViewModelSchema.parse({
      status: { liveClient: 'live', statsSource: 'opgg', ocr: 'ok' },
      phase: 'SHOP',
      round: { estimate: 5, confidence: 'high' },
      me: { championName: 'Maokai', gold: 1200, level: 9, kda: '3/1/4' },
      enemyIntel: {
        summary: '2 teams left · Lobby leans AD (77%)',
        apSharePct: 23,
        adSharePct: 77,
        tankiness01: 0.3,
        healing01: 0.3,
        cc01: 0.4,
        liveTeams: 2,
        grouping: 'all',
        topThreats: [
          {
            teamLabel: 'T4',
            champions: ['Jhin', 'Urgot', 'Yorick'],
            kills: 37,
            eliminated: false,
            shape: '77% AD · sustained',
          },
        ],
      },
      offerPanel: {
        kind: 'augment',
        options: [
          {
            slot: 0,
            name: 'Feel the Burn',
            tier: 'S',
            score: 91,
            reasons: ['On Maokai: Unkillable · Jhin + Urgot + Yorick (37 kills) are 77% AD'],
            badges: ['Counters AD'],
          },
        ],
        detectedAgo: 1.2,
        buildHint: "Maokai's kit: Unkillable",
      },
      goldPlan: null,
      toasts: [],
    });

    const strings: string[] = [];
    const walk = (node: unknown): void => {
      if (typeof node === 'string') strings.push(node);
      else if (Array.isArray(node)) node.forEach(walk);
      else if (typeof node === 'object' && node !== null) Object.values(node).forEach(walk);
    };
    walk(vm);
    expect(strings.length).toBeGreaterThan(5);
    // `\bwins?\b` from the key pattern is too aggressive for prose ("win the
    // round"); what policy forbids is a displayed win RATE.
    const valuePattern = /win.?rate|winrate|\bwr\b|win\s*%|% ?win/i;
    expect(strings.filter((s) => valuePattern.test(s))).toEqual([]);
  });
});
