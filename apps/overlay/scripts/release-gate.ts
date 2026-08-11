/**
 * RELEASE GATE — the process gap that let v0.1.0 ship broken.
 *
 * v0.1 passed every unit test and still failed on the user's PC: the overlay sat
 * at 15% opacity all game, shop detection never fired, and the app could not
 * report a single thing because it had no logs. Nothing in CI ever launched the
 * packaged binary. This script does exactly that, end to end:
 *
 *   1. bundle scan   — out/main/index.js must NOT statically import a native module
 *   2. replay server — spawn it and wait for /__replay/status
 *   3. fixture       — temp userData + settings.json pointed at the replay server
 *   4. launch        — the REAL packaged app, discovered per platform: the
 *                      release/win... dir on Windows (ArenaBrain.exe), or
 *                      release/mac... on macOS (ArenaBrain.app)
 *                      (glob spelled with dots on purpose — a literal star
 *                       followed by a slash would close this comment)
 *   5. prove it      — logs written, phone mode reachable, a live vm with advice
 *   6. shutdown      — SIGTERM (taskkill /T on Windows), app must actually exit
 *
 * Exit code is non-zero if any stage fails. Every stage prints PASS/FAIL with the
 * reason, so a failure names the broken subsystem instead of "it didn't work".
 *
 * Run with: pnpm --filter @arena-brain/overlay release-gate
 * (prerequisite: package:win on Windows, package:mac-dir on macOS)
 */
import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { get as httpGet, request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_SETTINGS } from '@arena-brain/shared';
import type { AppSettings, OverlayViewModel } from '@arena-brain/shared';

const here = fileURLToPath(new URL('.', import.meta.url));
const overlayRoot = resolve(here, '..');
const repoRoot = resolve(overlayRoot, '..', '..');

const REPLAY_URL = 'https://127.0.0.1:2999';
const REPLAY_READY_TIMEOUT_MS = 45_000;
const APP_ASSERT_TIMEOUT_MS = 90_000;
const SHUTDOWN_TIMEOUT_MS = 15_000;
const NATIVE_MODULES = ['sharp', 'tesseract.js', 'node-screenshots'] as const;

// --- reporting ---------------------------------------------------------------

type Status = 'PASS' | 'FAIL' | 'SKIP';

interface StageResult {
  step: string;
  name: string;
  status: Status;
  detail: string;
}

const results: StageResult[] = [];

function record(step: string, name: string, status: Status, detail: string): void {
  results.push({ step, name, status, detail });
  const tag = status === 'PASS' ? 'PASS' : status === 'FAIL' ? 'FAIL' : 'SKIP';
  console.log(`[gate] ${tag}  ${step} ${name}${detail ? ` — ${detail}` : ''}`);
}

function info(msg: string): void {
  console.log(`[gate] ....  ${msg}`);
}

// --- generic helpers ----------------------------------------------------------

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const probe = createServer();
    probe.once('error', fail);
    probe.listen(0, '127.0.0.1', () => {
      const addr = probe.address();
      const port = typeof addr === 'object' && addr !== null ? addr.port : 0;
      probe.close(() => done(port));
    });
  });
}

interface SimpleResponse {
  status: number;
  body: string;
}

function httpGetText(url: string): Promise<SimpleResponse> {
  const parsed = new URL(url);
  const isHttps = parsed.protocol === 'https:';
  const doRequest = isHttps ? httpsRequest : httpRequest;
  return new Promise((done, fail) => {
    const req = doRequest(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: `${parsed.pathname}${parsed.search}`,
        method: 'GET',
        // the replay server uses the same self-signed cert as the real Live Client API
        ...(isHttps ? { rejectUnauthorized: false } : {}),
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          body += chunk;
        });
        res.on('end', () => done({ status: res.statusCode ?? 0, body }));
      },
    );
    req.setTimeout(5000, () => req.destroy(new Error('request timeout')));
    req.on('error', fail);
    req.end();
  });
}

