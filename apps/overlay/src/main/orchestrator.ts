import { app, globalShortcut, ipcMain, screen, shell } from 'electron';
import type { BrowserWindow } from 'electron';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import {
  LiveClientPoller,
  normalizeAllGameData,
  GameStateStore,
  PhaseStateMachine,
  PickTracker,
  RoundTracker,
  computeEnemyIntel,
  scoreOffer,
  buildGoldPlan,
  buildViewModel,
  CachedStatsProvider,
  loadCatalogsFromSnapshotDir,
  loadAugmentIconHashes,
  deriveRoster,
  extractChampSelectPicks,
  findLockfile,
  getChampSelectSession,
  AugmentTierProvider,
  ChampTierProvider,
  buildHint as computeBuildHint,
} from '@arena-brain/core';
// PURE entry only. Everything native (tesseract.js / sharp / node-screenshots)
// is loaded through a dynamic import inside ensureOcrEngine() so a broken native
// binary degrades OCR instead of killing the whole main process at import time.
import { DEFAULT_16X9_PRESET, loadRegionPreset, probeOffer } from '@arena-brain/ocr';
import { ARENA_GAME_MODE, IPC, STAT_SHARDS } from '@arena-brain/shared';
import type {
  AppSettings,
  Catalogs,
  ChampionStatPriors,
  Clock,
  CompanionInfo,
  DetectedOffer,
  DiagnosticsSnapshot,
  EnemyIntel,
  GameState,
  GoldPlanVm,
  LiveClientStatus,
  OverlayViewModel,
  PickReplayEvent,
  PollerErrorVm,
  RankedOption,
  RawAllGameData,
  RawFrame,
  RegionPreset,
  ReplayControlPayload,
  RoundEstimate,
} from '@arena-brain/shared';
import type {
  AugmentTier,
  ChampTiers,
  EngineContext,
  IncomeEdge,
  LiveClientError,
  PhaseChange,
} from '@arena-brain/core';
// type-only: erased at build time, so the native entry is never statically imported
import type { OfferScanner } from '@arena-brain/ocr/native';
import { CompanionServer, lanUrls } from './companionServer.js';
import { SessionRecorder, realCapture } from './recorder.js';
import type { Logger } from './log.js';
import type { SettingsChangeEvent, SettingsStore } from './settings.js';

export interface OrchestratorDeps {
  overlayWindow: BrowserWindow;
  controlWindow: BrowserWindow;
  settings: SettingsStore;
  appPaths: { userData: string; resourcesRoot: string };
  logger: Logger;
}

type OcrStatus = 'off' | 'idle' | 'ok' | 'degraded';

/**
 * Fixed probe cadence, all phases. Each tick is ONE frame grab + ~1ms of pixel
 * math (probe.ts); the expensive OCR pass only runs when the probe sees the
 * offer UI, so the loop can afford to tick fast at all times. v0.1 gated
 * scanning on phase===SHOP while OCR was the thing meant to DETECT the shop —
 * circular dead code that meant OCR never ran once in the field test; the
 * probe is the cheap always-on detector that breaks that circle.
 */
const PROBE_INTERVAL_MS = 300;
/** Probe-visible with an offer already published: re-scan this often (rerolls). */
const RESCAN_WHILE_VISIBLE_MS = 900;
/**
 * Phase says SHOP but the probe can't see cards (unseen card variant, odd
 * resolution): degrade to a slow full-scan cadence, never to blindness.
 */
const FALLBACK_SCAN_MS = 2000;
/**
 * Consecutive probe misses before a published offer is cleared. One occluded
 * frame (tooltip over the cards, damage flash) must not nuke the panel while
 * the user is reading it.
 */
const PROBE_CLEAR_MISSES = 3;
/** Republish cadence so a renderer that reloaded/attached late always converges. */
const HEARTBEAT_MS = 2000;
const MAX_TOASTS = 3;
const MAX_POLLER_ERRORS = 5;
/** A scan needs this many recognised slots before it counts as shop evidence. */
const OCR_MIN_MATCHED_SLOTS = 2;
/** ...and this many identical consecutive frames before the offer is published... */
const OFFER_MIN_FRAMES = 2;
/**
 * ...UNLESS the frame is strong on its own: 3/3 matched slots publish
 * immediately (each already passed matcher score>=0.75 AND margin>=0.1 on a
 * probe-confirmed offer frame — a coordinated triple false positive is not a
 * realistic failure mode), and 2/3 publishes immediately when both accepted
 * scores clear this bar. Weaker frames keep the 2-frame confirmation.
 */
const OFFER_INSTANT_TWO_SLOT_SCORE = 0.85;
/** Recorder screenshots reuse the probe's frame when it is at most this stale. */
const RECORDER_FRAME_MAX_AGE_MS = 2000;
/** Per-tick failures repeat every poll; log the first, then at most one per window. */
const WARN_THROTTLE_MS = 30_000;
const FALLBACK_ROUND: RoundEstimate = { round: null, confidence: 'low' };

/** Mirrors windows.ts: built renderer pages live in <out>/renderer next to <out>/main. */
const RENDERER_DIR = join(import.meta.dirname, '../renderer');

export class Orchestrator {
  private readonly deps: OrchestratorDeps;
  private readonly logger: Logger;
  private readonly clock: Clock = { now: () => Date.now() };

  private catalogs: Catalogs | null = null;
  private poller: LiveClientPoller | null = null;
  private store: GameStateStore | null = null;
  private phase: PhaseStateMachine | null = null;
  private roundTracker: RoundTracker | null = null;
  private pickTracker: PickTracker | null = null;
  private statsProvider: CachedStatsProvider | null = null;

  private liveStatus: LiveClientStatus = 'waiting';
  private ocrStatus: OcrStatus = 'off';
  private lastGs: GameState | null = null;
  private intel: EnemyIntel | null = null;
  private goldPlan: GoldPlanVm | null = null;
  private rankedOptions: RankedOption[] | null = null;
  private buildHint: string | null = null;
  private offer: DetectedOffer | null = null;
  private priors: ChampionStatPriors | null = null;
  private statsChampionId: number | null = null;
  private statsInflight = false;
  private toasts: string[] = [];

  private scanner: OfferScanner | null = null;
  private ocrEngine: { dispose(): Promise<void> } | null = null;
  private captureSource:
    | { captureFrame(bounds: { x: number; y: number; width: number; height: number }): Promise<RawFrame>; dispose(): Promise<void> }
    | null = null;
  /** The dynamically-imported native module; kept for rawFrameToPng (recorder). */
  private ocrNative: typeof import('@arena-brain/ocr/native') | null = null;
  private regionPreset: RegionPreset = DEFAULT_16X9_PRESET;
  private ocrTimer: ReturnType<typeof setTimeout> | null = null;
  private ocrLoopRunning = false;
  private ocrInitFailed = false;
  private ocrKilled = false;
  private scanBusy = false;

  // --- probe state -----------------------------------------------------------
  /** Consecutive probe misses while an offer is published (clear hysteresis). */
  private probeMisses = 0;
  /**
   * True once the probe has corroborated the currently-published offer. An
   * offer that only the FALLBACK scan ever saw (probe blind spot) must not be
   * cleared by probe misses — it falls back to phase-exit clearing instead.
   */
  private probeSawOffer = false;
  private lastFullScanAt = Number.NEGATIVE_INFINITY;
  private lastScanHitAt: number | null = null;
  /** Most recent probe frame; recorder screenshots reuse it instead of re-grabbing. */
  private lastProbeFrame: RawFrame | null = null;
  private lastProbeFrameAt = Number.NEGATIVE_INFINITY;

  private recorder: SessionRecorder | null = null;
  /** Pick seqs already mirrored to the session JSONL as resolved. */
  private readonly appendedResolvedSeqs = new Set<number>();

  // --- champ select (LCU) — the ONLY source of the duo partner -------------
  private champSelectTimer: ReturnType<typeof setInterval> | null = null;
  private duoChampionId: number | null = null;
  private lastChampSelectSelfId: number | null = null;

  // --- live augment tiers (Blitz top-up) -----------------------------------
  private tierProvider: AugmentTierProvider | null = null;
  private augmentTiers: Record<number, AugmentTier> | null = null;
  // --- per-champion tiers (Blitz champion page: augments AND items) --------
  private champTierProvider: ChampTierProvider | null = null;
  private champTiers: ChampTiers | null = null;

