/**
 * macOS twin of stage-win.ts — builds release-staging/ for a HOST-platform
 * (darwin) electron-builder run. It exists for one reason: the release gate
 * (scripts/release-gate.ts) has to actually launch the packaged app on the dev
 * machine, and you cannot run a win32 build on a Mac.
 *
 * Differences from stage-win.ts:
 *   - npm install with NO --os/--cpu override (host platform wins)
 *   - the binary verification is inverted: darwin natives must be present and
 *     win32 natives must NOT have leaked in.
 *
 * Layout produced (identical shape to the Windows staging dir):
 *   release-staging/
 *     package.json        (runtime deps only: sharp, node-screenshots, tesseract.js)
 *     out/                (electron-vite build output, copied verbatim)
 *     tessdata/eng.traineddata.gz
 *     node_modules/       (npm install → darwin binaries)
 *
 * NOTE: it shares release-staging/ with stage-win.ts, so the two package:*
 * scripts overwrite each other's staging dir. Always run the staging script
 * that matches the electron-builder target you are about to run.
 *
 * Run with: tsx scripts/stage-mac.ts
 */
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const here = fileURLToPath(new URL('.', import.meta.url));
const overlayRoot = resolve(here, '..');
const repoRoot = resolve(overlayRoot, '..', '..');
const rootNodeModules = join(repoRoot, 'node_modules');
const staging = join(overlayRoot, 'release-staging');

const RUNTIME_DEPS = ['sharp', 'node-screenshots', 'tesseract.js'] as const;

function fail(message: string): never {
  console.error(`\n[stage-mac] FATAL: ${message}`);
  process.exit(1);
}

function log(message: string): void {
  console.log(`[stage-mac] ${message}`);
}

function installedVersion(pkgName: string): string {
  const pkgJsonPath = join(rootNodeModules, pkgName, 'package.json');
  if (!existsSync(pkgJsonPath)) {
    fail(`cannot find installed package ${pkgName} at ${pkgJsonPath}`);
  }
  const parsed = JSON.parse(readFileSync(pkgJsonPath, 'utf8')) as { version?: string };
  if (typeof parsed.version !== 'string') {
    fail(`no version field in ${pkgJsonPath}`);
  }
  return parsed.version;
}

