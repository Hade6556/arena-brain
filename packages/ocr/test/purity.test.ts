import { describe, expect, it, vi } from 'vitest';

/**
 * The root entry of @arena-brain/ocr must stay importable from processes that
 * have no native binaries (renderer, preload, companion server, CI without
 * sharp prebuilds). Each native dependency is mocked with a factory that
 * throws: if importing '../src/index.js' ever pulls one in, this test fails
 * loudly instead of the app crashing on a user's machine.
 */
const NATIVE_MODULES = ['sharp', 'tesseract.js', 'node-screenshots'] as const;

vi.mock('sharp', () => {
  throw new Error('PURITY VIOLATION: @arena-brain/ocr root entry imported sharp');
});
vi.mock('tesseract.js', () => {
  throw new Error('PURITY VIOLATION: @arena-brain/ocr root entry imported tesseract.js');
});
vi.mock('node-screenshots', () => {
  throw new Error('PURITY VIOLATION: @arena-brain/ocr root entry imported node-screenshots');
});

describe('@arena-brain/ocr root entry purity', () => {
  it('imports with every native module poisoned', async () => {
    const mod = await import('../src/index.js');
    expect(mod).toBeDefined();
  });

  it('exports the pure matcher + region surface', async () => {
    const mod = await import('../src/index.js');
    expect(typeof mod.jaroWinkler).toBe('function');
    expect(typeof mod.tokenSetScore).toBe('function');
    expect(typeof mod.matchText).toBe('function');
    expect(typeof mod.loadRegionPreset).toBe('function');
    expect(mod.DEFAULT_16X9_PRESET.name).toBe('16x9');
  });

  it('exports nothing native from the root entry', async () => {
    const mod = await import('../src/index.js');
    const nativeNames = [
      'TesseractOcrEngine',
      'NodeScreenshotsCaptureSource',
      'CallbackCaptureSource',
      'preprocessForOcr',
      'dHash',
      'hamming',
      'OfferScanner',
    ];
    for (const name of nativeNames) {
      expect(Object.keys(mod)).not.toContain(name);
    }
  });

  it('still works end to end while poisoned', async () => {
    const { matchText } = await import('../src/index.js');
    const dict = [
      { id: 1, name: 'Blade Waltz', searchName: 'blade waltz' },
      { id: 2, name: 'Circle of Death', searchName: 'circle of death' },
    ];
    expect(matchText('Blade Waltz', dict)?.id).toBe(1);
  });

  it('names the modules kept out of the root graph', () => {
    // documents the contract for the next person who adds an export
    expect([...NATIVE_MODULES]).toEqual(['sharp', 'tesseract.js', 'node-screenshots']);
  });
});
