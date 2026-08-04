import type { OfferPanelVm, RankedOption } from '@arena-brain/shared';
import { formatOfferKind, formatSlotPosition } from '../../lib/format.js';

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

function BestPick({ option, total }: { option: RankedOption; total: number }) {
  const why = option.reasons[0];
  return (
    <div className={`pick tier-${option.tier.toLowerCase()}`}>
      <div className="pick-where">
        <div className="pick-position">{formatSlotPosition(option.slot, total)}</div>
        <SlotDots slot={option.slot} total={total} />
      </div>
      <div className="pick-main">
        <div className="pick-name">{option.name}</div>
        {why !== undefined && <div className="pick-why">{why}</div>}
      </div>
      <div className="pick-tier">{option.tier}</div>
    </div>
  );
}

function AltRow({ option, total }: { option: RankedOption; total: number }) {
  const why = option.reasons[0];
  return (
    <li className={`alt tier-${option.tier.toLowerCase()}`}>
      <span className="alt-tier">{option.tier}</span>
      <span className="alt-position">{formatSlotPosition(option.slot, total)}</span>
      <span className="alt-name">{option.name}</span>
      {why !== undefined && <span className="alt-why">{why}</span>}
    </li>
  );
}

export function OfferPanel({ panel }: { panel: OfferPanelVm }) {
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
    <section className="panel offer">
      <BestPick option={best} total={total} />
      {rest.length > 0 && (
        <ul className="alts">
          {rest.map((option) => (
            <AltRow key={option.slot} option={option} total={total} />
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
