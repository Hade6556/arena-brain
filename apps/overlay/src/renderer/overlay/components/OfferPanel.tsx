import type { OfferPanelVm, RankedOption } from '@arena-brain/shared';
import { clampScore, formatAvgPlacement, formatOfferKind, formatPickRate } from '../../lib/format.js';

function RankedCard({ option }: { option: RankedOption }) {
  return (
    <article className={`card tier-${option.tier.toLowerCase()}`}>
      <div className="card-tier">{option.tier}</div>
      <div className="card-body">
        <div className="card-top">
          <span className="card-name">{option.name}</span>
          <span className="card-stats">
            {option.avgPlacement !== undefined && <span>{formatAvgPlacement(option.avgPlacement)}</span>}
            {option.pickRatePct !== undefined && <span>{formatPickRate(option.pickRatePct)}</span>}
          </span>
        </div>
        <div className="score-bar">
          <div className="score-fill" style={{ width: `${clampScore(option.score)}%` }} />
        </div>
        {option.reasons.length > 0 && (
          <ul className="card-reasons">
            {option.reasons.map((reason, i) => (
              <li key={i}>{reason}</li>
            ))}
          </ul>
        )}
        {option.badges.length > 0 && (
          <div className="card-badges">
            {option.badges.map((badge) => (
              <span key={badge} className="badge">
                {badge}
              </span>
            ))}
          </div>
        )}
      </div>
    </article>
  );
}

export function OfferPanel({ panel }: { panel: OfferPanelVm }) {
  return (
    <section className="panel offer">
      <header className="offer-header">
        <span className="offer-kind">{formatOfferKind(panel.kind)}</span>
        {panel.rarity && <span className={`offer-rarity rarity-${panel.rarity}`}>{panel.rarity}</span>}
      </header>
      {panel.options.slice(0, 3).map((option) => (
        <RankedCard key={option.slot} option={option} />
      ))}
    </section>
  );
}