  /** Banner OCR is throttled independently of the offer scan cadence. */
  private lastBannerScanAt = Number.NEGATIVE_INFINITY;
  /** HUD augment-tray hashing, throttled the same way (visible all game). */
  private lastTrayReadAt = Number.NEGATIVE_INFINITY;
  private trayHashes: Array<{ id: number; hash: string }> | null = null;
  private lastTrayOwnedKey = '';

  /**
   * Pending end-of-game reset. The Live Client poller has NO hysteresis — a
   * single timed-out poll mid-game emits waiting and the next success emits
   * live again — so per-game state may only be dropped after a sustained
   * absence, never on the raw transition edge.
   */
  private gameOverTimer: ReturnType<typeof setTimeout> | null = null;

  private companion: CompanionServer | null = null;
  private companionRequestedPort: number | null = null;
  /** Serialises start/stop so a rapid settings toggle cannot double-bind a port. */
  private companionOps: Promise<void> = Promise.resolve();

  private lastVm: OverlayViewModel | null = null;
  private heartbeat: ReturnType<typeof setInterval> | null = null;

  private readonly counters = { polls: 0, vmPushes: 0, scans: 0, scanHits: 0 };
  private pollerErrors: PollerErrorVm[] = [];
  private lastPollerErrorCode: string | null = null;
  private lastIgnoredMode: string | null = null;
  private readonly lastWarnAt = new Map<string, number>();

  private readonly onSettingsChanged = (event: SettingsChangeEvent): void => {
    this.applySettingsChange(event);
  };

  constructor(deps: OrchestratorDeps) {
    this.deps = deps;
    this.logger = deps.logger;
  }

  start(): void {
    const settings = this.deps.settings.get();
    this.ocrStatus = settings.ocrEnabled ? 'idle' : 'off';
    this.logger.info('orchestrator', 'starting', {
      liveClientBaseUrl: settings.liveClientBaseUrl,
      pollIntervalMs: settings.pollIntervalMs,
      ocrEnabled: settings.ocrEnabled,
      recordingEnabled: settings.recordingEnabled,
      companionEnabled: settings.companionEnabled,
      companionPort: settings.companionPort,
      resourcesRoot: this.deps.appPaths.resourcesRoot,
      userData: this.deps.appPaths.userData,
    });

    this.loadCatalogs();
    this.buildSession();
    this.buildPoller();
    this.registerIpc();
    this.registerHotkeys();
    this.attachWindowHooks();
    this.startHeartbeat();

    try {
      this.deps.settings.on('change', this.onSettingsChanged);
    } catch (err) {
      this.logger.error('settings', 'could not subscribe to settings changes', err);
    }

    if (settings.companionEnabled) this.applyCompanionSettings(settings);
    this.startChampSelectPoller();

    this.publish();
    this.logger.info('orchestrator', 'started');
  }

  stop(): void {
    this.logger.info('orchestrator', 'stopping');
    try {
      this.deps.settings.off('change', this.onSettingsChanged);
    } catch (err) {
      this.logger.warn('settings', 'could not unsubscribe from settings changes', err);
    }
    this.teardownPoller();
    this.stopChampSelectPoller();
    if (this.gameOverTimer !== null) {
      clearTimeout(this.gameOverTimer);
      this.gameOverTimer = null;
    }
    this.endRecording();
    this.stopOcrLoop('shutdown');
    this.disposeOcr();
    this.stopHeartbeat();
    this.queueCompanionOp(() => this.stopCompanion('shutdown'));
    try {
      globalShortcut.unregisterAll();
    } catch (err) {
      this.logger.warn('hotkeys', 'unregisterAll failed', err);
    }
  }

  // --- catalogs + stats ------------------------------------------------------

  private loadCatalogs(): void {
    const dir = join(this.deps.appPaths.resourcesRoot, 'data/snapshots');
    try {
      const loaded = loadCatalogsFromSnapshotDir(dir) as Catalogs | null | Promise<Catalogs | null>;
      void Promise.resolve(loaded)
        .then((catalogs) => {
          this.applyCatalogs(catalogs ?? null, dir, null);
        })
        .catch((err: unknown) => {
          this.applyCatalogs(null, dir, err);
        });
    } catch (err) {
      this.applyCatalogs(null, dir, err);
    }
  }

  private applyCatalogs(catalogs: Catalogs | null, dir: string, err: unknown): void {
    this.catalogs = catalogs;
    if (catalogs === null) {
      this.logger.error('catalogs', `static catalogs missing at ${dir} — run fetch-static`, err);
      this.pushToast('Static catalogs missing — run fetch-static');
    } else {
      // Optional: absent until build-icon-hashes has run; the tray reader
      // simply stays off without it.
      const iconHashes = loadAugmentIconHashes(dir);
      this.trayHashes = iconHashes?.entries ?? null;
      if (iconHashes !== null) {
        this.logger.info('picks', 'augment icon hashes loaded', {
          entries: iconHashes.entries.length,
          patch: iconHashes.patch,
        });
      }
      this.logger.info('catalogs', 'catalogs loaded', {
        dir,
        patch: catalogs.patch,
        augments: catalogs.augments.length,
        items: catalogs.items.length,
        champions: catalogs.champions.length,
      });
      this.initStatsProvider();
    }
    this.publish();
  }

  private initStatsProvider(): void {
    try {
      this.statsProvider = new CachedStatsProvider({
        cacheDir: join(this.deps.appPaths.userData, 'stats-cache'),
        snapshotDir: join(this.deps.appPaths.resourcesRoot, 'data/snapshots'),
        clock: this.clock,
      });
    } catch (err) {
      this.statsProvider = null;
      this.logger.warn('stats', 'stats provider unavailable — priors disabled', err);
    }
    this.initTierProvider();
  }

  private initTierProvider(): void {
    try {
      this.tierProvider = new AugmentTierProvider({
        cacheDir: join(this.deps.appPaths.userData, 'stats-cache'),
        snapshotDir: join(this.deps.appPaths.resourcesRoot, 'data/snapshots'),
        clock: this.clock,
      });
    } catch (err) {
      this.tierProvider = null;
      this.logger.warn('tiers', 'augment tier provider unavailable', err);
      return;
    }
    try {
      this.champTierProvider = new ChampTierProvider({
        cacheDir: join(this.deps.appPaths.userData, 'stats-cache'),
        clock: this.clock,
      });
    } catch (err) {
      this.champTierProvider = null;
      this.logger.warn('tiers', 'champion tier provider unavailable', err);
    }
    this.refreshAugmentTiers();
  }

  /** Non-blocking: per-champion tiers are a nudge, never awaited by the pipeline. */
  private refreshChampTiers(championId: number): void {
    const provider = this.champTierProvider;
    const catalogs = this.catalogs;
    if (provider === null || catalogs === null) return;
    const profile = catalogs.champions.find((c) => c.championId === championId);
    if (profile === undefined) return;
    const bySearchName = new Map(catalogs.augments.map((a) => [a.searchName, a.id]));
    void provider
      .getTiers(championId, profile.ddragonId, bySearchName)
      .then((tiers) => {
        this.champTiers = tiers;
        this.logger.info('tiers', 'champion tiers resolved', {
          championId,
          ddragonId: profile.ddragonId,
          augments: tiers === null ? 0 : Object.keys(tiers.augments).length,
          items: tiers === null ? 0 : Object.keys(tiers.items).length,
        });
        if (this.lastGs) {
          this.runEngine(this.lastGs);
          this.publish();
        }
      })
      .catch((err: unknown) => {
        this.champTiers = null;
        this.logger.warn('tiers', `champion tier lookup failed for ${championId}`, err);
      });
  }

  /** Non-blocking: tiers are a nudge, the app must never wait on them. */
  private refreshAugmentTiers(): void {
    const provider = this.tierProvider;
    const catalogs = this.catalogs;
    if (provider === null || catalogs === null) return;
    const bySearchName = new Map(catalogs.augments.map((a) => [a.searchName, a.id]));
    void provider
      .getTiers(bySearchName)
      .then((tiers) => {
        this.augmentTiers = tiers;
        this.logger.info('tiers', 'augment tiers resolved', {
          count: tiers === null ? 0 : Object.keys(tiers).length,
        });
        if (this.lastGs) {
          this.runEngine(this.lastGs);
          this.publish();
        }
      })
      .catch((err: unknown) => {
        this.augmentTiers = null;
        this.logger.warn('tiers', 'augment tier lookup failed', err);
      });
  }

  // --- champ select (LCU) ----------------------------------------------------

