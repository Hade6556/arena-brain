import { useCallback, useEffect, useState } from 'react';
import type { AppSettings, CompanionInfo, HotkeySettings } from '@arena-brain/shared';

const COMPANION_POLL_MS = 5000;

export function SettingsTab() {
  const [draft, setDraft] = useState<AppSettings | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [companion, setCompanion] = useState<CompanionInfo | null>(null);
  const bridge = window.arenaBrain;

  useEffect(() => {
    void bridge?.getSettings().then(setDraft);
  }, [bridge]);

  const refreshCompanion = useCallback(() => {
    const getInfo = bridge?.getCompanionInfo;
    if (!getInfo) return;
    void Promise.resolve(getInfo.call(bridge))
      .then(setCompanion)
      .catch(() => setCompanion(null));
  }, [bridge]);

  useEffect(() => {
    refreshCompanion();
    const timer = setInterval(refreshCompanion, COMPANION_POLL_MS);
    return () => clearInterval(timer);
  }, [refreshCompanion]);

  if (!bridge) return <p className="muted">Preload bridge unavailable (running outside Electron).</p>;

  /**
   * The only in-app way out. The overlay window is frameless/transparent and
   * hidden from the taskbar, so without this (and the tray) a user could be left
   * with a running ArenaBrain.exe they cannot stop — which is what made the
   * Windows installer refuse to replace it. Rendered even while settings are
   * still loading, so a slow or broken settings read can never hide it.
   */
  const quitSection = (
    <fieldset>
      <legend>Quit</legend>
      <p className="muted">
        ArenaBrain also lives in your system tray — right-click the tray icon to quit.
      </p>
      <div className="row">
        <button className="btn-danger" onClick={() => bridge.quitApp?.()}>
          Quit ArenaBrain
        </button>
      </div>
      {!bridge.quitApp && (
        <p className="muted">
          This build&apos;s preload is out of date — use the tray icon to quit instead.
        </p>
      )}
    </fieldset>
  );

  if (!draft) {
    return (
      <div className="settings-form">
        <p className="muted">Loading settings…</p>
        {quitSection}
      </div>
    );
  }

  const patch = <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => {
    setDraft({ ...draft, [key]: value });
    setSavedAt(null);
  };
  const patchHotkey = (key: keyof HotkeySettings, value: string) => {
    setDraft({ ...draft, hotkeys: { ...draft.hotkeys, [key]: value } });
    setSavedAt(null);
  };
  const save = () => {
    void bridge.setSettings(draft).then((next) => {
      setDraft(next);
      setSavedAt(Date.now());
      // the companion server restarts on save — re-read once it has settled
      refreshCompanion();
      setTimeout(refreshCompanion, 800);
    });
  };

  return (
    <div className="settings-form">
      <fieldset>
        <legend>OCR</legend>
        <label className="row">
          <input
            type="checkbox"
            checked={draft.ocrEnabled}
            onChange={(e) => patch('ocrEnabled', e.target.checked)}
          />
          OCR enabled
        </label>
        <label className="row">
          Capture source
          <select
            value={draft.captureSource}
            onChange={(e) => patch('captureSource', e.target.value as AppSettings['captureSource'])}
          >
            <option value="node-screenshots">node-screenshots</option>
            <option value="desktop-capturer">desktop-capturer</option>
          </select>
        </label>
        <label className="row">
          Region preset
          <input
            type="text"
            value={draft.regionPreset}
            onChange={(e) => patch('regionPreset', e.target.value)}
          />
        </label>
      </fieldset>

      <fieldset>
        <legend>Data</legend>
        <label className="row">
          <input
            type="checkbox"
            checked={draft.opggEnabled}
            onChange={(e) => patch('opggEnabled', e.target.checked)}
          />
          OP.GG stats enabled
        </label>
        <label className="row">
          Live Client base URL
          <input
            type="text"
            value={draft.liveClientBaseUrl}
            onChange={(e) => patch('liveClientBaseUrl', e.target.value)}
          />
        </label>
        <label className="row">
          Poll interval (ms)
          <input
            type="number"
            min={250}
            value={draft.pollIntervalMs}
            onChange={(e) => patch('pollIntervalMs', Number(e.target.value) || 1000)}
          />
        </label>
      </fieldset>

      <fieldset>
        <legend>Recording</legend>
        <label className="row">
          <input
            type="checkbox"
            checked={draft.recordingEnabled}
            onChange={(e) => patch('recordingEnabled', e.target.checked)}
          />
          Record live Arena games (replay data + calibration screenshots)
        </label>
        <label className="row">
          Recordings folder
          <input
            type="text"
            readOnly
            value={draft.recordingsDir ?? 'Documents/ArenaBrain/recordings'}
          />
        </label>
        <label
          className="row"
          title="~1GB per game. Nothing in the live pipeline reads them back — they exist only for offline OCR calibration, and `pnpm verify:corpus` asserts nothing without them. Match history and replay data are unaffected."
        >
          <input
            type="checkbox"
            checked={draft.keepScreenshots}
            onChange={(e) => patch('keepScreenshots', e.target.checked)}
          />
          Keep calibration screenshots (~1GB per game — needed for verify:corpus)
        </label>
        {draft.keepScreenshots && (
          <label className="row" title="Match history is never pruned">
            Delete screenshots older than (days, 0 = keep forever)
            <input
              type="number"
              min={0}
              value={draft.recordingsRetentionDays}
              onChange={(e) =>
                patch('recordingsRetentionDays', Math.max(0, Number(e.target.value) || 0))
              }
            />
          </label>
        )}
        <div className="row">
          <button onClick={() => bridge.openRecordings?.()}>Open recordings folder</button>
        </div>
      </fieldset>

      <fieldset>
        <legend>Overlay</legend>
        <label className="row">
          <input
            type="checkbox"
            checked={draft.audioCues}
            onChange={(e) => patch('audioCues', e.target.checked)}
          />
          Audio cues (short tone when an offer scan is ready)
        </label>
        <label className="row">
          <input
            type="checkbox"
            checked={draft.overlayInteractive}
            onChange={(e) => patch('overlayInteractive', e.target.checked)}
          />
          Overlay starts interactive
        </label>
      </fieldset>

      <fieldset>
        <legend>Phone mode</legend>
        <p className="muted">
          Serves this exact advice page to your phone over Wi-Fi. Use it when League runs in
          Exclusive Fullscreen — that mode hides every desktop overlay, but your phone keeps
          showing the picks. Phone and PC must be on the same network.
        </p>
        <label className="row">
          <input
            type="checkbox"
            checked={draft.companionEnabled}
            onChange={(e) => patch('companionEnabled', e.target.checked)}
          />
          Phone mode enabled
        </label>
        <label className="row">
          Port
          <input
            type="number"
            min={1024}
            max={65535}
            value={draft.companionPort}
            onChange={(e) => patch('companionPort', Number(e.target.value) || 17878)}
          />
        </label>

        {!bridge.getCompanionInfo && (
          <p className="muted">Restart ArenaBrain to pick up phone mode (preload is out of date).</p>
        )}
        {bridge.getCompanionInfo && !draft.companionEnabled && (
          <p className="muted">Turn it on and press Save — the LAN address appears here.</p>
        )}
        {bridge.getCompanionInfo && draft.companionEnabled && (
          <div className="companion-info">
            {companion?.enabled && companion.urls.length > 0 ? (
              <>
                <p className="muted">Open this on your phone:</p>
                <ul className="companion-urls">
                  {companion.urls.map((url) => (
                    <li key={url}>
                      <code>{url}</code>
                    </li>
                  ))}
                </ul>
                <p className="muted">
                  Serving on port {companion.port} · {companion.clients} phone
                  {companion.clients === 1 ? '' : 's'} connected
                  {companion.port !== draft.companionPort
                    ? ` (port ${draft.companionPort} was busy)`
                    : ''}
                </p>
              </>
            ) : companion?.enabled ? (
              <p className="muted">
                Running on port {companion.port}, but no LAN address was found — check that Wi-Fi or
                Ethernet is connected.
              </p>
            ) : (
              <p className="muted">Not running yet — press Save to start the server.</p>
            )}
          </div>
        )}
        <p className="muted">Windows Firewall will ask once — click Allow (Private networks).</p>
      </fieldset>

      <fieldset>
        <legend>Hotkeys</legend>
        <label className="row">
          Force scan
          <input
            type="text"
            value={draft.hotkeys.forceScan}
            onChange={(e) => patchHotkey('forceScan', e.target.value)}
          />
        </label>
        <label className="row">
          Toggle overlay
          <input
            type="text"
            value={draft.hotkeys.toggleOverlay}
            onChange={(e) => patchHotkey('toggleOverlay', e.target.value)}
          />
        </label>
        <label className="row">
          Kill switch
          <input
            type="text"
            value={draft.hotkeys.killSwitch}
            onChange={(e) => patchHotkey('killSwitch', e.target.value)}
          />
        </label>
      </fieldset>

      <div className="settings-actions">
        <button onClick={save}>Save</button>
        {savedAt !== null && <span className="muted">Saved</span>}
      </div>

      {quitSection}
    </div>
  );
}
