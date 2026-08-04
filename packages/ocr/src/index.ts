/**
 * PURE entry point — safe to import from any process (renderer, preload,
 * companion server, tests) because it pulls in ZERO native modules.
 *
 * Anything that touches sharp / tesseract.js / node-screenshots lives behind
 * `@arena-brain/ocr/native` (src/native.ts). test/purity.test.ts fails the
 * build if a native dependency ever creeps back into this graph.
 */
export { jaroWinkler, tokenSetScore, matchText } from './matcher.js';
export type { DictEntry, MatchResult } from './matcher.js';
export { DEFAULT_16X9_PRESET, loadRegionPreset } from './regions.js';