  /**
   * Real CHERRY games report one team string for all 18 players, so the duo
   * partner is ONLY knowable here, during champ select. Also warms the priors
   * cache ~60-90s before the first shop needs it. Silently idle when the
   * League client is not running (dev/replay).
   */
  private startChampSelectPoller(): void {
    if (this.champSelectTimer !== null) return;
    this.champSelectTimer = setInterval(() => {
      void this.champSelectTick();
    }, 2_000);
    this.champSelectTimer.unref?.();
  }

  private stopChampSelectPoller(): void {
    if (this.champSelectTimer === null) return;
    clearInterval(this.champSelectTimer);
    this.champSelectTimer = null;
  }

  private async champSelectTick(): Promise<void> {
    if (this.liveStatus === 'live') return; // in-game: nothing to learn here
    try {
      const conn = findLockfile();
      if (conn === null) return;
      const session = await getChampSelectSession(conn);
      if (session === null) return;
      const picks = extractChampSelectPicks(session);
      if (!picks.isArenaShaped) {
        // A non-Arena lobby (5-player draft etc.) must never plant a duo —
        // and clears any stale one so it cannot leak into the next game.
        if (this.duoChampionId !== null) {
          this.logger.info('champselect', 'non-Arena lobby seen — clearing stale duo');
          this.duoChampionId = null;
          this.lastChampSelectSelfId = null;
        }
        return;
      }
      const patch = this.catalogs?.patch;

      if (
        picks.selfChampionId !== null &&
        picks.selfChampionId !== this.lastChampSelectSelfId &&
        patch !== undefined
      ) {
        this.lastChampSelectSelfId = picks.selfChampionId;
        this.logger.info('champselect', 'self pick seen — warming priors', {
          championId: picks.selfChampionId,
        });
        void this.statsProvider?.getPriors(picks.selfChampionId, patch);
      }

      if (picks.teammateChampionId !== null && picks.teammateChampionId !== this.duoChampionId) {
        this.duoChampionId = picks.teammateChampionId;
        this.logger.info('champselect', 'duo partner identified', {
          championId: picks.teammateChampionId,
        });
        if (patch !== undefined) {
          void this.statsProvider?.getPriors(picks.teammateChampionId, patch);
        }
      }
    } catch (err) {
      this.warnThrottled('champselect', 'champselect', 'champ select poll failed', err);
    }
  }

  // --- pipeline --------------------------------------------------------------

  /**
   * Game-session state (store / phase / round). Deliberately NOT rebuilt when
   * settings change: restarting the poller must not throw away the round
   * estimate or the current phase mid-game.
   */
  private buildSession(): void {
    const store = new GameStateStore();
    const phase = new PhaseStateMachine(this.clock);
    const roundTracker = new RoundTracker(this.clock);

    store.on(
      'change',
      ({ current, previous }: { current: GameState; previous: GameState | null }) => {
        this.onGameStateChange(current, previous);
      },
    );
    phase.on('phaseChange', (change: PhaseChange) => {
      this.onPhaseChange(change);
    });
    // The phase machine owns income detection now; the round tracker consumes the
    // very same edge instead of re-deriving it from an exact gold delta (v0.1 bug).
    phase.on('income', (edge: IncomeEdge) => {
      this.onIncome(edge);
    });

    this.store = store;
    this.phase = phase;
    this.roundTracker = roundTracker;
    this.pickTracker = new PickTracker(this.clock);
  }

  private buildPoller(): void {
    const settings = this.deps.settings.get();
    const poller = new LiveClientPoller({
      baseUrl: settings.liveClientBaseUrl,
      intervalMs: settings.pollIntervalMs,
      clock: this.clock,
    });
    poller.on('data', (raw: RawAllGameData) => {
      this.onPollerData(raw);
    });
    poller.on('status', (status: LiveClientStatus) => {
      this.onPollerStatus(status);
    });
    poller.on('error', (error: LiveClientError) => {
      this.onPollerError(error);
    });
    this.poller = poller;
    try {
      poller.start();
      this.logger.info('poller', 'polling started', {
        baseUrl: settings.liveClientBaseUrl,
        intervalMs: settings.pollIntervalMs,
      });
    } catch (err) {
      this.logger.error('poller', 'poller failed to start', err);
    }
  }

  private teardownPoller(): void {
    const poller = this.poller;
    this.poller = null;
    if (poller === null) return;
    try {
      poller.stop();
    } catch (err) {
      this.logger.warn('poller', 'poller stop failed', err);
    }
    try {
      poller.removeAllListeners();
    } catch (err) {
      this.logger.warn('poller', 'removeAllListeners failed', err);
    }
  }

  private onPollerStatus(status: LiveClientStatus): void {
    const previous = this.liveStatus;
    this.liveStatus = status;
    this.logger.info('poller', `live status ${previous} -> ${status}`);
    if (status === 'live') {
      // A flapped poll came back: the game never actually ended.
      if (this.gameOverTimer !== null) {
        clearTimeout(this.gameOverTimer);
        this.gameOverTimer = null;
        this.logger.info('session', 'live restored — pending game-over reset cancelled');
      }
      this.startOcrLoop('live');
    } else {
      this.endRecording();
      this.stopOcrLoop(`live status ${status}`);
      if (previous === 'live' && this.gameOverTimer === null) {
        this.gameOverTimer = setTimeout(() => {
          this.gameOverTimer = null;
          this.onGameOver();
        }, 20_000);
        this.gameOverTimer.unref?.();
      }
    }
    this.publish();
  }

  /**
   * Sustained loss of the Live Client API => the game really ended. Drop every
   * per-game estimate. Without this, game 2 in one app session starts at game
   * 1's final round (the round tracker has no other way back down) and the duo
   * of the previous lobby could be mis-excluded from the next one's enemies.
   */
  private onGameOver(): void {
    this.logger.info('session', 'game over — resetting per-game state');
    // A still-published probe-corroborated offer at game end was acted on —
    // flush it BEFORE the round tracker resets, or the record gets stamped
    // with the post-reset fallback round instead of the actual final round.
    // (The recorder is already closed by now, so this record is log-only.)
    if (this.offer !== null && this.probeSawOffer) this.recordPick(this.offer);
    try {
      this.roundTracker?.reset();
      this.phase?.reset();
    } catch (err) {
      this.logger.warn('session', 'session reset failed', err);
    }
    try {
      this.pickTracker?.reset();
    } catch (err) {
      this.logger.warn('session', 'pick tracker reset failed', err);
    }
    this.appendedResolvedSeqs.clear();
    this.lastTrayReadAt = Number.NEGATIVE_INFINITY;
    this.lastTrayOwnedKey = '';
    this.duoChampionId = null;
    this.lastChampSelectSelfId = null;
    this.champTiers = null;
    this.lastGs = null;
    this.offer = null;
    this.rankedOptions = null;
    this.intel = null;
    this.goldPlan = null;
    this.lastBannerScanAt = Number.NEGATIVE_INFINITY;
    this.probeMisses = 0;
    this.probeSawOffer = false;
    this.lastFullScanAt = Number.NEGATIVE_INFINITY;
    this.lastProbeFrame = null;
    this.lastProbeFrameAt = Number.NEGATIVE_INFINITY;
    this.publish();
  }

  private onPollerError(error: LiveClientError): void {
    const at = this.clock.now();
    this.pollerErrors.push({ at, code: error.code, message: error.message });
    if (this.pollerErrors.length > MAX_POLLER_ERRORS) {
      this.pollerErrors = this.pollerErrors.slice(-MAX_POLLER_ERRORS);
    }
    // A closed game fails every 3s forever: log the first of each streak loudly,
    // the rest at debug on a throttle, so the log stays readable and bounded.
    if (error.code !== this.lastPollerErrorCode) {
      this.lastPollerErrorCode = error.code;
      this.lastWarnAt.set('poller-error', at);
      this.logger.warn('poller', `poll failed: ${error.code}`, { message: error.message });
      return;
    }
    const lastAt = this.lastWarnAt.get('poller-error') ?? Number.NEGATIVE_INFINITY;
    if (at - lastAt >= WARN_THROTTLE_MS) {
      this.lastWarnAt.set('poller-error', at);
      this.logger.debug('poller', `poll still failing: ${error.code}`, { message: error.message });
    }
  }

