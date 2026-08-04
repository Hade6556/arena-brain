import { Monitor } from 'node-screenshots';

export interface Resolution {
  width: number;
  height: number;
}

/** Primary monitor, or the first available one; null when headless. */
export function getPrimaryMonitor(): Monitor | null {
  const monitors = Monitor.all();
  return monitors.find((m) => m.isPrimary()) ?? monitors[0] ?? null;
}

export function getResolution(monitor: Monitor): Resolution {
  return { width: monitor.width(), height: monitor.height() };
}

export async function captureMonitorPng(monitor: Monitor): Promise<Buffer> {
  const image = await monitor.captureImage();
  return image.toPng();
}
