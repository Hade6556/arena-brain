/**
 * Generates the system-tray icon PNGs into apps/overlay/build/.
 *
 * The tray icon is not cosmetic — it is the ONLY way a user can quit ArenaBrain
 * when the overlay window is the only window on screen (frame:false,
 * transparent:true, skipTaskbar:true => nothing to click, nothing in the
 * taskbar). A missing icon means Tray creation fails and the app becomes
 * unquittable again, which is what stopped the Windows installer from
 * replacing a running copy ("ArenaBrain cannot be closed").
 *
 * For that reason the PNGs are GENERATED ONCE AND COMMITTED, not built on
 * demand: packaging must never depend on sharp being able to rasterize SVG on
 * the build host.
 *
 * The glyph is drawn as vector paths, never as <text>, so the output does not
 * depend on which fonts happen to exist on the machine that runs this.
 *
 * Run with: tsx scripts/gen-icons.ts
 */
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const here = fileURLToPath(new URL('.', import.meta.url));
const overlayRoot = resolve(here, '..');
const buildDir = join(overlayRoot, 'build');

const BG = '#12151f';
const AMBER = '#ffb43a';

/** viewBox is always 32x32; `size` only changes the rasterization density. */
function traySvg(size: number): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${String(size)}" height="${String(size)}" viewBox="0 0 32 32">
  <rect x="1" y="1" width="30" height="30" rx="7" ry="7" fill="${BG}"/>
  <rect x="1" y="1" width="30" height="30" rx="7" ry="7" fill="none" stroke="${AMBER}" stroke-opacity="0.35" stroke-width="1.5"/>
  <path d="M9.6 25.2 L16 7.2 L22.4 25.2" fill="none" stroke="${AMBER}" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M12.5 19.4 L19.5 19.4" fill="none" stroke="${AMBER}" stroke-width="3.4" stroke-linecap="round"/>
</svg>`;
}

async function emit(fileName: string, size: number): Promise<void> {
  const target = join(buildDir, fileName);
  await sharp(Buffer.from(traySvg(size)))
    .png({ compressionLevel: 9 })
    .toFile(target);
  const meta = await sharp(target).metadata();
  if (meta.width !== size || meta.height !== size) {
    throw new Error(
      `${fileName}: expected ${String(size)}x${String(size)}, got ${String(meta.width)}x${String(meta.height)}`,
    );
  }
  console.log(`[gen-icons] wrote ${target} (${String(meta.width)}x${String(meta.height)})`);
}

mkdirSync(buildDir, { recursive: true });
await emit('tray.png', 32);
// Electron picks this up automatically for HiDPI displays when it sits next to tray.png.
await emit('tray@2x.png', 64);
console.log('[gen-icons] done — commit build/tray.png and build/tray@2x.png');