  private onPollerData(raw: RawAllGameData): void {
    this.lastPollerErrorCode = null;

    // The poller emits every payload it parses, including non-Arena games it has
    // already flagged as 'wrong-mode'. Only real Arena data may enter the pipeline.
    const gameMode = raw.gameData.gameMode;
    const isArena = gameMode === ARENA_GAME_MODE;
    if (!isArena) {
      if (this.lastIgnoredMode !== gameMode) {
        this.lastIgnoredMode = gameMode;
        this.logger.info('poller', 'ignoring non-Arena payload', { gameMode });
      }
    } else {
      if (this.lastIgnoredMode !== null) this.lastIgnoredMode = null;
      this.counters.polls += 1;
      try {
        const gs = normalizeAllGameData(raw, this.catalogs, this.clock.now());
        this.store?.update(gs);
        // Raw per-poll feed, deliberately NOT the store's gated change event:
        // a shard claim moves only championStats, which meaningfulDiff must
        // keep ignoring (float jitter) — the tracker diffs its own history.
        if (this.pickTracker?.observeGameState(gs) === true) {
          this.appendLatestPickEvent();
          if (this.lastGs) {
            this.runEngine(this.lastGs);
            this.publish();
          }
        }
      } catch (err) {
        this.warnThrottled('normalize', 'poller', 'normalize failed — tick dropped', err);
      }
    }

    try {
      // timer-driven SHOP->COMBAT must fire even when no meaningful diff occurs
      this.phase?.tick();
    } catch (err) {
      this.warnThrottled('phase-tick', 'phase', 'phase tick failed', err);
    }

    if (isArena) this.maybeRecord(raw);
  }

  // --- Session recording -----------------------------------------------------

  private recordingsRoot(): string {
    return (
      this.deps.settings.get().recordingsDir ??
      join(app.getPath('documents'), 'ArenaBrain', 'recordings')
    );
  }

  private maybeRecord(raw: RawAllGameData): void {
    try {
      if (!this.deps.settings.get().recordingEnabled || this.liveStatus !== 'live') return;
      if (this.recorder === null) {
        const rootDir = this.recordingsRoot();
        // Late-binding closure: the recorder usually exists before the OCR
        // engine (first live tick vs first probe tick), so every capture
        // decides at call time whether a fresh probe frame is available.
        this.recorder = new SessionRecorder({
          rootDir,
          clock: this.clock,
          captureFn: () => this.recorderCapture(),
        });
        this.logger.info('recorder', 'recording session started', { rootDir });
      }
      const rawGold = raw.activePlayer?.currentGold;
      const gold = typeof rawGold === 'number' && Number.isFinite(rawGold) ? rawGold : undefined;
      this.recorder.onTick(raw, { gold, phase: this.phase?.phase ?? 'UNKNOWN' });
    } catch (err) {
      this.warnThrottled('record', 'recorder', 'recording tick failed', err);
    }
  }

  /**
   * Recorder screenshots reuse the probe loop's frame when it is fresh — the
   * recorder used to run its OWN full-monitor capture stream every 900ms
   * during SHOP, racing the scanner for the same native capture path.
   */
  private recorderCapture(): Promise<Buffer> {
    const frame = this.lastProbeFrame;
    const native = this.ocrNative;
    if (
      frame !== null &&
      native !== null &&
      this.clock.now() - this.lastProbeFrameAt <= RECORDER_FRAME_MAX_AGE_MS
    ) {
      return native.rawFrameToPng(frame);
    }
    return realCapture();
  }

  private endRecording(): void {
    if (this.recorder === null) return;
    try {
      this.recorder.end();
      this.logger.info('recorder', 'recording session ended');
    } catch (err) {
      this.logger.warn('recorder', 'ending the recording session failed', err);
    }
    this.recorder = null;
  }

  // --- game state ------------------------------------------------------------

  private onGameStateChange(current: GameState, previous: GameState | null): void {
    this.lastGs = current;

    try {
      this.phase?.observe(current, previous);
      this.phase?.tick();
    } catch (err) {
      this.warnThrottled('phase-observe', 'phase', 'phase observe failed', err);
    }

    this.prefetchStats(current);
    this.runEngine(current);
    this.publish();
  }

  private onIncome(edge: IncomeEdge): void {
    try {
      this.roundTracker?.observeGoldIncome(edge.amount);
      this.logger.info('phase', 'gold income edge', {
        amount: edge.amount,
        windowSum: edge.windowSum,
        ticks: edge.ticks,
        round: this.roundTracker?.estimate.round ?? null,
      });
    } catch (err) {
      this.logger.warn('phase', 'income edge handling failed', err);
    }
  }

  private onPhaseChange(change: PhaseChange): void {
    this.logger.info('phase', `phase -> ${change.phase}`, {
      cause: change.cause,
      round: this.roundTracker?.estimate.round ?? null,
      liveStatus: this.liveStatus,
    });
    try {
      if (change.phase === 'SHOP') {
        this.roundTracker?.observeShopEntered();
      } else if (this.offer !== null && !this.probeSawOffer) {
        // Probe-corroborated offers are cleared by probe-miss hysteresis, which
        // tracks the real shop UI instead of the 45s phase timeout. An offer
        // only the fallback scan ever saw keeps the old phase-exit clearing —
        // without probe sight there is no better close signal.
        this.clearOffer(`phase -> ${change.phase} (offer never probe-corroborated)`);
      }
    } catch (err) {
      this.logger.warn('phase', 'phase change handling failed', err);
    }
    // The probe loop runs at a fixed cadence across phases (it is what DETECTS
    // the shop) — no per-phase re-arming, which is also what used to push a
    // nearly-due scan out by a full extra delay on every phase flip.
    this.publish();
  }

  private prefetchStats(gs: GameState): void {
    const championId = gs.me?.championId;
    const patch = this.catalogs?.patch;
    if (championId === undefined || patch === undefined || this.statsProvider === null) return;
    if (this.statsChampionId === championId && (this.priors !== null || this.statsInflight)) return;
    this.statsChampionId = championId;
    this.statsInflight = true;
    this.refreshChampTiers(championId);
    Promise.resolve(this.statsProvider.getPriors(championId, patch))
      .then((priors: ChampionStatPriors | null) => {
        this.priors = priors ?? null;
        this.logger.info('stats', 'priors resolved', {
          championId,
          patch,
          source: priors?.source ?? 'none',
        });
        if (this.lastGs) this.runEngine(this.lastGs);
        this.publish();
      })
      .catch((err: unknown) => {
        this.priors = null;
        this.logger.warn('stats', `priors lookup failed for champion ${championId}`, err);
      })
      .finally(() => {
        this.statsInflight = false;
      });
  }

  private engineContext(gs: GameState): EngineContext | null {
    if (!this.catalogs) return null;
    const estimate = (this.roundTracker?.estimate as RoundEstimate | undefined) ?? FALLBACK_ROUND;
    const champProfile =
      gs.me?.championId !== undefined
        ? this.catalogs.champions.find((c) => c.championId === gs.me?.championId)
        : undefined;
    return {
      intel: this.intel,
      me: gs.me,
      myStats: gs.activePlayer?.championStats,
      priors: this.priors,
      catalogs: this.catalogs,
      round: estimate.round,
      gold: gs.activePlayer?.currentGold ?? 0,
      roster: deriveRoster(gs, this.duoChampionId ?? undefined),
      ...(champProfile !== undefined ? { champProfile } : {}),
      ...(this.augmentTiers !== null ? { augmentTiers: this.augmentTiers } : {}),
      ...(this.champTiers !== null ? { champTiers: this.champTiers } : {}),
      ...(() => {
        const pickHistory = this.pickTracker?.history;
        return pickHistory !== undefined && pickHistory.picks.length > 0 ? { pickHistory } : {};
      })(),
    };
  }

  private runEngine(gs: GameState): void {
    try {
      this.intel = this.catalogs
        ? (computeEnemyIntel(gs, this.catalogs, this.duoChampionId ?? undefined) as EnemyIntel)
        : null;
    } catch (err) {
      this.intel = null;
      this.warnThrottled('intel', 'engine', 'computeEnemyIntel failed', err);
    }
    const ctx = this.engineContext(gs);
    if (!ctx) {
      this.goldPlan = null;
      this.rankedOptions = null;
      this.buildHint = null;
      return;
    }
    try {
      this.goldPlan = buildGoldPlan(ctx) as GoldPlanVm;
    } catch (err) {
      this.goldPlan = null;
      this.warnThrottled('gold-plan', 'engine', 'buildGoldPlan failed', err);
    }
    try {
      this.buildHint = computeBuildHint(ctx) as string | null;
    } catch (err) {
      this.buildHint = null;
      this.warnThrottled('build-hint', 'engine', 'buildHint failed', err);
    }
    if (this.offer) {
      try {
        this.rankedOptions = scoreOffer(this.offer, ctx) as RankedOption[];
      } catch (err) {
        this.rankedOptions = null;
        this.warnThrottled('score-offer', 'engine', 'scoreOffer failed', err);
      }
    }
  }

