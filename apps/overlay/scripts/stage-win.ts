/**
 * Builds release-staging/ — a minimal, self-contained app dir for
 * electron-builder to package for Windows x64 from any host OS.
 *
 * Layout produced:
 *   release-staging/
 *     package.json        (runtime deps only: sharp, node-screenshots, tesseract.js)
 *     out/                (electron-vite build output, copied verbatim)
 *     tessdata/eng.traineddata.gz
 *     node_modules/       (npm install --os=win32 --cpu=x64 → Windows binaries)
 *
 * Run with: tsx scripts/stage-win.ts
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
  console.error(`\n[stage-win] FATAL: ${message}`);
  process.exit(1);
}

function log(message: string): void {
  console.log(`[stage-win] ${message}`);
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

function npmInstallWinDeps(): void {
  log('npm install (win32/x64 cross-install) ...');
  const args = [
    'install',
    '--os=win32',
    '--cpu=x64',
    '--omit=dev',
    '--no-audit',
    '--no-fund',
    '--ignore-scripts=false',
  ];
  const result = spawnSync('npm', args, {
    cwd: staging,
    stdio: 'inherit',
    // On Windows `npm` is npm.cmd, and Node refuses to spawn .cmd/.bat without a
    // shell (tightened in 18.20/20+ for CVE-2024-27980). Without this the call
    // never runs at all and returns status null — which is how building on
    // Windows failed while the macOS cross-build, where npm is a shell script,
    // worked fine. Args here are fixed literal flags, so shell quoting is moot.
    shell: process.platform === 'win32',
    env: {
      ...process.env,
      // Belt and braces: some npm versions read these instead of the flags.
      npm_config_os: 'win32',
      npm_config_cpu: 'x64',
    },
  });
  if (result.error !== undefined) {
    fail(`npm install could not be spawned: ${result.error.message}`);
  }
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

function verifyWinBinaries(): void {
  const nm = join(staging, 'node_modules');

  // 1. sharp win32-x64 platform package with real binaries.
  const sharpWin = join(nm, '@img', 'sharp-win32-x64');
  if (!existsSync(sharpWin)) {
    fail(`missing ${sharpWin} — npm cross-install did not fetch Windows sharp binaries`);
  }
  const sharpFiles = listFilesRecursive(sharpWin);
  const sharpNode = sharpFiles.filter((f) => f.endsWith('.node'));
  const sharpDll = sharpFiles.filter((f) => f.endsWith('.dll'));
  if (sharpNode.length === 0 || sharpDll.length === 0) {
    fail(
      `@img/sharp-win32-x64 present but incomplete (.node: ${sharpNode.length}, .dll: ${sharpDll.length})`,
    );
  }

  // 2. node-screenshots win32-x64 napi binary.
  const nsWin = join(nm, 'node-screenshots-win32-x64-msvc');
  if (!existsSync(nsWin)) {
    fail(`missing ${nsWin} — npm cross-install did not fetch Windows node-screenshots binary`);
  }
  const nsNode = listFilesRecursive(nsWin).filter((f) => f.endsWith('.node'));
  if (nsNode.length === 0) {
    fail('node-screenshots-win32-x64-msvc present but contains no .node binary');
  }

  // 3. tesseract.js + wasm core present.
  for (const dep of ['tesseract.js', 'tesseract.js-core']) {
    if (!existsSync(join(nm, dep))) {
      fail(`missing ${join(nm, dep)}`);
    }
  }

  // 4. No darwin platform packages may leak into the staged tree.
  const darwinLeaks: string[] = [];
  const imgDir = join(nm, '@img');
  if (existsSync(imgDir)) {
    for (const name of readdirSync(imgDir)) {
      if (name.includes('darwin')) {
        darwinLeaks.push(`@img/${name}`);
      }
    }
  }
  for (const name of readdirSync(nm)) {
    if (name.startsWith('node-screenshots-') && name.includes('darwin')) {
      darwinLeaks.push(name);
    }
  }
  // Any darwin-native .node file anywhere in the staged node_modules is a bug.
  const strayDarwinNode = listFilesRecursive(nm).filter(
    (f) => f.endsWith('.node') && f.includes('darwin'),
  );
  if (darwinLeaks.length > 0 || strayDarwinNode.length > 0) {
    fail(
      `darwin binaries leaked into release-staging: ${[...darwinLeaks, ...strayDarwinNode].join(', ')}`,
    );
  }

  log(
    'verified: @img/sharp-win32-x64 (.node + .dll), node-screenshots-win32-x64-msvc, tesseract.js(-core), no darwin leaks',
  );
}

async function main(): Promise<void> {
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
  cpSync(outDir, join(staging, 'out'), { recursive: true });
  log('copied out/ into staging');

  await ensureTessdata();
  npmInstallWinDeps();
  verifyWinBinaries();
  log('release-staging ready');
}

await main();