/** Hold an SSE connection open until `match` accepts a frame, or time runs out. */
function waitForSseFrame(
  url: string,
  match: (vm: OverlayViewModel) => boolean,
  timeoutMs: number,
): Promise<{ vm: OverlayViewModel; frames: number }> {
  const parsed = new URL(url);
  return new Promise((done, fail) => {
    let buffer = '';
    let frames = 0;
    let settled = false;
    const req = httpGet(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: parsed.pathname,
        headers: { accept: 'text/event-stream' },
      },
      (res) => {
        if (res.statusCode !== 200) {
          settle(() => fail(new Error(`/events returned HTTP ${String(res.statusCode)}`)));
          return;
        }
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          buffer += chunk;
          let sep = buffer.indexOf('\n\n');
          while (sep !== -1) {
            const block = buffer.slice(0, sep);
            buffer = buffer.slice(sep + 2);
            const data = block
              .split('\n')
              .filter((line) => line.startsWith('data: '))
              .map((line) => line.slice(6))
              .join('\n');
            if (data.length > 0) {
              frames += 1;
              try {
                const vm = JSON.parse(data) as OverlayViewModel;
                if (match(vm)) {
                  settle(() => done({ vm, frames }));
                  return;
                }
              } catch {
                /* ignore a malformed frame, keep listening */
              }
            }
            sep = buffer.indexOf('\n\n');
          }
        });
      },
    );
    const timer = setTimeout(() => {
      settle(() => fail(new Error(`no matching SSE frame within ${String(timeoutMs)}ms (saw ${String(frames)})`)));
    }, timeoutMs);
    req.on('error', (err) => settle(() => fail(err)));

    function settle(action: () => void): void {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      req.destroy();
      action();
    }
  });
}

interface Child {
  proc: ChildProcessWithoutNullStreams;
  output: string[];
  exited: boolean;
  exitInfo: string | null;
}

function trackChild(proc: ChildProcessWithoutNullStreams, label: string): Child {
  const child: Child = { proc, output: [], exited: false, exitInfo: null };
  const push = (chunk: Buffer): void => {
    for (const line of chunk.toString('utf8').split('\n')) {
      if (line.trim().length === 0) continue;
      child.output.push(line);
      if (child.output.length > 400) child.output.shift();
    }
  };
  proc.stdout.on('data', push);
  proc.stderr.on('data', push);
  proc.on('exit', (code, signal) => {
    child.exited = true;
    child.exitInfo = `code=${String(code)} signal=${String(signal)}`;
    info(`${label} exited (${child.exitInfo})`);
  });
  return child;
}

async function stopChild(child: Child | null, label: string): Promise<boolean> {
  if (!child || child.exited) return true;
  child.proc.kill('SIGTERM');
  const deadline = Date.now() + SHUTDOWN_TIMEOUT_MS;
  while (!child.exited && Date.now() < deadline) await sleep(100);
  if (!child.exited) {
    info(`${label} ignored SIGTERM — forcing`);
    // Windows has no real signals: SIGKILL on a child never reaches Electron's
    // renderer/GPU helpers, so the process tree outlives the gate. taskkill /T
    // is the only reliable teardown there.
    if (process.platform === 'win32' && child.proc.pid !== undefined) {
      try {
        spawnSync('taskkill', ['/pid', String(child.proc.pid), '/T', '/F'], { stdio: 'ignore' });
      } catch {
        child.proc.kill('SIGKILL');
      }
    } else {
      child.proc.kill('SIGKILL');
    }
    await sleep(500);
    return false;
  }
  return true;
}

function tail(child: Child | null, lines = 25): string {
  if (!child || child.output.length === 0) return '(no output captured)';
  return child.output.slice(-lines).join('\n');
}