async function ensureTessdata(): Promise<void> {
  const tessdataDir = join(staging, 'tessdata');
  mkdirSync(tessdataDir, { recursive: true });
  const target = join(tessdataDir, 'eng.traineddata.gz');

  const cachedGz = join(rootNodeModules, '.cache', 'tesseract', 'eng.traineddata.gz');
  const cachedPlain = join(rootNodeModules, '.cache', 'tesseract', 'eng.traineddata');
  if (existsSync(cachedGz)) {
    cpSync(cachedGz, target);
    log(`tessdata: copied cached ${cachedGz}`);
    return;
  }
  if (existsSync(cachedPlain)) {
    writeFileSync(target, gzipSync(readFileSync(cachedPlain)));
    log(`tessdata: gzipped cached ${cachedPlain}`);
    return;
  }
  const url = 'https://tessdata.projectnaptha.com/4.0.0/eng.traineddata.gz';
  log(`tessdata: no local cache, downloading ${url} ...`);
  const res = await fetch(url);
  if (!res.ok) {
    fail(`tessdata download failed: ${res.status} ${res.statusText}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  writeFileSync(target, buf);
  log(`tessdata: downloaded ${buf.length} bytes`);
}

function npmInstallHostDeps(): void {
  log(`npm install (host platform ${process.platform}/${process.arch}) ...`);
  const args = ['install', '--omit=dev', '--no-audit', '--no-fund', '--ignore-scripts=false'];
  const result = spawnSync('npm', args, {
    cwd: staging,
    stdio: 'inherit',
    // deliberately no npm_config_os/npm_config_cpu: the host platform is the target
    env: process.env,
  });
  if (result.status !== 0) {
    fail(`npm install exited with status ${String(result.status)}`);
  }
}

function listFilesRecursive(dir: string): string[] {
  const acc: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) {
      acc.push(...listFilesRecursive(p));
    } else {
      acc.push(p);
    }
  }
  return acc;
}

function verifyDarwinBinaries(): void {
  const nm = join(staging, 'node_modules');
  const arch = process.arch; // arm64 | x64

  // 1. sharp darwin platform package with a real .node binary.
  const sharpMac = join(nm, '@img', `sharp-darwin-${arch}`);
  if (!existsSync(sharpMac)) {
    fail(`missing ${sharpMac} — npm install did not fetch macOS sharp binaries`);
  }
  const sharpNode = listFilesRecursive(sharpMac).filter((f) => f.endsWith('.node'));
  if (sharpNode.length === 0) {
    fail(`@img/sharp-darwin-${arch} present but contains no .node binary`);
  }
  // libvips ships as a sibling package on macOS (dylibs, not DLLs)
  const libvipsMac = join(nm, '@img', `sharp-libvips-darwin-${arch}`);
  if (!existsSync(libvipsMac)) {
    fail(`missing ${libvipsMac} — sharp will fail to load at runtime`);
  }

  // 2. node-screenshots darwin napi binary.
  const nsMac = join(nm, `node-screenshots-darwin-${arch}`);
  if (!existsSync(nsMac)) {
    fail(`missing ${nsMac} — npm install did not fetch macOS node-screenshots binary`);
  }
  const nsNode = listFilesRecursive(nsMac).filter((f) => f.endsWith('.node'));
  if (nsNode.length === 0) {
    fail(`node-screenshots-darwin-${arch} present but contains no .node binary`);
  }

  // 3. tesseract.js + wasm core present.
  for (const dep of ['tesseract.js', 'tesseract.js-core']) {
    if (!existsSync(join(nm, dep))) {
      fail(`missing ${join(nm, dep)}`);
    }
  }

  // 4. No win32 platform packages may leak into the staged tree (inverse check).
  const winLeaks: string[] = [];
  const imgDir = join(nm, '@img');
  if (existsSync(imgDir)) {
    for (const name of readdirSync(imgDir)) {
      if (name.includes('win32')) winLeaks.push(`@img/${name}`);
    }
  }
  for (const name of readdirSync(nm)) {
    if (name.startsWith('node-screenshots-') && name.includes('win32')) winLeaks.push(name);
  }
  const strayDll = listFilesRecursive(nm).filter((f) => f.endsWith('.dll'));
  if (winLeaks.length > 0 || strayDll.length > 0) {
    fail(`win32 binaries leaked into release-staging: ${[...winLeaks, ...strayDll].join(', ')}`);
  }

  log(
    `verified: @img/sharp-darwin-${arch} (+libvips), node-screenshots-darwin-${arch}, tesseract.js(-core), no win32 leaks`,
  );
}

async function main(): Promise<void> {
  if (process.platform !== 'darwin') {
    fail(`stage-mac.ts must run on macOS (host is ${process.platform}) — use stage-win.ts instead`);
  }

  log(`staging dir: ${staging}`);
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true });

  const overlayPkg = JSON.parse(readFileSync(join(overlayRoot, 'package.json'), 'utf8')) as {
    version?: string;
  };
  const version = overlayPkg.version ?? '0.0.0';

  const dependencies: Record<string, string> = {};
  for (const dep of RUNTIME_DEPS) {
    dependencies[dep] = installedVersion(dep);
  }
  log(`runtime deps: ${JSON.stringify(dependencies)}`);

  const stagingPkg = {
    name: 'arena-brain-overlay',
    productName: 'ArenaBrain',
    version,
    private: true,
    // out/main/index.js is an ESM bundle (import statements, import.meta) —
    // without "type": "module" Electron would parse it as CJS and crash.
    type: 'module',
    main: 'out/main/index.js',
    dependencies,
  };
  writeFileSync(join(staging, 'package.json'), `${JSON.stringify(stagingPkg, null, 2)}\n`);

  const outDir = join(overlayRoot, 'out');
  if (!existsSync(join(outDir, 'main', 'index.js'))) {
    fail(`missing build output at ${outDir} — run "electron-vite build" first`);
  }
  if (!existsSync(join(outDir, 'renderer', 'phone.html'))) {
    fail(`missing out/renderer/phone.html — phone mode would 404; rebuild the renderer`);
  }
  cpSync(outDir, join(staging, 'out'), { recursive: true });
  log('copied out/ into staging');

  await ensureTessdata();
  npmInstallHostDeps();
  verifyDarwinBinaries();
  log('release-staging ready (macOS)');
}

await main();
