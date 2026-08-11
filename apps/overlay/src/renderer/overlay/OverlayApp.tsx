import type { OverlayViewModel } from '@arena-brain/shared';
import { useVmStore } from '../lib/store.js';
import { HoverZone } from './components/HoverZone.js';
import { StatusStrip } from './components/StatusStrip.js';
import { EnemyIntelBar } from './components/EnemyIntelBar.js';
import { OfferPanel } from './components/OfferPanel.js';
import { GoldPlanCard } from './components/GoldPlanCard.js';
import { Toasts } from './components/Toasts.js';

type LiveStatus = OverlayViewModel['status']['liveClient'];

/**
 * The line shown while live with no offer on screen. It MUST tell the truth
 * about the scanner: a dead/killed/degraded OCR used to render the same
 * "Scanning…" as a healthy one, so a silent failure looked like "no offer
 * yet" for the rest of the game.
 */
export function ScanStatusLine({ status }: { status: OverlayViewModel['status'] }) {
  if (status.ocr === 'idle' || status.ocr === 'ok') {
    return <div className="offer-scanning">Scanning for augment offers…</div>;
  }
  return (
    <div className="offer-scanning offer-scanning-dead">
      {status.ocrHint ?? 'OCR not scanning — see Diagnostics'}
    </div>
  );
}

/** Panel-shaped shell shown while the real data is still being derived. */
export function PanelPlaceholder({ title, text }: { title: string; text: string }) {
  return (
    <section className="panel panel-placeholder">
      <div className="placeholder-title">{title}</div>
      <div className="placeholder-line">{text}</div>
    </section>
  );
}

/**
 * The one thing on screen when the helper cannot do anything yet. v0.1 showed
 * nothing at all in this state, so a not-yet-running helper was
 * indistinguishable from a broken one.
 */
export function IdleBanner({ status }: { status: Exclude<LiveStatus, 'live'> }) {
  if (status === 'wrong-mode') {
    return (
      <section className="panel idle-banner idle-wrong-mode">
        <div className="idle-title">Not an Arena game — helper idle</div>
      </section>
    );
  }
  return (
    <section className="panel idle-banner idle-waiting">
      <div className="idle-title">Waiting for League — start an Arena game</div>
      <div className="idle-subtext">Live Client API not reachable yet</div>
    </section>
  );
}

export function OverlayApp({ minimal = false }: { minimal?: boolean } = {}) {
  const vm = useVmStore((s) => s.vm);
  const liveClient: LiveStatus = vm.status.liveClient;

  /*
   * The in-game window renders MINIMAL: the offer panel is the product; the
   * status strip, enemy intel and gold plan boxes were field-tested as noise —
   * and worse, the gold-plan projection text sat inside card 3's OCR name band
   * and corrupted reads. They still render in the control panel / scenarios
   * preview / phone, which pass no prop.
   */
  if (minimal) {
    return (
      <div className={`overlay-root phase-${vm.phase.toLowerCase()}`}>
        {liveClient === 'live' ? (
          vm.offerPanel ? (
            <HoverZone>
              <OfferPanel panel={vm.offerPanel} />
            </HoverZone>
          ) : (
            <ScanStatusLine status={vm.status} />
          )
        ) : (
          <IdleBanner status={liveClient} />
        )}
        <Toasts toasts={vm.toasts} />
      </div>
    );
  }

  return (
    <div className={`overlay-root phase-${vm.phase.toLowerCase()}`}>
      <HoverZone>
        <StatusStrip status={vm.status} round={vm.round} me={vm.me} phase={vm.phase} />
      </HoverZone>

      {liveClient === 'live' ? (
        <>
          {/*
            While live, the panels NEVER unmount. A panel vanishing mid-game
            reads as a crash; a dim placeholder reads as "still working".
          */}
          <HoverZone>
            {vm.enemyIntel ? (
              <EnemyIntelBar intel={vm.enemyIntel} />
            ) : (
              <PanelPlaceholder title="Enemy intel" text="Analyzing lobby…" />
            )}
          </HoverZone>

          {vm.offerPanel ? (
            <HoverZone>
              <OfferPanel panel={vm.offerPanel} />
            </HoverZone>
          ) : (
            <ScanStatusLine status={vm.status} />
          )}

          <HoverZone>
            {vm.goldPlan ? (
              <GoldPlanCard plan={vm.goldPlan} />
            ) : (
              <PanelPlaceholder title="Gold plan" text="Waiting for gold data…" />
            )}
          </HoverZone>
        </>
      ) : (
        <IdleBanner status={liveClient} />
      )}

      <Toasts toasts={vm.toasts} />
    </div>
  );
}
