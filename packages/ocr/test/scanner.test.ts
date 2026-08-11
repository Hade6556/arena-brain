import sharp from 'sharp';
import { beforeEach, describe, expect, it } from 'vitest';
import { STAT_SHARDS } from '@arena-brain/shared';
import type { Clock, OcrEngine, WindowBounds } from '@arena-brain/shared';
import { CallbackCaptureSource } from '../src/capture/nodeScreenshotsSource.js';
import type { DictEntry } from '../src/matcher.js';
import { DEFAULT_16X9_PRESET } from '../src/regions.js';
import { OfferScanner } from '../src/scanner.js';
import type { ScannerDeps } from '../src/scanner.js';
import { loadAugmentDict } from './fixtures.js';

const FRAME_W = 1920;
const FRAME_H = 1080;
const bounds: WindowBounds = { x: 0, y: 0, width: FRAME_W, height: FRAME_H };

async function composeFrame(names: readonly string[]): Promise<Buffer> {
  const regions = DEFAULT_16X9_PRESET.regions.augmentName ?? [];
  const composites: Array<{ input: Buffer; left: number; top: number }> = [];
  for (let i = 0; i < regions.length; i++) {
    const r = regions[i];
    const name = names[i];
    if (!r || name === undefined) continue;
    const w = Math.round(r.w * FRAME_W);
    const h = Math.round(r.h * FRAME_H);
    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">` +
      `<rect width="${w}" height="${h}" fill="#1a1a2e"/>` +
      `<text x="4" y="${Math.round(h * 0.75)}" font-family="sans-serif" ` +
      `font-size="18" fill="#ffffff">${name.replace(/&/g, '&amp;')}</text></svg>`;
    composites.push({
      input: await sharp(Buffer.from(svg)).png().toBuffer(),
      left: Math.round(r.x * FRAME_W),
      top: Math.round(r.y * FRAME_H),
    });
  }
  return sharp({
    create: { width: FRAME_W, height: FRAME_H, channels: 3, background: '#101020' },
  })
    .composite(composites)
    .png()
    .toBuffer();
}

/** Returns the drawn strings in slot order, cycling per recognizeLine call. */
class StubOcr implements OcrEngine {
  calls = 0;
  constructor(public texts: string[]) {}
  async recognizeLine(_png: Buffer): Promise<{ text: string; confidence: number }> {
    const text = this.texts[this.calls % this.texts.length] ?? '';
    this.calls++;
    return { text, confidence: 0.92 };
  }
  async dispose(): Promise<void> {}
}

class FakeClock implements Clock {
  t = 1_000;
  now(): number {
    return this.t;
  }
}

const augmentDict = loadAugmentDict();
const itemDict: DictEntry[] = [
  { id: 3031, name: 'Infinity Edge', searchName: 'infinity edge' },
  { id: 3072, name: 'Bloodthirster', searchName: 'bloodthirster' },
  { id: 3089, name: "Rabadon's Deathcap", searchName: 'rabadon s deathcap' },
  // prismatic tier (id prefix 44 in the real catalog; here just marked below)
  { id: 447102, name: 'Hextech Gunblade', searchName: 'hextech gunblade' },
  { id: 447106, name: 'Prowlers Claw', searchName: 'prowlers claw' },
  { id: 447110, name: 'Zephyr', searchName: 'zephyr' },
];
const PRISMATIC_IDS: ReadonlySet<number> = new Set([447102, 447106, 447110]);

const NAMES_A = ['Warmup Routine', 'Vanish', 'Cerberus'] as const;
const NAMES_B = ['Feel the Burn', 'Heavy Hitter', 'Dark Blessing'] as const;

function idOf(name: string): number {
  const entry = augmentDict.find((e) => e.name === name);
  if (!entry) throw new Error(`fixture augment missing: ${name}`);
  return entry.id;
}

describe('CallbackCaptureSource', () => {
  it('crops the frame to the fractional region', async () => {
    const frame = await composeFrame(NAMES_A);
    const source = new CallbackCaptureSource(async () => ({ png: frame, bounds }));
    const region = DEFAULT_16X9_PRESET.regions.augmentName?.[0];
    expect(region).toBeDefined();
    const crop = await source.captureRegion(region!, bounds);
    const meta = await sharp(crop).metadata();
    // Assert against the region itself, not literals: this test covers the crop
    // math, and must not re-pin the calibration numbers (which are measured from
    // real screenshots and change whenever the game's card layout moves).
    expect(meta.width).toBe(Math.round(region!.w * FRAME_W));
    expect(meta.height).toBe(Math.round(region!.h * FRAME_H));
  });
});

