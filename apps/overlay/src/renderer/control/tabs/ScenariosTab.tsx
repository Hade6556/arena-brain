import { SCENARIOS } from '../../lib/scenarios.js';
import { useVmStore } from '../../lib/store.js';
import { OverlayApp } from '../../overlay/OverlayApp.js';

/**
 * Injects canned view-models straight into the zustand store for overlay UI
 * development.
 *
 * The banner is not decoration: during the v0.1 field test this preview was
 * mistaken for live game state, which hid the fact that nothing real was
 * arriving from the orchestrator.
 */
export function ScenariosTab() {
  const hydrate = useVmStore((s) => s.hydrate);
  return (
    <div className="scenarios">
      <div className="preview-banner" role="note">
        This is canned demo data for previewing the UI — NOT your live game.
      </div>
      <div className="scenario-buttons">
        {SCENARIOS.map((scenario) => (
          <button key={scenario.label} onClick={() => hydrate(scenario.vm)}>
            {scenario.label}
          </button>
        ))}
      </div>
      <div className="overlay-preview">
        <OverlayApp />
      </div>
    </div>
  );
}