  // --- publishing ------------------------------------------------------------

  private publish(): void {
    let vm: OverlayViewModel;
    try {
      vm = buildViewModel({
        liveStatus: this.liveStatus,
        statsSource: this.priors?.source ?? 'none',
        ocrStatus: this.ocrStatus,
        patch: this.catalogs?.patch,
        phase: this.phase?.phase ?? 'UNKNOWN',
        round: (this.roundTracker?.estimate as RoundEstimate | undefined) ?? FALLBACK_ROUND,
        gs: this.lastGs,
        intel: this.intel,
        offer: this.offer,
        rankedOptions: this.rankedOptions,
        buildHint: this.buildHint,
        goldPlan: this.goldPlan,
        toasts: this.toasts,
        now: this.clock.now(),
      });
    } catch (err) {
      this.warnThrottled('build-vm', 'vm', 'buildViewModel failed — nothing published', err);
      return;
    }

    // Cached so a renderer that finishes loading after this push still gets it.
    this.lastVm = vm;

    if (process.env['ARENA_DEBUG']) {
      console.log(
        `[vm] live=${vm.status.liveClient} phase=${vm.phase} round=${vm.round.estimate ?? '?'} ` +
          `gold=${vm.me?.gold ?? '-'} advice=${vm.goldPlan?.primary.title ?? '-'}`,
      );
    }

    this.sendVm(vm);
  }

  private sendVm(vm: OverlayViewModel): void {
    let delivered = false;
    for (const win of [this.deps.overlayWindow, this.deps.controlWindow]) {
      if (this.sendVmTo(win, vm)) delivered = true;
    }
    if (delivered) this.counters.vmPushes += 1;
    try {
      this.companion?.pushVm(vm);
    } catch (err) {
      this.warnThrottled('companion-push', 'companion', 'pushVm failed', err);
    }
  }

  private sendVmTo(win: BrowserWindow, vm: OverlayViewModel): boolean {
    try {
      if (win.isDestroyed()) return false;
      win.webContents.send(IPC.vmUpdate, vm);
      return true;
    } catch (err) {
      this.warnThrottled('send-vm', 'vm', 'sending the view-model to a window failed', err);
      return false;
    }
  }

  /**
   * A renderer that is still loading silently drops IPC sends — v0.1 lost every
   * early publish that way and the overlay could sit empty until something moved.
   */
  private attachWindowHooks(): void {
    for (const win of [this.deps.overlayWindow, this.deps.controlWindow]) {
      try {
        if (win.isDestroyed()) continue;
        win.webContents.on('did-finish-load', () => {
          this.logger.info('vm', 'renderer finished loading — republishing');
          const cached = this.lastVm;
          if (cached === null) this.publish();
          else this.sendVmTo(win, cached);
        });
      } catch (err) {
        this.logger.warn('vm', 'could not attach did-finish-load hook', err);
      }
    }
  }

  private startHeartbeat(): void {
    if (this.heartbeat !== null) return;
    this.heartbeat = setInterval(() => {
      this.publish();
    }, HEARTBEAT_MS);
    this.heartbeat.unref?.();
  }

  private stopHeartbeat(): void {
    if (this.heartbeat === null) return;
    clearInterval(this.heartbeat);
    this.heartbeat = null;
  }

  private pushToast(message: string): void {
    if (this.toasts.includes(message)) return;
    this.toasts.push(message);
    if (this.toasts.length > MAX_TOASTS) this.toasts = this.toasts.slice(-MAX_TOASTS);
  }

  private warnThrottled(key: string, scope: string, msg: string, err: unknown): void {
    const now = this.clock.now();
    const last = this.lastWarnAt.get(key);
    if (last !== undefined && now - last < WARN_THROTTLE_MS) return;
    this.lastWarnAt.set(key, now);
    this.logger.warn(scope, msg, err);
  }

  // --- OCR -----------------------------------------------------------------

  private ocrEnabled(): boolean {
    return this.deps.settings.get().ocrEnabled;
  }

  private async ensureOcrEngine(): Promise<boolean> {
    if (this.scanner !== null) return true;
    if (this.ocrInitFailed || this.ocrKilled) return false;
    if (!this.ocrEnabled()) return false;
    if (!this.catalogs) {
      // catalogs load asynchronously; stay degraded and retry on the next tick
      if (this.ocrStatus !== 'degraded') {
        this.ocrStatus = 'degraded';
        this.logger.warn('ocr', 'no catalogs yet — OCR has nothing to match against');
        this.publish();
      }
      return false;
    }
    try {
      const native = await import('@arena-brain/ocr/native');
      const tessdataDir = join(this.deps.appPaths.resourcesRoot, 'tessdata');
      const langPath = existsSync(tessdataDir) ? tessdataDir : undefined;
      // asar cannot be read by the tesseract worker/wasm loader: point it at the
      // unpacked copies or it silently falls back to the CDN and fails offline.
      const unpacked = app.isPackaged
        ? join(process.resourcesPath, 'app.asar.unpacked', 'node_modules')
        : null;
      const workerPath =
        unpacked === null
          ? undefined
          : join(unpacked, 'tesseract.js', 'src', 'worker-script', 'node', 'index.js');
      const corePath = unpacked === null ? undefined : join(unpacked, 'tesseract.js-core');

      const ocr = await native.TesseractOcrEngine.create({
        cachePath: join(this.deps.appPaths.userData, 'tessdata-cache'),
        ...(langPath !== undefined ? { langPath } : {}),
        ...(workerPath !== undefined ? { workerPath } : {}),
        ...(corePath !== undefined ? { corePath } : {}),
      });
      // create() spans seconds on a cold start (traineddata + 3 worker spawns);
      // a kill switch or OCR-disable that fired mid-await must win — installing
      // the engine anyway would overwrite ocrStatus 'off' and leak the workers.
      if (this.ocrKilled || !this.ocrEnabled()) {
        this.logger.info('ocr', 'engine init discarded — OCR was disabled during startup');
        void ocr.dispose().catch((err: unknown) => {
          this.logger.warn('ocr', 'discarding mid-init engine failed', err);
        });
        return false;
      }
      const capture = new native.NodeScreenshotsCaptureSource();
      this.ocrEngine = ocr;
      this.captureSource = capture;
      this.ocrNative = native;
      // The shipped data/regions/16x9.json is the editable calibration source;
      // merging PER KEY over the built-in preset means a stale disk file that
      // predates a region (e.g. the probe rects) cannot silently starve it.
      const presetPath = join(this.deps.appPaths.resourcesRoot, 'data', 'regions', '16x9.json');
      const diskPreset = loadRegionPreset(presetPath);
      this.regionPreset =
        diskPreset === null
          ? DEFAULT_16X9_PRESET
          : {
              ...DEFAULT_16X9_PRESET,
              ...diskPreset,
              regions: { ...DEFAULT_16X9_PRESET.regions, ...diskPreset.regions },
            };
      this.logger.info('ocr', 'region preset resolved', {
        source: diskPreset === null ? 'built-in DEFAULT_16X9_PRESET' : presetPath,
        keys: Object.keys(this.regionPreset.regions),
      });
      this.scanner = new native.OfferScanner({
        capture,
        ocr,
        clock: this.clock,
        augmentDict: this.catalogs.augments.map((a) => ({
          id: a.id,
          name: a.name,
          searchName: a.searchName,
        })),
        itemDict: this.catalogs.items.map((i) => ({
          id: i.id,
          name: i.name,
          searchName: i.searchName,
        })),
        // Stat Anvil shards are not in any Riot catalog — see types/shards.ts.
        shardDict: STAT_SHARDS.map((s) => ({
          id: s.id,
          name: s.name,
          searchName: s.searchName,
        })),
        preset: this.regionPreset,
      });
      if (this.ocrStatus === 'off' || this.ocrStatus === 'degraded') this.ocrStatus = 'idle';
      this.logger.info('ocr', 'engine initialised', {
        packaged: app.isPackaged,
        langPath: langPath ?? null,
        workerPath: workerPath ?? null,
        corePath: corePath ?? null,
        augments: this.catalogs.augments.length,
        items: this.catalogs.items.length,
      });
      return true;
    } catch (err) {
      // A missing/incompatible native binary degrades OCR only — never a crash.
      this.ocrStatus = 'degraded';
      this.ocrInitFailed = true;
      this.logger.error('ocr', 'engine init failed — OCR disabled for this session', err);
      this.pushToast('OCR unavailable — see Diagnostics');
      this.publish();
      return false;
    }
  }

