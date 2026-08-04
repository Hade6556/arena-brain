import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ControlApp } from './ControlApp.js';
import { useVmStore } from '../lib/store.js';
import '../styles/overlay.css';
import '../styles/control.css';

// Live vm mirror keeps the Scenarios preview in sync with the real overlay.
window.arenaBrain?.onVmUpdate((vm) => {
  useVmStore.getState().hydrate(vm);
});

const container = document.getElementById('root');
if (container) {
  createRoot(container).render(
    <StrictMode>
      <ControlApp />
    </StrictMode>,
  );
}
