import { useState } from 'react';
import type { ReplayControlPayload } from '@arena-brain/shared';

const SPEEDS = [0.5, 1, 2, 4];
const MAX_SEEK_SECONDS = 2400;

export function ReplayTab() {
  const [seekSeconds, setSeekSeconds] = useState(0);
  const bridge = window.arenaBrain;

  const send = (payload: ReplayControlPayload) => {
    void bridge?.replayControl(payload);
  };

  if (!bridge) return <p className="muted">Preload bridge unavailable (running outside Electron).</p>;

  return (
    <div className="replay-controls">
      <p className="muted">
        Forwards to the replay server at the configured Live Client base URL (dev only).
      </p>
      <div className="row">
        <button onClick={() => send({ action: 'play' })}>Play</button>
        <button onClick={() => send({ action: 'pause' })}>Pause</button>
      </div>
      <div className="row">
        {SPEEDS.map((speed) => (
          <button key={speed} onClick={() => send({ action: 'speed', value: speed })}>
            {speed}x
          </button>
        ))}
      </div>
      <div className="row seek-row">
        <input
          type="range"
          min={0}
          max={MAX_SEEK_SECONDS}
          value={seekSeconds}
          onChange={(e) => setSeekSeconds(Number(e.target.value))}
          onMouseUp={() => send({ action: 'seek', value: seekSeconds * 1000 })}
        />
        <span className="seek-label">
          {Math.floor(seekSeconds / 60)}:{String(seekSeconds % 60).padStart(2, '0')}
        </span>
      </div>
    </div>
  );
}