  /**
   * Self-rescheduling probe loop. It runs whenever the Live Client is live, NOT
   * only in SHOP: discovering the shop is exactly what the probe is for.
   */
  private startOcrLoop(reason: string): void {
    if (this.ocrLoopRunning || this.ocrKilled) return;
    if (!this.ocrEnabled()) {
      this.ocrStatus = 'off';
      return;
    }
    if (this.liveStatus !== 'live') return;
    if (this.ocrStatus === 'off') this.ocrStatus = 'idle';
    this.ocrLoopRunning = true;
    this.logger.info('ocr', 'probe loop started', {
      reason,
      phase: this.phase?.phase ?? 'UNKNOWN',
    });
    void this.probeTick('auto');
  }

  private stopOcrLoop(reason: string): void {
    if (this.ocrTimer !== null) {
      clearTimeout(this.ocrTimer);
      this.ocrTimer = null;
    }
    if (!this.ocrLoopRunning) return;
    this.ocrLoopRunning = false;
    this.logger.info('ocr', 'probe loop stopped', { reason });
  }

  private scheduleProbe(delayMs = PROBE_INTERVAL_MS): void {
    if (!this.ocrLoopRunning) return;
    if (this.ocrTimer !== null) clearTimeout(this.ocrTimer);
    this.ocrTimer = setTimeout(() => {
      this.ocrTimer = null;
      void this.probeTick('auto');
    }, delayMs);
    this.ocrTimer.unref?.();
  }

  /**
   * One probe tick: ONE full-frame grab, ~1ms of pixel math, and OCR only when
   * the offer UI is actually on screen. The frame is shared by the probe, the
   * offer scan, the round banner, and the session recorder.
   */
  private async probeTick(mode: 'augment' | 'item' | 'auto'): Promise<void> {
    if (this.scanBusy) {
      // a hotkey scan overlapped the loop; the in-flight tick re-arms the timer
      this.scheduleProbe();
      return;
    }
    if (this.ocrKilled) {
      this.stopOcrLoop('kill switch');
      return;
    }
    if (this.liveStatus !== 'live' || !this.ocrEnabled()) {
      this.logger.debug('ocr', 'probe skipped', {
        liveStatus: this.liveStatus,
        ocrEnabled: this.ocrEnabled(),
      });
      this.stopOcrLoop(this.liveStatus === 'live' ? 'ocr disabled' : 'not live');
      return;
    }

    this.scanBusy = true;
    try {
      const ready = await this.ensureOcrEngine();
      const scanner = this.scanner;
      const capture = this.captureSource;
      if (!ready || scanner === null || capture === null) return;
      // League runs fullscreen-borderless: the primary display bounds are the game window.
      const display = screen.getPrimaryDisplay().bounds;
      const bounds = { x: display.x, y: display.y, width: display.width, height: display.height };

      const frame = await capture.captureFrame(bounds);
      const now = this.clock.now();
      this.lastProbeFrame = frame;
      this.lastProbeFrameAt = now;

      const probe = probeOffer(frame, this.regionPreset);
      if (probe.visible) {
        this.probeMisses = 0;
        if (this.offer !== null) this.probeSawOffer = true;
        try {
          // Seeing the offer UI IS the shop. Re-stamping the evidence every
          // probe tick also keeps shopEnteredAt fresh, so the 45s SHOP timeout
          // cannot fire (and nuke the panel) while the shop is actually open.
          this.phase?.ocrShopEvidence();
        } catch (err) {
          this.logger.warn('ocr', 'applying probe shop evidence failed', err);
        }
        // Rescan every probe tick while any slot is still unmatched (reveal
        // animation, momentary occlusion) — the panel should converge to 3/3
        // in a few hundred ms, not wait out the reroll cadence.
        const incomplete =
          this.offer !== null && this.offer.slots.some((s) => s.matchedId === undefined);
        if (
          this.offer === null ||
          incomplete ||
          now - this.lastFullScanAt >= RESCAN_WHILE_VISIBLE_MS
        ) {
          await this.runFullScan(scanner, frame, mode, now, true);
        }
      } else if (this.offer !== null && this.probeSawOffer) {
        this.probeMisses += 1;
        if (this.probeMisses >= PROBE_CLEAR_MISSES) {
          // The offer UI stayed gone for 3 probe ticks: the player acted on
          // it (or the shop closed under them). This is the ONLY clear path
          // that records a pick — phase-exit and teardown clears never do.
          this.recordPick(this.offer);
          this.clearOffer('probe lost the offer UI');
        }
      } else {
        this.probeMisses = 0;
        // Probe blind spot (unseen card variant, odd resolution) while the
        // phase machine still believes SHOP: degrade to a slow full-scan
        // cadence rather than going blind.
        if (this.phase?.phase === 'SHOP' && now - this.lastFullScanAt >= FALLBACK_SCAN_MS) {
          await this.runFullScan(scanner, frame, mode, now, false);
        }
      }

      await this.maybeScanBanner(scanner, frame);
      await this.maybeReadTray(frame);
    } catch (err) {
      this.ocrStatus = 'degraded';
      this.warnThrottled('scan', 'ocr', 'probe tick failed', err);
      this.publish();
    } finally {
      this.scanBusy = false;
      if (this.ocrInitFailed || this.ocrKilled) this.stopOcrLoop('ocr unavailable');
      else this.scheduleProbe();
    }
  }

  private async runFullScan(
    scanner: OfferScanner,
    frame: RawFrame,
    mode: 'augment' | 'item' | 'auto',
    now: number,
    probeVisible: boolean,
  ): Promise<void> {
    this.counters.scans += 1;
    this.lastFullScanAt = now;
    const detected = (await scanner.scanFrame(frame, mode)) as DetectedOffer | null;
    this.onScanResult(detected, probeVisible);
  }

  private clearOffer(reason: string): void {
    this.probeMisses = 0;
    this.probeSawOffer = false;
    if (this.offer === null) return;
    this.logger.info('ocr', 'offer cleared', { reason });
    this.offer = null;
    this.rankedOptions = null;
    this.publish();
  }

  /**
   * The player acted on this offer. Records it into the pick tracker (round
   * stamp + what the engine had recommended) and mirrors the record into the
   * session JSONL for offline analysis.
   */
  private recordPick(offer: DetectedOffer): void {
    const tracker = this.pickTracker;
    if (tracker === null) return;
    try {
      const estimate = (this.roundTracker?.estimate as RoundEstimate | undefined) ?? FALLBACK_ROUND;
      // RankedOption carries no catalog id — join the engine's #1 back to the
      // offer slot it referred to.
      const top = this.rankedOptions?.[0];
      const topSlot = top !== undefined ? offer.slots.find((s) => s.slot === top.slot) : undefined;
      const engineTop =
        topSlot?.matchedId !== undefined
          ? { id: topSlot.matchedId, name: topSlot.matchedName ?? topSlot.rawText }
          : undefined;
      const changed = tracker.observeOfferCleared(offer, {
        trusted: true,
        round: estimate.round,
        roundConfidence: estimate.confidence,
        ...(engineTop !== undefined ? { engineTop } : {}),
      });
      if (!changed) return;
      const record = tracker.history.picks[tracker.history.picks.length - 1];
      if (record !== undefined) {
        this.logger.info('picks', 'pick recorded', {
          seq: record.seq,
          kind: record.kind,
          round: record.round,
          candidates: record.candidates.map((c) => c.name),
          resolvedVia: record.resolvedVia,
          resolved: record.resolvedName ?? null,
        });
        const event: PickReplayEvent = {
          record,
          rawTexts: record.rawTexts ?? offer.slots.map((s) => s.rawText),
        };
        this.recorder?.appendEvent('/arenabrain/pick', event);
        if (record.resolvedVia !== 'unresolved') this.appendedResolvedSeqs.add(record.seq);
      }
    } catch (err) {
      this.warnThrottled('pick-record', 'picks', 'recording the pick failed', err);
    }
  }

