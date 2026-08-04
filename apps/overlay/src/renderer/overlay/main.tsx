import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { OverlayApp } from './OverlayApp.js';
import { useVmStore } from '../lib/store.js';
import '../styles/overlay.css';

// Subscribe outside React so StrictMode double-mount never double-subscribes.
window.arenaBrain?.onVmUpdate((vm) => {
  useVmStore.getState().hydrate(vm);
});

const container = document.getElementById('root');
if (container) {
  createRoot(container).render(
    <StrictMode>
      {/* In-game window renders offer-panel-only; control/phone render the full tree. */}
      <OverlayApp minimal />
    </StrictMode>,
  );
}
