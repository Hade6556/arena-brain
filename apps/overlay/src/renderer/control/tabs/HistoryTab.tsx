import { useCallback, useEffect, useState } from 'react';
import type { SessionInfo, SummaryPick } from '@arena-brain/shared';

/*
 * Match history over the recordings corpus — the data has been written every
 * game since day one and was invisible until this tab. Everything is
 * optional-chained: an older preload build renders "unavailable", never a
 * crash. Out-of-game surface by design (the in-game overlay stays minimal).
 */

function formatSize(bytes: number): string {
  if (bytes >= 1_073_741_824) return `${(bytes / 1_073_741_824).toFixed(1)} GB`;
  if (bytes >= 1_048_576) return `${(bytes / 1_048_576).toFixed(0)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function formatStamp(name: string): string {
  // session dirs are YYYYMMDD-HHMMSS[-n]
  const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})/.exec(name);
  return m ? `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}` : name;
}

const ORDINALS = ['1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th'];

function PickRow({ pick }: { pick: SummaryPick }) {
  const took =
    pick.tookEngineTop === null ? '·' : pick.tookEngineTop ? '✓' : '✗';
  const unresolved = pick.resolvedVia === 'unresolved';
  return (
    <tr className={unresolved ? 'history-pick history-pick-unresolved' : 'history-pick'}>
      <td>{pick.round !== null ? `R${pick.round}` : '—'}</td>
      <td>{pick.kind}</td>
      <td>
        {pick.resolvedName ?? (unresolved ? '(unresolved)' : '—')}
        {unresolved && pick.rawTexts !== undefined && pick.rawTexts.length > 0 && (
          <span className="history-rawtexts" title="Raw OCR text of the offer's slots">
            {' '}
            OCR read: {pick.rawTexts.filter((t) => t.trim().length > 0).join(' | ')}
          </span>
        )}
      </td>
      <td title={pick.engineTopName !== null ? `Engine suggested ${pick.engineTopName}` : ''}>
        {took}
        {pick.tookEngineTop === false && pick.engineTopName !== null && (
          <span className="history-deviation"> (engine: {pick.engineTopName})</span>
        )}
      </td>
    </tr>
  );
}

function SessionCard({
  session,
  onChanged,
}: {
  session: SessionInfo;
  onChanged: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const s = session.summary;
  const agreement =
    s !== null && s.engineAgreement.decided > 0
      ? `took the rec ${s.engineAgreement.took}/${s.engineAgreement.decided}`
      : null;

  return (
    <section className="history-session">
      <header className="history-session-head" onClick={() => setExpanded(!expanded)}>
        <span className="history-stamp">{formatStamp(session.name)}</span>
        <span className="history-champ">{s?.championName ?? '(unknown champion)'}</span>
        {s?.duoChampionName != null && <span className="history-duo">+ {s.duoChampionName}</span>}
        {s?.kda != null && <span className="history-kda">{s.kda}</span>}
        {agreement !== null && <span className="history-agreement">{agreement}</span>}
        {s?.placement != null && (
          <span className="history-placement">{ORDINALS[s.placement - 1]}</span>
        )}
        <span className="history-size">
          {formatSize(session.sizeBytes)} · {session.shotCount} shots
        </span>
      </header>

      {expanded && (
        <div className="history-session-body">
          {s === null ? (
            <p className="muted">No readable summary for this session.</p>
          ) : (
            <>
              {s.placement === null && (
                <div className="history-placement-picker">
                  <span>How did this game place?</span>
                  {ORDINALS.map((label, i) => (
                    <button
                      key={label}
                      onClick={() => {
                        void window.arenaBrain
                          ?.setSessionPlacement?.(session.name, i + 1)
                          .then(onChanged);
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}
              {!s.finalPickRecovered && (
                <p className="muted">
                  The final round&apos;s pick resolved after recording closed — it is missing
                  from this list.
                </p>
              )}
              <table className="history-picks">
                <thead>
                  <tr>
                    <th>Round</th>
                    <th>Kind</th>
                    <th>Picked</th>
                    <th title="Did you take the engine's #1?">Rec</th>
                  </tr>
                </thead>
                <tbody>
                  {s.picks.map((p) => (
                    <PickRow key={p.seq} pick={p} />
                  ))}
                </tbody>
              </table>
            </>
          )}
          <div className="history-actions">
            <button
              disabled={session.shotCount === 0}
              onClick={() => {
                void window.arenaBrain?.deleteSessionShots?.(session.name).then(onChanged);
              }}
            >
              Delete screenshots (keep history)
            </button>
            <button
              className="danger"
              onClick={() => {
                if (window.confirm(`Delete session ${session.name} entirely?`)) {
                  void window.arenaBrain?.deleteSession?.(session.name).then(onChanged);
                }
              }}
            >
              Delete session
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

export function HistoryTab() {
  const [sessions, setSessions] = useState<SessionInfo[] | null>(null);
  const [available, setAvailable] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(() => {
    const call = window.arenaBrain?.listSessions;
    if (call === undefined) {
      setAvailable(false);
      return;
    }
    call()
      .then((list) => {
        setSessions(list);
        setError(null);
      })
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : String(err));
      });
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  if (!available) {
    return (
      <div className="history">
        <p className="muted">History unavailable — this build&apos;s preload does not expose it.</p>
      </div>
    );
  }

  const totalBytes = (sessions ?? []).reduce((sum, s) => sum + s.sizeBytes, 0);

  return (
    <div className="history">
      <div className="history-toolbar">
        <span>
          {sessions?.length ?? '…'} recorded games · {formatSize(totalBytes)} on disk
        </span>
        <button onClick={refresh}>Refresh</button>
        <button onClick={() => window.arenaBrain?.openRecordings?.()}>Open folder</button>
      </div>
      {error && <p className="diag-error-banner">History failed: {error}</p>}
      {sessions === null ? (
        <p className="muted">Reading recordings…</p>
      ) : sessions.length === 0 ? (
        <p className="muted">No recorded games yet — play an Arena game with recording enabled.</p>
      ) : (
        sessions.map((s) => <SessionCard key={s.name} session={s} onChanged={refresh} />)
      )}
    </div>
  );
}
