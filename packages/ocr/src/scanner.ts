import type {
  CaptureSource,
  Clock,
  DetectedOffer,
  OcrEngine,
  OfferKind,
  OfferSlot,
  RegionPreset,
  WindowBounds,
} from '@arena-brain/shared';
import { matchText } from './matcher.js';
import type { DictEntry, MatchResult } from './matcher.js';
import { preprocessBanner, preprocessForOcr } from './preprocess.js';

export interface ScannerDeps {
  capture: CaptureSource;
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
  preset: RegionPreset;
}

interface PassResult {
  slots: OfferSlot[];
  matchedCount: number;
}

const AUTO_RETRY_MIN_MATCHES = 2;

export class OfferScanner {
  private lastKey: string | null = null;
  private frames = 0;
  private firstSeenAt = 0;

  constructor(private readonly deps: ScannerDeps) {}

  async scanOnce(
    windowBounds: WindowBounds,
    hint: 'augment' | 'item' | 'auto',
  ): Promise<DetectedOffer | null> {
    let kind: OfferKind;
    let pass: PassResult;

    if (hint === 'item') {
      pass = await this.scanRegions('anvilName', this.deps.itemDict, windowBounds);
      kind = 'legendary-anvil';
      const shardPass = await this.scanShards(windowBounds);
      if (shardPass !== null && shardPass.matchedCount > pass.matchedCount) {
        pass = shardPass;
        kind = 'stat-anvil';
      }
    } else {
      pass = await this.scanRegions('augmentName', this.deps.augmentDict, windowBounds);
      kind = 'augment';
      if (hint === 'auto' && pass.matchedCount < AUTO_RETRY_MIN_MATCHES) {
        const itemPass = await this.scanRegions('anvilName', this.deps.itemDict, windowBounds);
        if (itemPass.matchedCount > pass.matchedCount) {
          pass = itemPass;
          kind = 'legendary-anvil';
        }
        /*
         * Shards last: a Stat Anvil renders in the same three-card layout as an
         * augment, so the augment and item passes both read the right text and
         * simply fail to match it. Whichever dict recognises more slots wins.
         */
        const shardPass = await this.scanShards(windowBounds);
        if (shardPass !== null && shardPass.matchedCount > pass.matchedCount) {
          pass = shardPass;
          kind = 'stat-anvil';
        }
      }
    }

    if (pass.matchedCount === 0) {
      this.lastKey = null;
      this.frames = 0;
      return null;
    }

    const key = `${kind}:${pass.slots.map((s) => s.matchedId ?? -1).join(',')}`;
    if (key === this.lastKey) {
      this.frames += 1;
    } else {
      this.lastKey = key;
      this.frames = 1;
      this.firstSeenAt = this.deps.clock.now();
    }

    return {
      kind,
      slots: pass.slots,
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
    const region = (this.deps.preset.regions['roundBanner'] ?? [])[0];
    if (region === undefined) return null;
    // The ~14px banner text sits at tesseract's limit and its exact vertical
    // extent shifts by a pixel or two between frames. Two crop heights cover
    // every real capture tested (h=0.030 read R11/R12/R12, h=+0.002 caught
    // R8/R1); the retry only runs when the primary fails to parse.
    const attempts = [region, { ...region, h: region.h + 0.002 }];
    for (const attempt of attempts) {
      try {
        const png = await this.deps.capture.captureRegion(attempt, windowBounds);
        const processed = await preprocessBanner(png);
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

  /**
   * Shards share the augment card layout, so they are read from the augment
   * regions and only the dictionary differs. Returns null when no shard dict
   * was supplied.
   */
  private async scanShards(windowBounds: WindowBounds): Promise<PassResult | null> {
    const dict = this.deps.shardDict;
    if (dict === undefined || dict.length === 0) return null;
    return this.scanRegions('augmentName', dict, windowBounds);
  }

  private async scanRegions(
    regionKey: string,
    dict: DictEntry[],
    windowBounds: WindowBounds,
  ): Promise<PassResult> {
    const regions = this.deps.preset.regions[regionKey] ?? [];
    const slots: OfferSlot[] = [];
    let matchedCount = 0;

    for (let i = 0; i < regions.length; i++) {
      const region = regions[i];
      if (region === undefined) continue;
      let rawText = '';
      let match: MatchResult | null = null;
      try {
        const png = await this.deps.capture.captureRegion(region, windowBounds);
        const pre = await preprocessForOcr(png);
        const { text } = await this.deps.ocr.recognizeLine(pre);
        rawText = text;
        match = matchText(rawText, dict);
      } catch {
        // one bad slot (capture/decode/ocr failure) must not kill the scan
      }
      if (match !== null) matchedCount++;
      slots.push({
        slot: i,
        rawText,
        matchedId: match?.id,
        matchedName: match?.name,
        confidence: match !== null ? match.score : 0,
      });
    }

    return { slots, matchedCount };
  }
}