  /**
   * A later signal (inventory tick, elimination, tray) resolved earlier
   * records: mirror each newly-resolved record into the session JSONL once
   * (consumers take the latest event per seq).
   */
  private appendLatestPickEvent(): void {
    const tracker = this.pickTracker;
    if (tracker === null) return;
    // Tombstones first: a reappearing-offer merge retracted a false clear the
    // JSONL may already carry — without this, offline consumers double-count.
    for (const removed of tracker.drainRemoved()) {
      this.recorder?.appendEvent('/arenabrain/pick', {
        record: removed,
        rawTexts: removed.rawTexts ?? [],
        removed: true,
      } satisfies PickReplayEvent);
    }
    for (const record of tracker.history.picks) {
      if (record.resolvedVia === 'unresolved') continue;
      if (this.appendedResolvedSeqs.has(record.seq)) continue;
      this.appendedResolvedSeqs.add(record.seq);
      this.logger.info('picks', 'pick resolved', {
        seq: record.seq,
        kind: record.kind,
        round: record.round,
        resolved: record.resolvedName ?? null,
        via: record.resolvedVia,
        certainty: record.certainty,
        tookEngineTop:
          record.engineTopId !== undefined && record.resolvedId !== undefined
            ? record.engineTopId === record.resolvedId
            : null,
      });
      this.recorder?.appendEvent('/arenabrain/pick', {
        record,
        rawTexts: record.rawTexts ?? [],
      } satisfies PickReplayEvent);
    }
  }

  /**
   * Read the HUD "ROUND N" banner from the probe's frame — the authoritative
   * round source (income inference proved unreliable against real recordings;
   * see RoundTracker). Throttled to one extra OCR call at most every 8s; adds
   * NO extra screen grab.
   */
  private async maybeScanBanner(scanner: OfferScanner, frame: RawFrame): Promise<void> {
    const now = this.clock.now();
    if (now - this.lastBannerScanAt < 8_000) return;
    this.lastBannerScanAt = now;
    try {
      const round = (await scanner.scanRoundBannerFrame(frame)) as number | null;
      if (round === null) return;
      const before = this.roundTracker?.estimate.round ?? null;
      this.roundTracker?.observeBanner(round);
      if (before !== round) {
        this.logger.info('ocr', 'round banner read', { round, previousEstimate: before });
        if (this.lastGs) this.runEngine(this.lastGs);
        this.publish();
      }
    } catch (err) {
      this.warnThrottled('banner', 'ocr', 'round banner scan failed', err);
    }
  }

  /**
   * Hash the HUD augment tray against the precomputed asset hashes — the
   * authoritative "you own these augments" signal (visible ALL game, not just
   * in shop). Uses the probe's frame: zero extra capture. Silent no-op until
   * both the hash index and the augmentTray preset region exist.
   */
  private async maybeReadTray(frame: RawFrame): Promise<void> {
    const native = this.ocrNative;
    const hashes = this.trayHashes;
    if (native === null || hashes === null) return;
    const now = this.clock.now();
    if (now - this.lastTrayReadAt < 2_000) return;
    this.lastTrayReadAt = now;
    try {
      const read = await native.readTray(frame, this.regionPreset, hashes);
      if (read === null || read.ownedGroups.length === 0) return;
      const key = read.ownedGroups
        .map((g) => [...g].sort((a, b) => a - b).join('+'))
        .sort()
        .join(',');
      if (key !== this.lastTrayOwnedKey) {
        this.lastTrayOwnedKey = key;
        this.logger.info('picks', 'tray read', {
          groups: read.ownedGroups,
          cells: read.cells.map((c) => ({ cell: c.cell, ids: c.ids, d: c.distance })),
        });
      }
      if (this.pickTracker?.observeTray(read.ownedGroups) === true) {
        this.appendLatestPickEvent();
        if (this.lastGs) {
          this.runEngine(this.lastGs);
          this.publish();
        }
      }
    } catch (err) {
      this.warnThrottled('tray', 'picks', 'tray read failed', err);
    }
  }

  private onScanResult(detected: DetectedOffer | null, probeVisible: boolean): void {
    const matched =
      detected === null ? 0 : detected.slots.filter((slot) => slot.matchedId !== undefined).length;

    if (detected === null || matched < OCR_MIN_MATCHED_SLOTS) {
      if (this.ocrStatus === 'degraded') this.ocrStatus = 'idle';
      return;
    }

    this.counters.scanHits += 1;
    this.lastScanHitAt = this.clock.now();
    this.ocrStatus = 'ok';

    try {
      // Seeing an offer IS the shop. This is the signal the gold heuristic misses.
      this.phase?.ocrShopEvidence();
      if (detected.kind === 'augment') this.roundTracker?.observeAugmentOffer();
    } catch (err) {
      this.logger.warn('ocr', 'applying shop evidence failed', err);
    }

    // Strong frames publish IMMEDIATELY (see OFFER_INSTANT_TWO_SLOT_SCORE);
    // weaker ones still wait for a stable repeat — one shaky frame is a coin flip.
    const scores = detected.slots
      .filter((slot) => slot.matchedId !== undefined)
      .map((slot) => slot.confidence);
    const instant =
      matched === 3 ||
      (matched === 2 && scores.every((s) => s >= OFFER_INSTANT_TWO_SLOT_SCORE));
    if (!instant && detected.frames < OFFER_MIN_FRAMES) return;

    const previousKey = this.offerKey(this.offer);
    this.offer = detected;
    if (probeVisible) this.probeSawOffer = true;
    const key = this.offerKey(detected);
    if (key !== previousKey) {
      try {
        // Elimination evidence: whatever is offered NOW cannot have been
        // picked earlier. Resolutions surface via the engine re-run below.
        if (this.pickTracker?.observeOfferPublished(detected, this.lastGs) === true) {
          this.appendLatestPickEvent();
        }
      } catch (err) {
        this.warnThrottled('pick-publish', 'picks', 'observeOfferPublished failed', err);
      }
      this.logger.info('ocr', 'offer detected', {
        kind: detected.kind,
        frames: detected.frames,
        matched,
        instant,
        scores: scores.map((s) => Number(s.toFixed(3))),
        names: detected.slots.map((slot) => slot.matchedName ?? slot.rawText),
      });
    }
    if (this.lastGs) this.runEngine(this.lastGs);
    this.publish();
  }

  private offerKey(offer: DetectedOffer | null): string | null {
    if (offer === null) return null;
    return `${offer.kind}:${offer.slots.map((slot) => slot.matchedId ?? -1).join(',')}`;
  }

  private disposeOcr(): void {
    const engine = this.ocrEngine;
    const capture = this.captureSource;
    this.ocrEngine = null;
    this.captureSource = null;
    this.scanner = null;
    this.ocrNative = null;
    this.lastProbeFrame = null;
    this.lastProbeFrameAt = Number.NEGATIVE_INFINITY;
    // Without the probe loop nothing else will ever clear a published offer
    // (phase-exit clearing is skipped for probe-corroborated offers), so a
    // stale panel would be republished by the heartbeat until game over.
    this.clearOffer('ocr disposed');
    if (engine !== null) {
      void engine.dispose().catch((err: unknown) => {
        this.logger.warn('ocr', 'engine dispose failed', err);
      });
    }
    if (capture !== null) {
      void capture.dispose().catch((err: unknown) => {
        this.logger.warn('ocr', 'capture dispose failed', err);
      });
    }
  }

  // --- companion (phone mode) ------------------------------------------------

  private appVersion(): string | undefined {
    try {
      return app.getVersion();
    } catch {
      return undefined;
    }
  }

  private queueCompanionOp(op: () => Promise<void>): void {
    this.companionOps = this.companionOps.then(op).catch((err: unknown) => {
      this.logger.error('companion', 'companion operation failed', err);
    });
  }

  private applyCompanionSettings(settings: AppSettings): void {
    if (!settings.companionEnabled) {
      this.queueCompanionOp(() => this.stopCompanion('disabled in settings'));
      return;
    }
    const port = settings.companionPort;
    this.queueCompanionOp(async () => {
      if (this.companion !== null) {
        if (this.companionRequestedPort === port) return;
        await this.stopCompanion('port changed');
      }
      await this.startCompanion(port);
    });
  }

  private async startCompanion(port: number): Promise<void> {
    if (this.companion !== null) return;
    const version = this.appVersion();
    const server = new CompanionServer({
      port,
      assetRoot: RENDERER_DIR,
      logger: this.logger,
      ...(version !== undefined ? { version } : {}),
    });
    this.companion = server;
    this.companionRequestedPort = port;
    try {
      const { port: bound } = await server.start();
      const urls = lanUrls(bound);
      this.logger.info('companion', `phone mode started on port ${bound}`, {
        requestedPort: port,
        urls,
        assetRoot: RENDERER_DIR,
        devServer: process.env['ELECTRON_RENDERER_URL'] ?? null,
      });
      if (this.lastVm !== null) server.pushVm(this.lastVm);
    } catch (err) {
      this.companion = null;
      this.companionRequestedPort = null;
      this.logger.error('companion', 'phone mode failed to start', err);
      this.pushToast('Phone mode failed to start — see Diagnostics');
      this.publish();
    }
  }