describe('OfferScanner', () => {
  let frame: Buffer;
  let frameFetches: number;
  let stub: StubOcr;
  let clock: FakeClock;
  let scanner: OfferScanner;

  beforeEach(async () => {
    frame = await composeFrame(NAMES_A);
    frameFetches = 0;
    stub = new StubOcr([...NAMES_A]);
    clock = new FakeClock();
    const deps: ScannerDeps = {
      capture: new CallbackCaptureSource(async () => {
        frameFetches++;
        return { png: frame, bounds };
      }),
      ocr: stub,
      clock,
      augmentDict,
      itemDict,
      shardDict: STAT_SHARDS.map((s) => ({
        id: s.id,
        name: s.name,
        searchName: s.searchName,
      })),
      prismaticIds: PRISMATIC_IDS,
      preset: DEFAULT_16X9_PRESET,
    };
    scanner = new OfferScanner(deps);
  });

  it('detects a 3-slot augment offer', async () => {
    const offer = await scanner.scanOnce(bounds, 'augment');
    expect(offer).not.toBeNull();
    expect(offer?.kind).toBe('augment');
    expect(offer?.slots).toHaveLength(3);
    expect(offer?.slots.map((s) => s.matchedId)).toEqual(NAMES_A.map(idOf));
    expect(offer?.slots.map((s) => s.matchedName)).toEqual([...NAMES_A]);
    expect(offer?.slots.every((s) => s.confidence >= 0.75)).toBe(true);
    expect(offer?.frames).toBe(1);
    expect(offer?.firstSeenAt).toBe(1_000);
    expect(stub.calls).toBe(3);
  });

  it('increments frames on identical consecutive scans, keeping firstSeenAt', async () => {
    await scanner.scanOnce(bounds, 'augment');
    clock.t = 1_250;
    const second = await scanner.scanOnce(bounds, 'augment');
    expect(second?.frames).toBe(2);
    expect(second?.firstSeenAt).toBe(1_000);
  });

  it('resets the streak when the matched set changes', async () => {
    await scanner.scanOnce(bounds, 'augment');
    clock.t = 1_250;
    await scanner.scanOnce(bounds, 'augment');

    frame = await composeFrame(NAMES_B);
    stub.texts = [...NAMES_B];
    clock.t = 5_000;
    const changed = await scanner.scanOnce(bounds, 'augment');
    expect(changed?.frames).toBe(1);
    expect(changed?.firstSeenAt).toBe(5_000);
    expect(changed?.slots.map((s) => s.matchedId)).toEqual(NAMES_B.map(idOf));
  });

  it('returns null and resets the streak when nothing matches', async () => {
    await scanner.scanOnce(bounds, 'augment');
    stub.texts = ['zzz qqq', 'jjj kkk', 'vvv www'];
    expect(await scanner.scanOnce(bounds, 'augment')).toBeNull();

    stub.texts = [...NAMES_A];
    clock.t = 9_000;
    const again = await scanner.scanOnce(bounds, 'augment');
    expect(again?.frames).toBe(1);
    expect(again?.firstSeenAt).toBe(9_000);
  });

  it('auto hint resolves anvil offers from the item dict', async () => {
    const legendaries = itemDict.slice(0, 3);
    stub.texts = legendaries.map((e) => e.name);
    const offer = await scanner.scanOnce(bounds, 'auto');
    expect(offer).not.toBeNull();
    expect(offer?.kind).toBe('legendary-anvil');
    expect(offer?.rarity).toBeUndefined();
    expect(offer?.slots.map((s) => s.matchedId)).toEqual(legendaries.map((e) => e.id));
    // one OCR call per slot: the SAME text is matched against every dict, so
    // there is no second capture/OCR pass when the augment dict comes up empty
    expect(stub.calls).toBe(3);
  });

  it('classifies a majority-prismatic item offer as the prismatic anvil', async () => {
    stub.texts = ['Hextech Gunblade', 'Prowlers Claw', 'Zephyr'];
    const offer = await scanner.scanOnce(bounds, 'auto');
    expect(offer?.kind).toBe('prismatic-anvil');
    expect(offer?.rarity).toBe('prismatic');
    expect(offer?.slots.map((s) => s.matchedId)).toEqual([447102, 447106, 447110]);
  });

  it('one stray prismatic id does not relabel a legendary anvil', async () => {
    stub.texts = ['Infinity Edge', 'Bloodthirster', 'Zephyr'];
    const offer = await scanner.scanOnce(bounds, 'auto');
    expect(offer?.kind).toBe('legendary-anvil');
    expect(offer?.rarity).toBeUndefined();
  });

  it('auto hint resolves stat anvils from the shard dict', async () => {
    stub.texts = ['Two Random Shards', 'Armor Shard', 'Magic Resist Shard'];
    const offer = await scanner.scanOnce(bounds, 'auto');
    expect(offer).not.toBeNull();
    expect(offer?.kind).toBe('stat-anvil');
    expect(offer?.slots.map((s) => s.matchedId)).toEqual([9_000_010, 9_000_004, 9_000_005]);
    expect(stub.calls).toBe(3);
  });

  it('auto hint keeps augment kind when augments match', async () => {
    const offer = await scanner.scanOnce(bounds, 'auto');
    expect(offer?.kind).toBe('augment');
    expect(stub.calls).toBe(3);
  });

  it('item hint resolves with the item dict', async () => {
    stub.texts = itemDict.slice(0, 3).map((e) => e.name);
    const offer = await scanner.scanOnce(bounds, 'item');
    expect(offer?.kind).toBe('legendary-anvil');
    expect(offer?.slots).toHaveLength(3);
    expect(stub.calls).toBe(3);
  });

  it('captures ONE frame per scan regardless of dictionaries tried', async () => {
    stub.texts = ['zzz qqq', 'jjj kkk', 'vvv www'];
    await scanner.scanOnce(bounds, 'auto');
    expect(frameFetches).toBe(1);

    stub.texts = [...NAMES_A];
    await scanner.scanOnce(bounds, 'auto');
    expect(frameFetches).toBe(2);
  });
});
