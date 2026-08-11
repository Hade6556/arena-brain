export interface HotkeySettings {
  forceScan: string;
  toggleOverlay: string;
  killSwitch: string;
}

export interface AppSettings {
  /** master switch for the screen-capture OCR subsystem */
  ocrEnabled: boolean;
  captureSource: 'node-screenshots' | 'desktop-capturer';
  regionPreset: string;
  opggEnabled: boolean;
  /** overlay starts click-through; interactive only in hover zones */
  overlayInteractive: boolean;
  hotkeys: HotkeySettings;
  /** identical for real game and replay server — prod code never knows which */
  liveClientBaseUrl: string;
  pollIntervalMs: number;
  /** auto-record raw poll data + calibration screenshots during live Arena games */
  recordingEnabled: boolean;
  /** null => main resolves join(app.getPath('documents'), 'ArenaBrain', 'recordings') */
  recordingsDir: string | null;
  /**
   * Keep the per-tick calibration screenshots. OFF by default: they cost
   * ~1GB per recorded game and nothing in the live pipeline reads them back
   * (the scanner works off freshly captured frames). Turn on only to gather
   * a corpus for OCR calibration / labeling, then turn off again.
   * Replay data (game.jsonl) and match history (summary.json) are unaffected.
   *
   * IMPORTANT: `pnpm verify:corpus` — the OCR accuracy harness — asserts
   * NOTHING without these. It reads labeled frames from the recordings dir and
   * exits 1 when none are present, precisely so a missing corpus cannot be
   * mistaken for a passing check. When the labels in
   * packages/ocr/test/fixtures/recording-labels.json point at sessions that
   * have been pruned, turn this on, record a couple of games, and re-label.
   */
  keepScreenshots: boolean;
  /**
   * Auto-prune calibration PNGs older than N days at startup, keeping
   * game.jsonl + summary.json so match history survives. 0 = never prune.
   * Only relevant while keepScreenshots is on.
   */
  recordingsRetentionDays: number;
  /** phone mode: serve the advice page on the LAN so League can run exclusive fullscreen */
  companionEnabled: boolean;
  companionPort: number;
  /** short tones when an offer scan publishes — hear it's ready without looking */
  audioCues: boolean;
}

export const DEFAULT_SETTINGS: AppSettings = {
  ocrEnabled: true,
  captureSource: 'node-screenshots',
  regionPreset: '16x9',
  opggEnabled: true,
  overlayInteractive: false,
  hotkeys: {
    forceScan: 'CommandOrControl+Shift+S',
    toggleOverlay: 'CommandOrControl+Shift+O',
    killSwitch: 'CommandOrControl+Shift+X',
  },
  liveClientBaseUrl: 'https://127.0.0.1:2999',
  pollIntervalMs: 1000,
  recordingEnabled: true,
  recordingsDir: null,
  // screenshots are calibration-only and cost ~1GB/game — opt in when needed
  keepScreenshots: false,
  recordingsRetentionDays: 14,
  // opt-in: binds the LAN interface
  companionEnabled: false,
  companionPort: 17878,
  // opt-in: silence is the default
  audioCues: false,
};
