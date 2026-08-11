import { useEffect, useState } from 'react';
import type { DiagnosticsSnapshot, PollerErrorVm } from '@arena-brain/shared';

const POLL_MS = 2000;
const LOG_LINES = 100;
const MAX_ERRORS = 5;

const LIVE_LABEL: Record<DiagnosticsSnapshot['liveStatus'], string> = {
  live: 'LIVE',
  waiting: 'WAITING',
  'wrong-mode': 'WRONG MODE',
};

const OCR_LABEL: Record<DiagnosticsSnapshot['ocr'], string> = {
  ok: 'OCR OK',
  idle: 'OCR IDLE',
  off: 'OCR OFF',
  killed: 'OCR PAUSED (kill switch)',
  degraded: 'OCR DEGRADED',
};

const COUNTER_LABELS: Array<[keyof DiagnosticsSnapshot['counters'], string]> = [
  ['polls', 'Live Client polls'],
  ['vmPushes', 'View-models pushed to overlay'],
  ['scans', 'OCR scans attempted'],
  ['scanHits', 'OCR scans with a match'],
];

function formatAt(at: number): string {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? String(at) : d.toLocaleTimeString();
}

/** Newest first, capped — the snapshot's own ordering is not assumed. */
function recentErrors(errors: PollerErrorVm[]): PollerErrorVm[] {
  return [...errors].sort((a, b) => b.at - a.at).slice(0, MAX_ERRORS);
}

/**
 * The window into the main process. v0.1 had none, so a failed field test could
 * only be diagnosed by reading source. Everything here is optional-chained:
 * an older preload build renders "unavailable" instead of crashing the tab.
 */
export function DiagnosticsTab() {
  const [snapshot, setSnapshot] = useState<DiagnosticsSnapshot | null>(null);
  const [available, setAvailable] = useState<boolean>(true);
  const [logLines, setLogLines] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    const tick = async (): Promise<void> => {
      try {
        const next = await window.arenaBrain?.getDiagnostics?.();
        if (cancelled) return;
        if (next === undefined) {
          setAvailable(false);
          return;
        }
        setAvailable(true);
        setError(null);
        setSnapshot(next);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      }

      try {
        const lines = await window.arenaBrain?.tailLogs?.(LOG_LINES);
        if (!cancelled && lines !== undefined) setLogLines(lines);
      } catch {
        // the snapshot above is the important half; a failed tail is cosmetic
      }
    };

    void tick();
    const timer = setInterval(() => void tick(), POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);

  if (!available) {
    return (
      <div className="diagnostics">
        <p className="muted">
          Diagnostics unavailable — this build&apos;s preload does not expose them. Restart
          ArenaBrain, or reinstall if it persists.
        </p>
      </div>
    );
  }

  return (
    <div className="diagnostics">
      <div className="diag-actions">
        <button onClick={() => window.arenaBrain?.openLogs?.()}>Open logs folder</button>
        <button onClick={() => window.arenaBrain?.openRecordings?.()}>
          Open recordings folder
        </button>
      </div>

      {error && <p className="diag-error-banner">Diagnostics poll failed: {error}</p>}

      {snapshot === null ? (
        <p className="muted">Reading diagnostics…</p>
      ) : (
        <>
          <div className="diag-chips">
            <span className={`chip chip-live-${snapshot.liveStatus}`}>
              {LIVE_LABEL[snapshot.liveStatus]}
            </span>
            <span className={`chip chip-phase-${snapshot.phase.toLowerCase()}`}>
              {snapshot.phase}
            </span>
            <span className={`chip chip-ocr-${snapshot.ocr}`}>{OCR_LABEL[snapshot.ocr]}</span>
            <span className="chip chip-neutral">
              {snapshot.companion
                ? `COMPANION ${snapshot.companion.enabled ? 'ON' : 'OFF'} :${snapshot.companion.port}`
                : 'COMPANION OFF'}
            </span>
            {snapshot.staleData && (
              <span className="chip chip-stale" title="Run pnpm fetch-static:release, then restart">
                {snapshot.staleData.livePatch !== null
                  ? `DATA STALE ${snapshot.staleData.catalogPatch} → live ${snapshot.staleData.livePatch}`
                  : `DATA STALE? ${snapshot.staleData.unmatchedLegible} unrecognized cards`}
              </span>
            )}
          </div>

          <table className="diag-table">
            <tbody>
              {COUNTER_LABELS.map(([key, label]) => (
                <tr key={key}>
                  <th scope="row">{label}</th>
                  <td>{snapshot.counters[key]}</td>
                </tr>
              ))}
              <tr>
                <th scope="row">Log file</th>
                <td className="diag-path">{snapshot.logFile}</td>
              </tr>
            </tbody>
          </table>

          {snapshot.companion && snapshot.companion.urls.length > 0 && (
            <section className="diag-section">
              <h2>Companion ({snapshot.companion.clients} connected)</h2>
              <ul className="diag-urls">
                {snapshot.companion.urls.map((url) => (
                  <li key={url}>{url}</li>
                ))}
              </ul>
            </section>
          )}

          <section className="diag-section">
            <h2>Last {MAX_ERRORS} poller errors</h2>
            {snapshot.lastPollerErrors.length === 0 ? (
              <p className="muted">No poller errors recorded.</p>
            ) : (
              <ul className="diag-errors">
                {recentErrors(snapshot.lastPollerErrors).map((e, i) => (
                  <li key={`${e.at}-${i}`}>
                    <span className="diag-error-time">{formatAt(e.at)}</span>
                    <span className="diag-error-code">{e.code}</span>
                    <span className="diag-error-msg">{e.message}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}

      <section className="diag-section">
        <h2>Log tail</h2>
        {logLines.length === 0 ? (
          <p className="muted">No log lines yet.</p>
        ) : (
          <pre className="log-tail">{logLines.join('\n')}</pre>
        )}
      </section>
    </div>
  );
}
