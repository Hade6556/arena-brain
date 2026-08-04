import type { OverlayViewModel } from './viewModel.js';
import type { AppSettings } from './settings.js';
import type { RegionFrac } from './offers.js';

/** IPC channel names + payload contracts (main <-> renderers). */

export const IPC = {
  /** main -> overlay renderer, push: full OverlayViewModel each tick/event */
  vmUpdate: 'vm:update',
  settingsGet: 'settings:get',
  settingsSet: 'settings:set',
  /** renderer -> main: mouse entered/left an interactive hover zone */
  interactivitySet: 'interactivity:set',
  calibrationStart: 'calibration:start',
  calibrationFrame: 'calibration:frame',
  calibrationSave: 'calibration:save',
  /** renderer -> main: open the session-recordings folder in the OS file manager */
  recordingsOpen: 'recordings:open',
  /** invoke -> DiagnosticsSnapshot (control panel Diagnostics tab) */
  diagnosticsGet: 'diagnostics:get',
  /** invoke(lines?) -> recent main-process log lines */
  logsTail: 'logs:tail',
  /** renderer -> main: open the logs folder */
  logsOpen: 'logs:open',
  /** invoke -> CompanionInfo | null (phone mode) */
  companionInfo: 'companion:info',
  /**
   * renderer -> main: quit the whole app.
   *
   * The overlay window is frameless/transparent/skipTaskbar, so it can never be
   * closed by the user. Without this (and the tray) ArenaBrain could be left
   * running with no reachable way to stop it, which is what made the Windows
   * installer fail with "ArenaBrain cannot be closed".
   */
  appQuit: 'app:quit',
  /** dev only: control the replay clock */
  replayControl: 'debug:replay',
} as const;

export interface PollerErrorVm {
  at: number;
  code: string;
  message: string;
}

export interface CompanionInfo {
  enabled: boolean;
  port: number;
  /** LAN URLs to open on a phone, e.g. http://192.168.1.23:17878 */
  urls: string[];
  clients: number;
}

export interface DiagnosticsSnapshot {
  liveStatus: 'waiting' | 'wrong-mode' | 'live';
  phase: 'UNKNOWN' | 'SHOP' | 'COMBAT';
  ocr: 'off' | 'idle' | 'ok' | 'degraded';
  counters: { polls: number; vmPushes: number; scans: number; scanHits: number };
  /** clock time of the last scan that recognised an offer, null before the first */
  lastScanHitAt: number | null;
  lastPollerErrors: PollerErrorVm[];
  logFile: string;
  companion: CompanionInfo | null;
}

export interface CalibrationSavePayload {
  presetName: string;
  regions: Record<string, RegionFrac[]>;
}

export interface ReplayControlPayload {
  action: 'play' | 'pause' | 'seek' | 'speed';
  value?: number;
}

/** Typed surface exposed on window.arenaBrain by the preload script. */
export interface PreloadApi {
  onVmUpdate(cb: (vm: OverlayViewModel) => void): () => void;
  getSettings(): Promise<AppSettings>;
  setSettings(patch: Partial<AppSettings>): Promise<AppSettings>;
  setInteractive(interactive: boolean): void;
  replayControl(payload: ReplayControlPayload): Promise<void>;
  /** optional so older preload builds remain assignable */
  openRecordings?(): void;
  getDiagnostics?(): Promise<DiagnosticsSnapshot>;
  tailLogs?(lines?: number): Promise<string[]>;
  openLogs?(): void;
  getCompanionInfo?(): Promise<CompanionInfo | null>;
  /** Quit ArenaBrain entirely (control panel "Quit ArenaBrain" button). */
  quitApp?(): void;
}
