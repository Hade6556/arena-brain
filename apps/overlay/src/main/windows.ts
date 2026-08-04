import { BrowserWindow, screen } from 'electron';
import { join } from 'node:path';

const PRELOAD_PATH = join(import.meta.dirname, '../preload/index.mjs');
const RENDERER_DIR = join(import.meta.dirname, '../renderer');

/**
 * League pans the camera when the cursor touches a screen edge. A window flush
 * against the right/top edge swallows those pixels and edge-scroll dies — the
 * v0.1 field-test failure. Inset the overlay off every edge so the pan strips
 * always belong to the game.
 */
const EDGE_INSET_PX = 28;

function loadPage(win: BrowserWindow, page: 'overlay' | 'control'): void {
  const devUrl = process.env['ELECTRON_RENDERER_URL'];
  if (devUrl) {
    void win.loadURL(`${devUrl}/${page}.html`);
  } else {
    void win.loadFile(join(RENDERER_DIR, `${page}.html`));
  }
}

export function createOverlayWindow(): BrowserWindow {
  const workArea = screen.getPrimaryDisplay().workArea;
  // never let the inset eat the whole display on tiny/odd work areas
  const inset = Math.max(0, Math.min(EDGE_INSET_PX, Math.floor(workArea.height / 4)));
  // The anvil cards end at ~0.763 of screen width (right card edge 1465/1920,
  // measured calibration). The old width (workArea/3) put the window's left
  // edge at x=1280 — ON TOP of card 3, and overlay text bled into the OCR name
  // band. 21.5% width keeps the left edge right of the cards at 1080p-class
  // resolutions (x=1507 at 1920) while fitting the offer panel: min-width
  // 356px + 24px root padding needs ~380px of window.
  const width = Math.max(344, Math.round(workArea.width * 0.215) - inset);
  const height = Math.max(240, workArea.height - inset * 2);
  const win = new BrowserWindow({
    x: workArea.x + workArea.width - width - inset,
    y: workArea.y + inset,
    width,
    height,
    show: false,
    transparent: true,
    frame: false,
    skipTaskbar: true,
    resizable: false,
    hasShadow: false,
    fullscreenable: false,
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      sandbox: false,
      nodeIntegration: false,
    },
  });

  win.setAlwaysOnTop(true, 'screen-saver');
  if (process.platform === 'darwin') {
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  }
  win.setIgnoreMouseEvents(true, { forward: true });
  win.once('ready-to-show', () => win.showInactive());

  loadPage(win, 'overlay');
  return win;
}

export function createControlWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 980,
    height: 700,
    title: 'ArenaBrain Control',
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      sandbox: false,
      nodeIntegration: false,
    },
  });

  loadPage(win, 'control');
  return win;
}
