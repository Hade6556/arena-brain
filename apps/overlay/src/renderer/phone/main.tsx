import { StrictMode, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import type { OverlayViewModel } from '@arena-brain/shared';
import { OverlayApp } from '../overlay/OverlayApp.js';
import { useVmStore } from '../lib/store.js';
// overlay.css first so phone.css can override phase dimming / transparency
import '../styles/overlay.css';
import '../styles/phone.css';

type ConnState = 'connecting' | 'live' | 'reconnecting';

const RECONNECT_DELAY_MS = 2000;

const CONN_LABEL: Record<ConnState, string> = {
  connecting: 'Connecting…',
  live: 'Live',
  reconnecting: 'Reconnecting…',
};

// --- connection status: a minimal external store so StrictMode's double mount
// --- never opens two EventSources (same trick as overlay/main.tsx).
let connState: ConnState = 'connecting';
const connListeners = new Set<() => void>();

function setConnState(next: ConnState): void {
  if (next === connState) return;
  connState = next;
  for (const listener of connListeners) listener();
}

function subscribeConn(listener: () => void): () => void {
  connListeners.add(listener);
  return () => {
    connListeners.delete(listener);
  };
}

function getConnState(): ConnState {
  return connState;
}

/** `?sse=` lets a phone point at a different host (or a test harness). */
export function resolveSseUrl(search: string): string {
  try {
    const override = new URLSearchParams(search).get('sse');
    if (override !== null && override.trim().length > 0) return override.trim();
  } catch {
    /* malformed query string — fall through to the default */
  }
  return '/events';
}

/** Cheap shape guard — the payload is our own vm, we only reject obvious junk. */
function isViewModel(value: unknown): value is OverlayViewModel {
  if (typeof value !== 'object' || value === null) return false;
  const vm = value as Partial<OverlayViewModel>;
  return typeof vm.phase === 'string' && typeof vm.status === 'object' && vm.status !== null;
}

function connect(): void {
  if (typeof EventSource === 'undefined') return;
  const source = new EventSource(resolveSseUrl(window.location.search));
  source.onopen = () => setConnState('live');
  source.onmessage = (event: MessageEvent<string>) => {
    setConnState('live');
    try {
      const parsed: unknown = JSON.parse(event.data);
      if (isViewModel(parsed)) useVmStore.getState().hydrate(parsed);
    } catch {
      /* one malformed frame must not kill the stream */
    }
  };
  source.onerror = () => {
    setConnState('reconnecting');
    // A transient drop is retried by EventSource itself (server sends `retry:`).
    // A CLOSED socket is fatal — e.g. the PC app restarted — so rebuild it.
    if (source.readyState === EventSource.CLOSED) {
      setTimeout(connect, RECONNECT_DELAY_MS);
    }
  };
}

export function PhoneApp() {
  const state = useSyncExternalStore(subscribeConn, getConnState, getConnState);
  return (
    <div className="phone-root">
      <div className={`phone-conn phone-conn-${state}`}>
        <span className="phone-conn-dot" />
        <span className="phone-conn-label">{CONN_LABEL[state]}</span>
        <span className="phone-conn-brand">ArenaBrain</span>
      </div>
      <OverlayApp />
    </div>
  );
}

connect();

const container = document.getElementById('root');
if (container) {
  createRoot(container).render(
    <StrictMode>
      <PhoneApp />
    </StrictMode>,
  );
}
