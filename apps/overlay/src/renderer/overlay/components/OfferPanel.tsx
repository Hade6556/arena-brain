import { useState } from 'react';
import type { OfferPanelVm, RankedOption } from '@arena-brain/shared';
import {
  formatAvgPlacement,
  formatOfferKind,
  formatPickRate,
  formatSlotPosition,
} from '../../lib/format.js';

/**
 * The offer panel is read mid-game, in a few hundred milliseconds, while a timer
 * runs. So it answers one question first — WHICH CARD DO I CLICK — and only then
 * offers the detail to justify it.
 *
 * Everything the player must act on (position, name) is large; everything that
 * merely justifies it (tier, reason, the runners-up) is small and quiet. The
 * previous layout gave all three options identical weight with score bars and
 * stat columns, so picking still meant reading and comparing three cards.
 *
 * Riot policy: all options stay visible, ranked, with their reasons — the tool
 * highlights, it does not dictate. Nothing here is win-rate shaped.
 */

/** ○●○ — which of the on-screen cards this is, readable without parsing words. */
function SlotDots({ slot, total }: { slot: number; total: number }) {
  return (
    <span className="slot-dots" aria-hidden="true">
      {Array.from({ length: total }, (_, i) => (
        <span key={i} className={i === slot ? 'slot-dot slot-dot-on' : 'slot-dot'} />
      ))}
    </span>
  );
}

/** Artwork beside the name — matching by icon is faster than reading a name. */
function OptionIcon({ option }: { option: RankedOption }) {
  if (option.iconUrl === undefined) return null;
  return <img className="option-icon" src={option.iconUrl} alt="" aria-hidden="true" />;
}

/**
 * Stats the engine has always computed and the panel never showed. Rendered
 * only while the pointer is over the panel, so the resting layout keeps the
 * minimal-UI promise. Policy-safe: derived placement and pick rate only.
 */
function OptionDetail({ option }: { option: RankedOption }) {
  const extraReasons = option.reasons.slice(1, 3);
  const hasStats = option.avgPlacement !== undefined || option.pickRatePct !== undefined;
  if (!hasStats && extraReasons.length === 0 && option.badges.length === 0) return null;
  return (
    <div className="option-detail">
      {hasStats && (
        <div className="option-stats">
          {option.avgPlacement !== undefined && <span>{formatAvgPlacement(option.avgPlacement)}</span>}
          {option.pickRatePct !== undefined && (
            <span>picked {formatPickRate(option.pickRatePct)}</span>
          )}
          {option.badges.map((badge) => (
            <span key={badge} className="option-badge">
              {badge}
            </span>
          ))}
        </div>
      )}
      {extraReasons.map((reason) => (
        <div key={reason} className="option-extra-why">
          {reason}
        </div>
      ))}
    </div>
  );
}

function BestPick({
  option,
  total,
  expanded,
}: {
  option: RankedOption;
  total: number;
  expanded: boolean;
}) {
  const why = option.reasons[0];
  return (
    <div className={`pick tier-${option.tier.toLowerCase()}`}>
      <div className="pick-where">
        <div className="pick-position">{formatSlotPosition(option.slot, total)}</div>
        <SlotDots slot={option.slot} total={total} />
      </div>
      <div className="pick-main">
        <div className="pick-name">
          <OptionIcon option={option} />
          {option.name}
        </div>
        {why !== undefined && <div className="pick-why">{why}</div>}
        {expanded && <OptionDetail option={option} />}
      </div>
      <div className="pick-tier">{option.tier}</div>
    </div>
  );
}

function AltRow({
  option,
  total,
  expanded,
}: {
  option: RankedOption;
  total: number;
  expanded: boolean;
}) {
  const why = option.reasons[0];
  return (
    <li className={`alt tier-${option.tier.toLowerCase()}`}>
      <span className="alt-tier">{option.tier}</span>
      <span className="alt-position">{formatSlotPosition(option.slot, total)}</span>
      <span className="alt-name">
        <OptionIcon option={option} />
        {option.name}
      </span>
      {why !== undefined && <span className="alt-why">{why}</span>}
      {expanded && <OptionDetail option={option} />}
    </li>
  );
}

export function OfferPanel({ panel }: { panel: OfferPanelVm }) {
  // Hover expands the detail the engine already ships (placement, pick rate,
  // secondary reasons). Zero extra pixels at rest — the panel only grows when
  // the player deliberately mouses over it, and the window sits clear of the
  // OCR name bands (see main/windows.ts) so expansion cannot corrupt a scan.
  const [expanded, setExpanded] = useState(false);
  const options = panel.options.slice(0, 3);
  const total = options.length;
  const [best, ...rest] = options;

  // Scanner produced a panel with nothing usable in it — say so rather than
  // rendering an empty box that reads as a hang.
  if (best === undefined) {
    return (
      <section className="panel offer">
        <div className="offer-empty">No options read yet…</div>
      </section>
    );
  }

  return (
    <section
      className={expanded ? 'panel offer offer-expanded' : 'panel offer'}
      onMouseEnter={() => setExpanded(true)}
      onMouseLeave={() => setExpanded(false)}
    >
      <BestPick option={best} total={total} expanded={expanded} />
      {rest.length > 0 && (
        <ul className="alts">
          {rest.map((option) => (
            <AltRow key={option.slot} option={option} total={total} expanded={expanded} />
          ))}
        </ul>
      )}
      <div className="offer-foot">
        {formatOfferKind(panel.kind)}
        {panel.rarity !== undefined && (
          <span className={`offer-rarity rarity-${panel.rarity}`}>{panel.rarity}</span>
        )}
        {panel.buildHint !== undefined && <span className="offer-hint">{panel.buildHint}</span>}
      </div>
    </section>
  );
}