// --- stage 1: native hardening -------------------------------------------------

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function scanBundleForStaticNativeImports(): void {
  const bundle = join(overlayRoot, 'out', 'main', 'index.js');
  if (!existsSync(bundle)) {
    record('1/6', 'native-hardening', 'FAIL', `missing ${bundle} — run electron-vite build first`);
    return;
  }
  const source = readFileSync(bundle, 'utf8');
  const lineStarts: number[] = [0];
  for (let i = 0; i < source.length; i += 1) {
    if (source[i] === '\n') lineStarts.push(i + 1);
  }
  const lineOf = (index: number): number => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if ((lineStarts[mid] ?? 0) <= index) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };

  const offences: string[] = [];
  for (const mod of NATIVE_MODULES) {
    const m = escapeRegExp(mod);
    const patterns = [
      new RegExp(`import\\s+[^;'"\`]{0,300}?from\\s*["']${m}["']`, 'g'),
      new RegExp(`import\\s*["']${m}["']`, 'g'),
      new RegExp(`export\\s+[^;'"\`]{0,300}?from\\s*["']${m}["']`, 'g'),
      new RegExp(`require\\s*\\(\\s*["']${m}["']\\s*\\)`, 'g'),
    ];
    for (const pattern of patterns) {
      for (const hit of source.matchAll(pattern)) {
        const at = hit.index ?? 0;
        offences.push(`${mod} @ line ${String(lineOf(at))}: ${hit[0].replace(/\s+/g, ' ').slice(0, 120)}`);
      }
    }
  }

  if (offences.length > 0) {
    record(
      '1/6',
      'native-hardening',
      'FAIL',
      `out/main/index.js statically imports native modules (must be lazy dynamic import()):\n        ${offences.join('\n        ')}`,
    );
    return;
  }
  record('1/6', 'native-hardening', 'PASS', 'no static sharp/tesseract.js/node-screenshots import in out/main/index.js');
}

// --- main ----------------------------------------------------------------------

