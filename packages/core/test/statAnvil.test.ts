import { describe, expect, it } from 'vitest';
import { STAT_SHARDS, type Catalogs, type DetectedOffer } from '@arena-brain/shared';
import { scoreOffer } from '../src/engine/scoring.js';
import type { EngineContext } from '../src/engine/rules.js';
import { makeIntel } from './engine/fixtures.js';

/**
 * Stat Anvil offers OCR'd correctly in v0.2.1 ("Armor Shard" at 0.96 confidence)
 * and then matched nothing, because no catalog contained shards. These lock in
 * that they now resolve AND that they rank against lobby composition — a Stat
 * Anvil has no per-shard stats, so context is the only signal there is.
 */

const emptyCatalogs: Catalogs = { patch: '16.15.1', augments: [], items: [], champions: [] };

function shardId(name: string): number {
  const shard = STAT_SHARDS.find((s) => s.name === name);
  if (shard === undefined) throw new Error(`no shard named ${name}`);
  return shard.id;
}

/** Armor / Magic Resist / Health, in slots 0/1/2. */
function statAnvilOffer(): DetectedOffer {
  return {
    kind: 'stat-anvil',
    frames: 3,
    firstSeenAt: 0,
    slots: [
      {
        slot: 0,
        rawText: 'Armor Shard',
        matchedId: shardId('Armor Shard'),
        matchedName: 'Armor Shard',
        confidence: 0.96,
      },
      {
        slot: 1,
        rawText: 'Magic Resist Shard',
        matchedId: shardId('Magic Resist Shard'),
        matchedName: 'Magic Resist Shard',
        confidence: 0.96,
      },
      {
        slot: 2,
        rawText: 'Health Shard',
        matchedId: shardId('Health Shard'),
        matchedName: 'Health Shard',
        confidence: 0.95,
      },
    ],
  };
}

function ctxWithLobby(apShare: number, adShare: number): EngineContext {
  return {
    intel: makeIntel({ apShare, adShare, tankiness: 0.3, healing: 0.2, cc: 0.3 }),
    priors: null,
    catalogs: emptyCatalogs,
    round: 5,
  };
}

describe('stat anvil scoring', () => {
  it('resolves shard names instead of falling back to raw OCR text', () => {
    const options = scoreOffer(statAnvilOffer(), ctxWithLobby(0.5, 0.5));
    expect(options).toHaveLength(3);
    expect(options.map((o) => o.name).sort()).toEqual([
      'Armor Shard',
      'Health Shard',
      'Magic Resist Shard',
    ]);
    // The old "unmatched" path produced this for every slot.
    expect(options.some((o) => o.reasons.includes('Unrecognized — trust your gut'))).toBe(false);
  });

  it('ranks Magic Resist first against an AP-heavy lobby', () => {
    const options = scoreOffer(statAnvilOffer(), ctxWithLobby(0.75, 0.25));
    expect(options[0]?.name).toBe('Magic Resist Shard');
    expect(options[0]?.reasons.join(' ')).toMatch(/lean AP/i);
    expect(options[0]?.badges).toContain('Counters AP');
  });

  it('ranks Armor first against an AD-heavy lobby', () => {
    const options = scoreOffer(statAnvilOffer(), ctxWithLobby(0.2, 0.8));
    expect(options[0]?.name).toBe('Armor Shard');
    expect(options[0]?.badges).toContain('Counters AD');
  });

  it('keeps the on-screen slot so the overlay can say which card to click', () => {
    const options = scoreOffer(statAnvilOffer(), ctxWithLobby(0.75, 0.25));
    const best = options[0];
    expect(best?.name).toBe('Magic Resist Shard');
    // Magic Resist was the MIDDLE card even though it ranked first.
    expect(best?.slot).toBe(1);
  });

  it('does not tag every shard "No data" when no shard can have stats', () => {
    const options = scoreOffer(statAnvilOffer(), ctxWithLobby(0.75, 0.25));
    for (const option of options) {
      expect(option.badges).not.toContain('No data');
      expect(option.reasons).not.toContain('No stats for this option');
    }
  });
});
