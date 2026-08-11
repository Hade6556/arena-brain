import type {
  Clock,
  DetectedOffer,
  FrameSource,
  OcrEngine,
  OfferKind,
  OfferSlot,
  RawFrame,
  RegionPreset,
  WindowBounds,
} from '@arena-brain/shared';
import { matchText } from './matcher.js';
import type { DictEntry, MatchResult } from './matcher.js';
import { preprocessBannerRaw, preprocessRawForOcr } from './preprocess.js';
import { cropRaw } from './rawImage.js';

export interface ScannerDeps {
  capture: FrameSource;
  ocr: OcrEngine;
  clock: Clock;
  augmentDict: DictEntry[];
  itemDict: DictEntry[];
  /**
   * Stat Anvil shards. Optional so existing callers keep compiling, but without
   * it a Stat Anvil offer matches nothing in either other dict and the scan
   * returns null — no panel at all, which is how v0.2.1 behaved.
   */
  shardDict?: DictEntry[];
  /**
   * Item ids classified as prismatic in the catalog. Prismatic items live in
   * itemDict (their names must still resolve), but a majority-prismatic item
   * offer is the round-8 PRISMATIC anvil — without this set it mislabels as
   * 'legendary-anvil' and the engine's prismatic branch never runs.
   */
  prismaticIds?: ReadonlySet<number>;
  preset: RegionPreset;
}

interface SlotRead {
  slot: number;
  rawText: string;
}

interface DictPass {
  kind: OfferKind;
  matches: Array<MatchResult | null>;
  matchedCount: number;
}

export class OfferScanner {
  private lastKey: string | null = null;
  private frames = 0;
  private firstSeenAt = 0;

  constructor(private readonly deps: ScannerDeps) {}

  async scanOnce(
    windowBounds: WindowBounds,
    hint: 'augment' | 'item' | 'auto',
  ): Promise<DetectedOffer | null> {
    const frame = await this.deps.capture.captureFrame(windowBounds);
    return this.scanFrame(frame, hint);
  }

  /**
   * Recognize an offer from an already-captured frame (e.g. the probe tick's).
   * Augment, item, and Stat Anvil offers share ONE three-card layout at
   * identical coordinates, so each card name is captured and OCR'd exactly
   * once and the SAME text is matched against every dictionary — the previous
   * pass-per-dictionary structure re-captured and re-OCR'd identical pixels up
   * to three times just to swap the dictionary.
   */
  async scanFrame(
    frame: RawFrame,
    hint: 'augment' | 'item' | 'auto',
  ): Promise<DetectedOffer | null> {
    const regions =
      this.deps.preset.regions['augmentName'] ?? this.deps.preset.regions['anvilName'] ?? [];

    const preprocessed: Array<Buffer | null> = await Promise.all(
      regions.map(async (region) => {
        try {
          return await preprocessRawForOcr(cropRaw(frame, region));
        } catch {
          // one bad slot (crop/decode failure) must not kill the scan
          return null;
        }
      }),
    );

    // recognizeLine calls are ISSUED in slot order (the map callbacks run
    // synchronously) so a single-worker engine processes slots deterministically
    // while a multi-worker scheduler still runs them in parallel.
    const reads: SlotRead[] = await Promise.all(
      preprocessed.map(async (pre, i) => {
        if (pre === null) return { slot: i, rawText: '' };
        try {
          const { text } = await this.deps.ocr.recognizeLine(pre);
          return { slot: i, rawText: text };
        } catch {
          return { slot: i, rawText: '' };
        }
      }),
    );

    const passes: DictPass[] = [];
    if (hint !== 'item') {
      passes.push(runDict('augment', this.deps.augmentDict, reads));
    }
    if (hint !== 'augment') {
      passes.push(runDict('legendary-anvil', this.deps.itemDict, reads));
      const shardDict = this.deps.shardDict;
      if (shardDict !== undefined && shardDict.length > 0) {
        passes.push(runDict('stat-anvil', shardDict, reads));
      }
    }

    // Whichever dict recognises more slots wins; strict > keeps the earlier
    // pass on ties (augment > item > shard, matching the old pass order).
    let best = passes[0];
    for (const pass of passes.slice(1)) {
      if (best === undefined || pass.matchedCount > best.matchedCount) best = pass;
    }
    if (best === undefined || best.matchedCount === 0) {
      this.lastKey = null;
      this.frames = 0;
      return null;
    }

    const slots: OfferSlot[] = reads.map((read, i) => {
      const match = best.matches[i] ?? null;
      return {
        slot: read.slot,
        rawText: read.rawText,
        matchedId: match?.id,
        matchedName: match?.name,
        confidence: match !== null ? match.score : 0,
      };
    });

    // Majority-prismatic matched items = the prismatic anvil. Majority, not
    // any: one prismatic id from a fuzzy misread must not relabel a normal
    // legendary anvil.
    let kind = best.kind;
    let rarity: DetectedOffer['rarity'];
    const prismaticIds = this.deps.prismaticIds;
    if (kind === 'legendary-anvil' && prismaticIds !== undefined) {
      const matchedIds = slots.map((s) => s.matchedId).filter((id): id is number => id !== undefined);
      const prismatic = matchedIds.filter((id) => prismaticIds.has(id)).length;
      if (prismatic * 2 > matchedIds.length) {
        kind = 'prismatic-anvil';
        rarity = 'prismatic';
      }
    }

    const key = `${kind}:${slots.map((s) => s.matchedId ?? -1).join(',')}`;
    if (key === this.lastKey) {
      this.frames += 1;
    } else {
      this.lastKey = key;
      this.frames = 1;
      this.firstSeenAt = this.deps.clock.now();
    }

    return {
      kind,
      ...(rarity !== undefined ? { rarity } : {}),
      slots,
      frames: this.frames,
      firstSeenAt: this.firstSeenAt,
    };
  }

