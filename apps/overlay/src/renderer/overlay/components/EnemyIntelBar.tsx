import type { EnemyIntelVm } from '@arena-brain/shared';
import { pipCount } from '../../lib/format.js';

function PipRow({ label, value01 }: { label: string; value01: number }) {
  const filled = pipCount(value01, 5);
  return (
    <div className="pip-row">
      <span className="pip-label">{label}</span>
      <span className="pips">
        {[0, 1, 2, 3, 4].map((i) => (
          <span key={i} className={i < filled ? 'pip pip-on' : 'pip'} />
        ))}
      </span>
    </div>
  );
}

export function EnemyIntelBar({ intel }: { intel: EnemyIntelVm }) {
  return (
    <section className="panel intel">
      <div className="intel-split">
        <div className="intel-ap" style={{ width: `${intel.apSharePct}%` }} />
        <div className="intel-ad" style={{ width: `${intel.adSharePct}%` }} />
      </div>
      <div className="intel-split-labels">
        <span>AP {Math.round(intel.apSharePct)}%</span>
        <span>AD {Math.round(intel.adSharePct)}%</span>
      </div>
      <div className="intel-pips">
        <PipRow label="Heal" value01={intel.healing01} />
        <PipRow label="Tank" value01={intel.tankiness01} />
        <PipRow label="CC" value01={intel.cc01} />
      </div>
      <p className="intel-summary">{intel.summary}</p>
      {intel.topThreats.length > 0 && (
        <ul className="intel-threats">
          {intel.topThreats.map((t) => (
            <li key={t.teamLabel}>
              <span className="threat-team">{t.teamLabel}</span> {t.champions.join(' + ')} —{' '}
              {t.kills} kills
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
