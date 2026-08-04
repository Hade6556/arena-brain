/**
 * End-to-end pipeline smoke test WITHOUT Electron:
 * replay server (must be running on :2999) -> LiveClientPoller -> normalize ->
 * GameStateStore -> PhaseStateMachine/RoundTracker -> engine -> buildViewModel.
 * Run: node_modules/.bin/tsx scripts/smoke-pipeline.ts
 */
import {
  LiveClientPoller,
  normalizeAllGameData,
  GameStateStore,
  PhaseStateMachine,
  RoundTracker,
  computeEnemyIntel,
  buildGoldPlan,
  buildViewModel,
  loadCatalogsFromSnapshotDir,
} from '@arena-brain/core';
import type { GameState, RawAllGameData, LiveClientStatus, Clock } from '@arena-brain/shared';
import { OverlayViewModelSchema } from '@arena-brain/shared';

const clock: Clock = { now: () => Date.now() };
const catalogs = loadCatalogsFromSnapshotDir('data/snapshots');
if (!catalogs) {
  console.error('SMOKE FAIL: no catalogs in data/snapshots');
  process.exit(1);
}
console.log(`catalogs ok: patch ${catalogs.patch}, ${catalogs.augments.length} augments`);

const store = new GameStateStore();
const phase = new PhaseStateMachine(clock);
const rounds = new RoundTracker(clock);
let liveStatus: LiveClientStatus = 'waiting';
let ticks = 0;
let vmCount = 0;
let phaseChanges: string[] = [];
let lastGs: GameState | null = null;

phase.on('phaseChange', (c: { phase: string; cause: string }) => {
  phaseChanges.push(`${c.phase}(${c.cause})@R${rounds.estimate.round ?? '?'}`);
});

phase.on('income', (edge: { amount: 500 | 2500 }) => {
  rounds.observeGoldIncome(edge.amount);
});

store.on('change', ({ current, previous }: { current: GameState; previous: GameState | null }) => {
  lastGs = current;
  phase.observe(current, previous);
  phase.tick();
  if (phase.phase === 'SHOP') rounds.observeShopEntered();

  const intel = computeEnemyIntel(current, catalogs);
  const ctx = {
    intel,
    me: current.me,
    myStats: current.activePlayer?.championStats,
    priors: null,
    catalogs,
    round: rounds.estimate.round,
    gold: current.activePlayer?.currentGold ?? 0,
  };
  const goldPlan = buildGoldPlan(ctx);
  const vm = buildViewModel({
    liveStatus,
    statsSource: 'none',
    ocrStatus: 'idle',
    patch: catalogs.patch,
    phase: phase.phase,
    round: rounds.estimate,
    gs: current,
    intel,
    offer: null,
    rankedOptions: null,
    goldPlan,
    toasts: [],
    now: clock.now(),
  });
  OverlayViewModelSchema.parse(vm);
  vmCount++;
  if (vmCount % 25 === 1) {
    console.log(
      `vm#${vmCount}: t=${current.gameTime.toFixed(0)}s phase=${vm.phase} round=${vm.round.estimate ?? '?'}(${vm.round.confidence}) ` +
        `gold=${vm.me?.gold ?? '?'} advice="${vm.goldPlan?.primary.title ?? '-'}" enemies="${vm.enemyIntel?.summary ?? '-'}"`,
    );
  }
});

const poller = new LiveClientPoller({ baseUrl: 'https://127.0.0.1:2999', intervalMs: 250, clock });
poller.on('status', (s: LiveClientStatus) => {
  liveStatus = s;
  console.log('liveClient status ->', s);
});
poller.on('data', (raw: RawAllGameData) => {
  ticks++;
  store.update(normalizeAllGameData(raw, catalogs, clock.now()));
});
poller.start();

setTimeout(() => {
  poller.stop();
  const players = lastGs?.players.length ?? 0;
  console.log('---');
  console.log(`ticks=${ticks} vms=${vmCount} players=${players}`);
  console.log(`phase changes: ${phaseChanges.join(' -> ') || '(none)'}`);
  const ok =
    ticks > 20 &&
    vmCount >= 3 &&
    players === 18 &&
    liveStatus === 'live' &&
    phaseChanges.some((p) => p.startsWith('SHOP')) &&
    phaseChanges.some((p) => p.startsWith('COMBAT'));
  console.log(ok ? 'SMOKE PASS' : 'SMOKE FAIL');
  process.exit(ok ? 0 : 1);
}, 60000);