  private async stopCompanion(reason: string): Promise<void> {
    const server = this.companion;
    this.companion = null;
    this.companionRequestedPort = null;
    if (server === null) return;
    try {
      await server.stop();
      this.logger.info('companion', 'phone mode stopped', { reason });
    } catch (err) {
      this.logger.warn('companion', 'phone mode stop failed', err);
    }
  }

  private companionInfo(): CompanionInfo | null {
    const settings = this.deps.settings.get();
    const server = this.companion;
    if (!settings.companionEnabled && server === null) return null;
    const port = server !== null && server.port > 0 ? server.port : settings.companionPort;
    return {
      enabled: settings.companionEnabled,
      port,
      urls: server !== null && server.port > 0 ? lanUrls(server.port) : [],
      clients: server?.clientCount ?? 0,
    };
  }

  // --- settings hot-reload ---------------------------------------------------

  private applySettingsChange(event: SettingsChangeEvent): void {
    const { next, changed } = event;
    this.logger.info('settings', 'settings changed', { changed });
    try {
      if (changed.includes('liveClientBaseUrl') || changed.includes('pollIntervalMs')) {
        this.logger.info('poller', 'rebuilding poller for settings change', {
          baseUrl: next.liveClientBaseUrl,
          intervalMs: next.pollIntervalMs,
        });
        // game-session state (store/phase/round) deliberately survives this
        this.teardownPoller();
        this.buildPoller();
      }
      if (changed.includes('hotkeys')) {
        this.registerHotkeys();
      }
      if (changed.includes('ocrEnabled')) {
        this.applyOcrEnabled(next.ocrEnabled);
      }
      if (changed.includes('recordingEnabled') && !next.recordingEnabled) {
        // otherwise the open session keeps appending until the game ends
        this.endRecording();
      }
      if (changed.includes('companionEnabled') || changed.includes('companionPort')) {
        this.applyCompanionSettings(next);
      }
    } catch (err) {
      this.logger.error('settings', 'applying a settings change failed', err);
    }
    this.publish();
  }

  private applyOcrEnabled(enabled: boolean): void {
    if (enabled) {
      // an explicit re-enable also clears a previous kill-switch / init failure
      if (this.ocrKilled) this.logger.info('ocr', 'kill switch cleared by settings');
      this.ocrKilled = false;
      this.ocrInitFailed = false;
      this.ocrStatus = 'idle';
      this.startOcrLoop('settings');
      return;
    }
    this.stopOcrLoop('disabled in settings');
    this.disposeOcr();
    this.ocrStatus = 'off';
  }

  // --- Hotkeys + IPC ---------------------------------------------------------

  private registerHotkeys(): void {
    try {
      globalShortcut.unregisterAll();
    } catch (err) {
      this.logger.warn('hotkeys', 'unregisterAll failed', err);
    }
    const hotkeys = this.deps.settings.get().hotkeys;
    this.tryRegister(hotkeys.forceScan, () => {
      this.logger.info('hotkeys', 'force scan');
      try {
        this.phase?.forceShop();
      } catch (err) {
        this.logger.warn('hotkeys', 'forceShop failed', err);
      }
      this.startOcrLoop('hotkey');
      void this.probeTick('auto');
    });
    this.tryRegister(hotkeys.toggleOverlay, () => {
      const win = this.deps.overlayWindow;
      if (win.isDestroyed()) return;
      const visible = win.isVisible();
      this.logger.info('hotkeys', `toggle overlay -> ${visible ? 'hidden' : 'visible'}`);
      if (visible) win.hide();
      else win.showInactive();
    });
    this.tryRegister(hotkeys.killSwitch, () => {
      this.logger.warn('hotkeys', 'kill switch pressed — OCR off, overlay hidden');
      this.ocrKilled = true;
      this.stopOcrLoop('kill switch');
      this.disposeOcr();
      this.ocrStatus = 'off';
      if (!this.deps.overlayWindow.isDestroyed()) this.deps.overlayWindow.hide();
      this.publish();
    });
    this.logger.info('hotkeys', 'hotkeys registered', hotkeys);
  }

  private tryRegister(accelerator: string, handler: () => void): void {
    try {
      const ok = globalShortcut.register(accelerator, handler);
      if (ok === false) {
        this.logger.warn('hotkeys', `accelerator rejected (already taken?): ${accelerator}`);
      }
    } catch (err) {
      this.logger.warn('hotkeys', `invalid accelerator ${accelerator}`, err);
    }
  }

  private registerIpc(): void {
    // idempotent: a restart must not hit "second handler for channel"
    for (const channel of [IPC.replayControl, IPC.diagnosticsGet, IPC.logsTail, IPC.companionInfo]) {
      ipcMain.removeHandler(channel);
    }
    for (const channel of [IPC.interactivitySet, IPC.recordingsOpen, IPC.logsOpen]) {
      ipcMain.removeAllListeners(channel);
    }

    // explicit toggle only — the auto-on-hover trigger is gone (it stole the
    // cursor from League's edge-scroll during the field test)
    ipcMain.on(IPC.interactivitySet, (_event, interactive: boolean) => {
      try {
        const win = this.deps.overlayWindow;
        if (win.isDestroyed()) return;
        win.setIgnoreMouseEvents(!interactive, { forward: true });
        this.logger.debug('ipc', `overlay interactivity -> ${String(interactive)}`);
      } catch (err) {
        this.logger.warn('ipc', 'setIgnoreMouseEvents failed', err);
      }
    });

    ipcMain.handle(IPC.replayControl, async (_event, payload: ReplayControlPayload) => {
      await this.forwardReplayControl(payload);
    });

    ipcMain.on(IPC.recordingsOpen, () => {
      try {
        const root = this.recordingsRoot();
        mkdirSync(root, { recursive: true });
        void shell.openPath(root).then((msg) => {
          if (msg) this.logger.warn('ipc', `openPath(recordings) said: ${msg}`);
        });
      } catch (err) {
        this.logger.warn('ipc', 'opening the recordings folder failed', err);
      }
    });

    ipcMain.handle(IPC.diagnosticsGet, (): DiagnosticsSnapshot => this.diagnostics());

    ipcMain.handle(IPC.logsTail, (_event, lines: unknown): string[] => {
      try {
        return typeof lines === 'number' ? this.logger.tail(lines) : this.logger.tail();
      } catch (err) {
        this.logger.warn('ipc', 'log tail failed', err);
        return [];
      }
    });

    ipcMain.on(IPC.logsOpen, () => {
      try {
        const dir = dirname(this.logger.filePath);
        mkdirSync(dir, { recursive: true });
        void shell.openPath(dir).then((msg) => {
          if (msg) this.logger.warn('ipc', `openPath(logs) said: ${msg}`);
        });
      } catch (err) {
        this.logger.warn('ipc', 'opening the logs folder failed', err);
      }
    });

    ipcMain.handle(IPC.companionInfo, (): CompanionInfo | null => this.companionInfo());
  }

  private diagnostics(): DiagnosticsSnapshot {
    return {
      liveStatus: this.liveStatus,
      phase: this.phase?.phase ?? 'UNKNOWN',
      ocr: this.ocrStatus,
      counters: { ...this.counters },
      lastScanHitAt: this.lastScanHitAt,
      lastPollerErrors: this.pollerErrors.map((e) => ({ ...e })),
      logFile: this.logger.filePath,
      companion: this.companionInfo(),
    };
  }

  private forwardReplayControl(payload: ReplayControlPayload): Promise<void> {
    return new Promise((resolve) => {
      try {
        const base = new URL(this.deps.settings.get().liveClientBaseUrl);
        const isHttps = base.protocol === 'https:';
        const request = isHttps ? httpsRequest : httpRequest;
        const req = request(
          {
            hostname: base.hostname,
            port: base.port || (isHttps ? 443 : 80),
            path: '/__replay/control',
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            // replay server uses the same self-signed cert as the real Live Client API
            ...(isHttps ? { rejectUnauthorized: false } : {}),
          },
          (res) => {
            res.resume();
            resolve();
          },
        );
        req.on('error', (err: unknown) => {
          this.warnThrottled('replay-control', 'ipc', 'replay control request failed', err);
          resolve();
        });
        req.end(JSON.stringify(payload));
      } catch (err) {
        this.logger.warn('ipc', 'replay control could not be sent', err);
        resolve();
      }
    });
  }
}
