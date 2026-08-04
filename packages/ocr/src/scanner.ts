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
import { preprocessForOcr } from './preprocess.js';

export interface ScannerDeps {
  capture: CaptureSource;
  ocr: OcrEngine;
  clock: Clock;
  augmentDict: DictEntry[];
  itemDict: DictEntry[];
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
    } else {
      pass = await this.scanRegions('augmentName', this.deps.augmentDict, windowBounds);
      kind = 'augment';
      if (hint === 'auto' && pass.matchedCount < AUTO_RETRY_MIN_MATCHES) {
        const itemPass = await this.scanRegions('anvilName', this.deps.itemDict, windowBounds);
        if (itemPass.matchedCount > pass.matchedCount) {
          pass = itemPass;
          kind = 'legendary-anvil';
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
