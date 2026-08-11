import type { OverlayViewModel } from '@arena-brain/shared';
import { formatGold, formatRoundChip } from '../../lib/format.js';

type StatusVm = OverlayViewModel['status'];
type RoundVm = OverlayViewModel['round'];
type MeVm = OverlayViewModel['me'];
type PhaseVm = OverlayViewModel['phase'];

const LIVE_LABEL: Record<StatusVm['liveClient'], string> = {
  live: 'LIVE',
  waiting: 'WAITING',
  'wrong-mode': 'WRONG MODE',
};

const STATS_LABEL: Record<StatusVm['statsSource'], string> = {
  opgg: 'OP.GG',
  snapshot: 'SNAPSHOT',
  none: 'NO STATS',
};

const OCR_LABEL: Record<StatusVm['ocr'], string> = {
  ok: 'OCR OK',
  idle: 'OCR IDLE',
  off: 'OCR OFF',
  killed: 'OCR PAUSED',
  degraded: 'OCR DEGRADED',
};

const PHASE_LABEL: Record<PhaseVm, string> = {
  SHOP: 'SHOP',
  COMBAT: 'COMBAT',
  UNKNOWN: '—',
};

/**
 * v0.1 rendered every status as an 8px coloured dot. At 1080p that is
 * unreadable, and the field tester correctly concluded the app was doing
 * nothing. Everything is a legible text chip now.
 *
 * `phase` is optional so older call sites keep compiling.
 */
export function StatusStrip({
  status,
  round,
  me,
  phase,
}: {
  status: StatusVm;
  round: RoundVm;
  me: MeVm;
  phase?: PhaseVm;
}) {
  return (
    <section className="panel status-strip">
      <span
        className={`chip chip-live-${status.liveClient}`}
        title={`Live Client: ${status.liveClient}`}
      >
        {LIVE_LABEL[status.liveClient]}
      </span>
      {phase !== undefined && (
        <span
          className={`chip chip-phase-${phase.toLowerCase()}`}
          title={`Phase: ${phase}`}
        >
          {PHASE_LABEL[phase]}
        </span>
      )}
      <span className={`chip chip-ocr-${status.ocr}`} title={`OCR: ${status.ocr}`}>
        {OCR_LABEL[status.ocr]}
      </span>
      <span
        className={`chip chip-stats-${status.statsSource}`}
        title={`Stats source: ${status.statsSource}`}
      >
        {STATS_LABEL[status.statsSource]}
      </span>
      <span className="chip chip-round round-chip" title="Estimated Arena round">
        {formatRoundChip(round)}
      </span>
      {status.patch && (
        <span className="chip chip-patch status-patch" title="Patch">
          {status.patch}
        </span>
      )}
      {me && (
        <span className="status-me">
          {me.championName} · {formatGold(me.gold)} · Lv{me.level}
          {me.kda ? ` · ${me.kda}` : ''}
        </span>
      )}
    </section>
  );
}