async function main(): Promise<number> {
  console.log('[gate] ArenaBrain release gate');
  console.log(`[gate] repo: ${repoRoot}`);

  let replay: Child | null = null;
  let appChild: Child | null = null;
  let userData: string | null = null;
  let failed = false;
  const skip = (step: string, name: string, why: string): void => {
    record(step, name, 'SKIP', why);
    failed = true;
  };

  try {
    // 0. snapshot data completeness -------------------------------------------
    // "someone forgot fetch-static:release" must fail the gate, not ship ~230
    // champions with no stats fallback (that WAS the state before priors.json).
    try {
      const snapshotsDir = join(repoRoot, 'data', 'snapshots');
      const champions = JSON.parse(
        readFileSync(join(snapshotsDir, 'champions.json'), 'utf8'),
      ) as unknown[];
      const priors = JSON.parse(
        readFileSync(join(snapshotsDir, 'priors.json'), 'utf8'),
      ) as Record<string, unknown>;
      const coverage = champions.length > 0 ? Object.keys(priors).length / champions.length : 0;
      if (coverage >= 0.95) {
        record('0/6', 'priors-coverage', 'PASS', `${Math.round(coverage * 100)}% of champions`);
      } else {
        record(
          '0/6',
          'priors-coverage',
          'FAIL',
          `only ${Math.round(coverage * 100)}% — run pnpm fetch-static:release`,
        );
        failed = true;
      }
    } catch (err) {
      record('0/6', 'priors-coverage', 'FAIL', `priors.json unreadable: ${String(err)}`);
      failed = true;
    }

    // 1. native hardening ------------------------------------------------------
    scanBundleForStaticNativeImports();

    // 2. replay server ---------------------------------------------------------
    // The pnpm bin dir holds THREE tsx entries on Windows — tsx.CMD, tsx.ps1,
    // and an extensionless shell script for Git Bash. Only the .CMD is
    // executable by Windows, and Node will not spawn a .cmd without a shell
    // (CVE-2024-27980 hardening). Spawning the bare name picked the shell
    // script, so existsSync said yes and spawn died ENOENT — the same trap
    // already documented in stage-win.ts and run-builder.ts.
    const isWin = process.platform === 'win32';
    const tsxBin = join(repoRoot, 'node_modules', '.bin', isWin ? 'tsx.CMD' : 'tsx');
    const replayEntry = join(repoRoot, 'apps', 'replay-server', 'src', 'index.ts');
    if (!existsSync(tsxBin) || !existsSync(replayEntry)) {
      skip('2/6', 'replay-server', `missing ${existsSync(tsxBin) ? replayEntry : tsxBin}`);
      return finish(failed);
    }
    const childEnv = { ...process.env };
    delete childEnv['ELECTRON_RUN_AS_NODE'];

    // Once shell parsing is in play the repo path is re-tokenised, so quote it:
    // a checkout under "Program Files" would otherwise split into two args.
    const q = (value: string): string => (isWin ? `"${value}"` : value);

    info(`spawning replay server: tsx ${replayEntry} --speed 4`);
    replay = trackChild(
      spawn(q(tsxBin), [q(replayEntry), '--speed', '4'], {
        cwd: repoRoot,
        env: childEnv,
        shell: isWin,
      }),
      'replay-server',
    );

    const replayDeadline = Date.now() + REPLAY_READY_TIMEOUT_MS;
    let replayReady = false;
    let lastReplayErr = '';
    while (Date.now() < replayDeadline && !replay.exited) {
      try {
        const res = await httpGetText(`${REPLAY_URL}/__replay/status`);
        if (res.status === 200) {
          replayReady = true;
          record('2/6', 'replay-server', 'PASS', `/__replay/status 200 ${res.body.slice(0, 90)}`);
          break;
        }
        lastReplayErr = `HTTP ${String(res.status)}`;
      } catch (err) {
        lastReplayErr = errText(err);
      }
      await sleep(400);
    }
    if (!replayReady) {
      record('2/6', 'replay-server', 'FAIL', `never answered ${REPLAY_URL}/__replay/status (${lastReplayErr})\n${tail(replay)}`);
      failed = true;
      skip('3/6', 'fixture-userdata', 'replay server unavailable');
      skip('4/6', 'launch-app', 'replay server unavailable');
      skip('5/6', 'live-assertions', 'replay server unavailable');
      skip('6/6', 'shutdown', 'replay server unavailable');
      return finish(failed);
    }

    // 3. temp userData + settings ---------------------------------------------
    const companionPort = await freePort();
    userData = mkdtempSync(join(tmpdir(), 'arena-gate-'));
    const settings: AppSettings = {
      ...DEFAULT_SETTINGS,
      liveClientBaseUrl: REPLAY_URL,
      companionEnabled: true,
      companionPort,
      ocrEnabled: false,
      recordingEnabled: false,
      // belt and braces: even if recording were on, nothing escapes the fixture
      recordingsDir: join(userData, 'recordings'),
    };
    // electron-store({ name: 'settings' }) => <userData>/settings.json holding the
    // AppSettings object at the top level (SettingsStore uses no nesting).
    const settingsPath = join(userData, 'settings.json');
    writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`);
    record('3/6', 'fixture-userdata', 'PASS', `${settingsPath} (companion port ${String(companionPort)})`);

    // 4. launch the packaged app ----------------------------------------------
    // Platform-aware discovery: this gate exists because v0.1 shipped broken,
    // and Windows is the platform releases actually target — it must not
    // require hand-editing a macOS path to run.
    const releaseDir = join(overlayRoot, 'release');
    const releaseEntries = existsSync(releaseDir) ? readdirSync(releaseDir) : [];
    const candidates =
      process.platform === 'win32'
        ? releaseEntries
            .filter((name) => name.startsWith('win'))
            .map((dir) => join(releaseDir, dir, 'ArenaBrain.exe'))
        : releaseEntries
            .filter((name) => name.startsWith('mac'))
            .map((dir) => join(releaseDir, dir, 'ArenaBrain.app', 'Contents', 'MacOS', 'ArenaBrain'));
    const packageScript = process.platform === 'win32' ? 'package:win' : 'package:mac-dir';
    const expected =
      process.platform === 'win32'
        ? `${releaseDir}/win*/ArenaBrain.exe`
        : `${releaseDir}/mac*/ArenaBrain.app`;
    let binary: string | null = null;
    for (const candidate of candidates) {
      if (existsSync(candidate)) {
        binary = candidate;
        break;
      }
    }
    if (binary === null) {
      record(
        '4/6',
        'launch-app',
        'FAIL',
        `no packaged app at ${expected} — run "pnpm --filter @arena-brain/overlay ${packageScript}"`,
      );
      failed = true;
      skip('5/6', 'live-assertions', 'app never launched');
      skip('6/6', 'shutdown', 'app never launched');
      return finish(failed);
    }

    info(`launching ${binary}`);
    appChild = trackChild(
      spawn(binary, [], {
        cwd: overlayRoot,
        env: { ...childEnv, ARENA_USERDATA: userData },
      }),
      'ArenaBrain',
    );
    await sleep(1500);
    if (appChild.exited) {
      record('4/6', 'launch-app', 'FAIL', `app exited immediately (${appChild.exitInfo ?? '?'})\n${tail(appChild)}`);
      failed = true;
      skip('5/6', 'live-assertions', 'app not running');
      await stopChild(replay, 'replay-server');
      return finish(failed);
    }
    record('4/6', 'launch-app', 'PASS', `pid ${String(appChild.proc.pid)} ARENA_USERDATA=${userData}`);

    // 5. live assertions -------------------------------------------------------
    // Each sub-stage gets its own slice of the 90s so a slow (or failing) one
    // cannot starve the next and report a bogus "unreachable ()".
    const deadline = Date.now() + APP_ASSERT_TIMEOUT_MS;
    const budget = (ms: number): number =>
      Date.now() + Math.max(8000, Math.min(ms, deadline - Date.now()));
    const companionBase = `http://127.0.0.1:${String(companionPort)}`;

    // 5a. main.log written and reporting live status
    const logFile = join(userData, 'logs', 'main.log');
    const logDeadline = budget(45_000);
    let logLine: string | null = null;
    while (Date.now() < logDeadline && logLine === null && !appChild.exited) {
      if (existsSync(logFile)) {
        const text = readFileSync(logFile, 'utf8');
        const match = text.split('\n').find((line) => /live/i.test(line));
        if (match !== undefined) logLine = match.trim();
      }
      if (logLine === null) await sleep(500);
    }
    if (logLine === null) {
      failed = true;
      record(
        '5a/6',
        'logging',
        'FAIL',
        existsSync(logFile)
          ? `${logFile} exists but never mentioned live status`
          : `${logFile} was never written (needs the ARENA_USERDATA hook + logger from workstream 2)\n${tail(appChild)}`,
      );
    } else {
      record('5a/6', 'logging', 'PASS', `${logFile}: ${logLine.slice(0, 140)}`);
    }

    // 5b. companion /healthz
    const healthDeadline = budget(30_000);
    let health: SimpleResponse | null = null;
    let healthErr = 'never answered';
    while (Date.now() < healthDeadline && health === null && !appChild.exited) {
      try {
        const res = await httpGetText(`${companionBase}/healthz`);
        if (res.status === 200) health = res;
        else healthErr = `HTTP ${String(res.status)}`;
      } catch (err) {
        healthErr = errText(err);
      }
      if (health === null) await sleep(500);
    }
    if (health === null) {
      failed = true;
      record(
        '5b/6',
        'phone-healthz',
        'FAIL',
        appChild.exited
          ? `app died before /healthz answered (${appChild.exitInfo ?? '?'})\n${tail(appChild)}`
          : `${companionBase}/healthz unreachable (${healthErr}) — companion server not wired into the orchestrator?`,
      );
    } else {
      const parsedHealth = JSON.parse(health.body) as { ok?: unknown };
      if (parsedHealth.ok !== true) {
        failed = true;
        record('5b/6', 'phone-healthz', 'FAIL', `unexpected body ${health.body.slice(0, 120)}`);
      } else {
        record('5b/6', 'phone-healthz', 'PASS', health.body.slice(0, 120));
      }
    }

    // 5c. a live vm with real advice on the SSE stream
    if (health === null) {
      skip('5c/6', 'phone-sse-vm', 'companion server unreachable');
      skip('5d/6', 'phone-html', 'companion server unreachable');
    } else {
      const remaining = Math.max(5000, deadline - Date.now());
      try {
        const { vm, frames } = await waitForSseFrame(
          `${companionBase}/events`,
          (candidate) => candidate.status.liveClient === 'live' && candidate.goldPlan !== null,
          remaining,
        );
        record(
          '5c/6',
          'phone-sse-vm',
          'PASS',
          `after ${String(frames)} frame(s): live, phase=${vm.phase}, advice="${vm.goldPlan?.primary.title ?? ''}"`,
        );
      } catch (err) {
        failed = true;
        record('5c/6', 'phone-sse-vm', 'FAIL', `${errText(err)} — poller not live or gold plan never built\n${tail(appChild)}`);
      }

      // 5d. the phone page itself
      try {
        const page = await httpGetText(`${companionBase}/`);
        const hasScript = /<script[^>]+src="[^"]*phone[^"]*\.js"/.test(page.body);
        if (page.status === 200 && hasScript) {
          record('5d/6', 'phone-html', 'PASS', 'GET / serves phone.html with the phone bundle script tag');
        } else {
          failed = true;
          record(
            '5d/6',
            'phone-html',
            'FAIL',
            `HTTP ${String(page.status)}, phone bundle script ${hasScript ? 'found' : 'MISSING'}: ${page.body.slice(0, 160).replace(/\n/g, ' ')}`,
          );
        }
      } catch (err) {
        failed = true;
        record('5d/6', 'phone-html', 'FAIL', errText(err));
      }
    }

    // 6. shutdown ---------------------------------------------------------------
    const appStopped = await stopChild(appChild, 'ArenaBrain');
    const replayStopped = await stopChild(replay, 'replay-server');
    if (appStopped && replayStopped) {
      record('6/6', 'shutdown', 'PASS', `app ${appChild.exitInfo ?? 'exited'}, replay ${replay.exitInfo ?? 'exited'}`);
    } else {
      failed = true;
      record(
        '6/6',
        'shutdown',
        'FAIL',
        `${appStopped ? '' : 'app ignored SIGTERM '}${replayStopped ? '' : 'replay ignored SIGTERM'}`.trim(),
      );
    }

    return finish(failed);
  } catch (err) {
    record('--', 'gate', 'FAIL', `unexpected error: ${errText(err)}`);
    return finish(true);
  } finally {
    await stopChild(appChild, 'ArenaBrain');
    await stopChild(replay, 'replay-server');
    if (userData !== null) console.log(`[gate] userData fixture kept for inspection: ${userData}`);
  }
}

function finish(failed: boolean): number {
  const width = Math.max(...results.map((r) => r.name.length), 10);
  console.log('\n[gate] ──────────────── SUMMARY ────────────────');
  for (const r of results) {
    console.log(`[gate] ${r.status.padEnd(4)} ${r.step.padEnd(5)} ${r.name.padEnd(width)}`);
  }
  const passed = results.filter((r) => r.status === 'PASS').length;
  console.log(`[gate] ${passed}/${results.length} stages passed`);
  console.log(`[gate] RESULT: ${failed ? 'FAIL — do not ship' : 'PASS — safe to package for Windows'}`);
  return failed ? 1 : 0;
}

process.exitCode = await main();
