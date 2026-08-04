import { describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

/**
 * The tray icon is the app's only guaranteed quit affordance, so its asset is
 * treated as shipped source, not a build artifact: apps/overlay/build/tray.png
 * is generated once by scripts/gen-icons.ts and committed. If it ever goes
 * missing or gets truncated, Tray creation fails at runtime and ArenaBrain
 * becomes unquittable again — the exact bug that blocked the Windows installer.
 * These assertions fail loudly at test time instead.
 */

const here = fileURLToPath(new URL('.', import.meta.url));
const buildDir = resolve(here, '..', 'build');

const ICONS: Array<{ file: string; size: number }> = [
  { file: 'tray.png', size: 32 },
  { file: 'tray@2x.png', size: 64 },
];

describe('tray icon assets', () => {
  for (const { file, size } of ICONS) {
    it(`build/${file} exists and is a valid ${String(size)}x${String(size)} png`, async () => {
      const path = join(buildDir, file);
      expect(existsSync(path), `${path} is missing — run: tsx scripts/gen-icons.ts`).toBe(true);

      const meta = await sharp(path).metadata();
      expect(meta.format).toBe('png');
      expect(meta.width).toBe(size);
      expect(meta.height).toBe(size);
    });

    it(`build/${file} has actual pixels (not a blank/transparent image)`, async () => {
      const { data, info } = await sharp(join(buildDir, file))
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      let opaque = 0;
      for (let i = 3; i < data.length; i += info.channels) {
        if ((data[i] ?? 0) > 0) opaque += 1;
      }
      // nativeImage.createFromPath() would hand back an empty image otherwise
      expect(opaque).toBeGreaterThan(size * size * 0.4);
    });
  }
});
