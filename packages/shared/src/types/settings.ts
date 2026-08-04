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
  /** phone mode: serve the advice page on the LAN so League can run exclusive fullscreen */
  companionEnabled: boolean;
  companionPort: number;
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
  // opt-in: binds the LAN interface
  companionEnabled: false,
  companionPort: 17878,
};
