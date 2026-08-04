import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { STAT_SHARDS } from '@arena-brain/shared';
import type { Clock, WindowBounds } from '@arena-brain/shared';
import { CallbackCaptureSource } from '../src/capture/nodeScreenshotsSource.js';
import type { DictEntry } from '../src/matcher.js';
import { TesseractOcrEngine } from '../src/ocrWorker.js';
import { probeOffer } from '../src/probe.js';
import { DEFAULT_16X9_PRESET } from '../src/regions.js';
import { OfferScanner } from '../src/scanner.js';

/*
 * Regression harness over REAL recorded frames. The synthetic vitest suite
 * draws text at the preset's own coordinates and reads it back, so it passes
 * for ANY calibration; this suite pins calibration, preprocess, matcher and
 * probe against reality instead. It skips cleanly on machines without the
 * recordings corpus (CI); on a dev machine it runs under plain `pnpm test`.
 */

const OFFLINE = process.env['OFFLINE'] === '1';
const RECORDINGS_DIR =
  process.env['ARENA_RECORDINGS_DIR'] ?? join(homedir(), 'Documents', 'ArenaBrain', 'recordings');
const LABELS_PATH = fileURLToPath(new URL('./fixtures/recording-labels.json', import.meta.url));
const SNAPSHOT_DIR = fileURLToPath(new URL('../../../data/snapshots', import.meta.url));
const CACHE_PATH = fileURLToPath(new URL('../../../node_modules/.cache/tesseract', import.meta.url));

interface FrameLabel {
  shot: string;
  probe: boolean;
  kind?: 'augment' | 'legendary-anvil' | 'stat-anvil';
  names?: Array<string | null>;
}

const allLabels = (
  JSON.parse(readFileSync(LABELS_PATH, 'utf8')) as { frames: FrameLabel[] }
).frames;
const labels = allLabels.filter((l) => existsSync(join(RECORDINGS_DIR, l.shot)));

const bounds: WindowBounds = { x: 0, y: 0, width: 1920, height: 1080 };
const clock: Clock = { now: () => Date.now() };

function frameSource(shot: string): CallbackCaptureSource {
  const png = readFileSync(join(RECORDINGS_DIR, shot));
  return new CallbackCaptureSource(async () => ({ png, bounds }));
}

function loadSnapshotDict(file: string): DictEntry[] {
  const parsed = JSON.parse(readFileSync(join(SNAPSHOT_DIR, file), 'utf8')) as Array<{
    id: number;
    name: string;
    searchName: string;
  }>;
  return parsed.map((e) => ({ id: e.id, name: e.name, searchName: e.searchName }));
}

describe.skipIf(labels.length === 0)('recordings: probe verdicts match labels', () => {
  it.each(labels.map((l) => [l.shot, l] as const))('%s', async (_shot, label) => {
    const frame = await frameSource(label.shot).captureFrame(bounds);
    const result = probeOffer(frame, DEFAULT_16X9_PRESET);
    expect(result.visible, JSON.stringify(result, null, 1)).toBe(label.probe);
  });
});

const offerLabels = labels.filter((l) => l.kind !== undefined);

describe.skipIf(OFFLINE || offerLabels.length === 0)(
  'recordings: full scanFrame recognition matches labels',
  () => {
    let engine: TesseractOcrEngine | null = null;

    beforeAll(async () => {
      try {
        engine = await TesseractOcrEngine.create({ cachePath: CACHE_PATH });
      } catch (err) {
        console.warn('[recordings e2e] Tesseract engine unavailable, skipping suite:', err);
        engine = null;
      }
    }, 120_000);

    afterAll(async () => {
      await engine?.dispose();
    });

    it.each(offerLabels.map((l) => [l.shot, l] as const))(
      '%s',
      async (_shot, label) => {
        if (engine === null) return;
        const scanner = new OfferScanner({
          capture: frameSource(label.shot),
          ocr: engine,
          clock,
          augmentDict: loadSnapshotDict('augments.json'),
          itemDict: loadSnapshotDict('items.json'),
          shardDict: STAT_SHARDS.map((s) => ({
            id: s.id,
            name: s.name,
            searchName: s.searchName,
          })),
          preset: DEFAULT_16X9_PRESET,
        });

        const offer = await scanner.scanOnce(bounds, 'auto');
        expect(offer, 'scanFrame returned no offer').not.toBeNull();
        expect(offer?.kind).toBe(label.kind);
        for (const [i, want] of (label.names ?? []).entries()) {
          if (want === null) continue;
          expect(offer?.slots[i]?.matchedName, `slot ${i} raw="${offer?.slots[i]?.rawText}"`).toBe(
            want,
          );
        }
      },
      60_000,
    );
  },
);