  /**
   * Read the HUD's fixed "ROUND N" banner. Returns the round number or null
   * when the region is missing, capture fails, or the text does not parse.
   * This is the authoritative round source — income-edge inference proved
   * unreliable against real recordings (payout grants arrive split 2-3 ways
   * and stray ~500g deltas reset the old tracker to round 1).
   */
  async scanRoundBanner(windowBounds: WindowBounds): Promise<number | null> {
    const frame = await this.deps.capture.captureFrame(windowBounds);
    return this.scanRoundBannerFrame(frame);
  }

  /** Banner read from an already-captured frame — no extra screen grab. */
  async scanRoundBannerFrame(frame: RawFrame): Promise<number | null> {
    const region = (this.deps.preset.regions['roundBanner'] ?? [])[0];
    if (region === undefined) return null;
    // The ~14px banner text sits at tesseract's limit and its exact vertical
    // extent shifts by a pixel or two between frames. Two crop heights cover
    // every real capture tested (h=0.030 read R11/R12/R12, h=+0.002 caught
    // R8/R1); the retry only runs when the primary fails to parse.
    const attempts = [region, { ...region, h: region.h + 0.002 }];
    for (const attempt of attempts) {
      try {
        const processed = await preprocessBannerRaw(cropRaw(frame, attempt));
        const { text } = await this.deps.ocr.recognizeLine(processed);
        // Negative lookahead: a digit-run followed by letter noise is a
        // truncated/garbled read ("ROUND 11" half-rendered as "ROUND 1l") —
        // reject it rather than committing a wrong round.
        const match = /ROUND\s*(\d{1,2})(?![0-9A-Za-z])/i.exec(text);
        if (match?.[1] === undefined) continue;
        const round = Number(match[1]);
        if (round >= 1 && round <= 40) return round;
      } catch {
        // fall through to the next attempt
      }
    }
    return null;
  }
}

function runDict(kind: OfferKind, dict: DictEntry[], reads: SlotRead[]): DictPass {
  const matches = reads.map((read) => matchText(read.rawText, dict));
  return {
    kind,
    matches,
    matchedCount: matches.filter((m) => m !== null).length,
  };
}
