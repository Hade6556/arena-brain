import { app, BrowserWindow, dialog, globalShortcut, ipcMain } from 'electron';
import type { Tray } from 'electron';
import { join } from 'node:path';
import { IPC } from '@arena-brain/shared';
import { createControlWindow, createOverlayWindow } from './windows.js';
import { SettingsStore, registerSettingsIpc } from './settings.js';
import { acquireSentinel, packagedAppPids } from './singleInstance.js';
import { Orchestrator } from './orchestrator.js';
import { createAppTray, resolveTrayIconPath } from './tray.js';
import { createLogger } from './log.js';
import type { Logger } from './log.js';

// Portable / test installs: point userData somewhere else BEFORE anything
// (single-instance lock, electron-store, the logger) resolves that path.
const userDataOverride = process.env['ARENA_USERDATA'];
if (userDataOverride !== undefined && userDataOverride.trim() !== '') {
  try {
    app.setPath('userData', userDataOverride);
  } catch {
    // fall back to the platform default; logged below once the logger exists
  }
}

// The logger is the very first thing that exists: v0.1.0 could not report a
// single thing about the field failure. Everything below may safely log.
const logger: Logger = createLogger({ dir: join(app.getPath('userData'), 'logs') });

logger.info('main', 'app start', {
  version: app.getVersion(),
  platform: process.platform,
  arch: process.arch,
  electron: process.versions.electron,
  node: process.versions.node,
  userData: app.getPath('userData'),
  userDataOverride: userDataOverride ?? null,
  packaged: app.isPackaged,
});

function messageOf(err: unknown): string {
  if (err instanceof Error) return err.message;
  try {
    return String(err);
  } catch {
    return 'unknown error';
  }
}

/**
 * A crash before any window exists is invisible to the user — the process just
 * disappears. Show a modal with the log path so the next field test produces a
 * report instead of a shrug.
 */
function reportFatal(kind: string, err: unknown): void {
  logger.error('main', kind, err);
  if (BrowserWindow.getAllWindows().length > 0) return;
  void app
    .whenReady()
    .then(() => {
      try {
        dialog.showErrorBox(
          'ArenaBrain failed to start',
          `${messageOf(err)}\nLog: ${logger.filePath}`,
        );
      } catch {
        // headless / no display — the log file is still on disk
      }
      app.quit();
    })
    .catch(() => {
      app.quit();
    });
}

process.on('uncaughtException', (err) => {
  reportFatal('uncaughtException', err);
});

process.on('unhandledRejection', (reason) => {
  reportFatal('unhandledRejection', reason);
});

app.on('render-process-gone', (_event, contents, details) => {
  logger.error('main', 'render-process-gone', {
    url: contents.getURL(),
    reason: details.reason,
    exitCode: details.exitCode,
  });
});

app.on('child-process-gone', (_event, details) => {
  logger.error('main', 'child-process-gone', {
    type: details.type,
    reason: details.reason,
    exitCode: details.exitCode,
  });
});

app.on('web-contents-created', (_event, contents) => {
  contents.on('did-fail-load', (_e, errorCode, errorDescription, validatedURL, isMainFrame) => {
    logger.error('main', 'did-fail-load', {
      errorCode,
      errorDescription,
      validatedURL,
      isMainFrame,
    });
  });
  contents.on('preload-error', (_e, preloadPath, error) => {
    logger.error('main', 'preload-error', { preloadPath, error });
  });
});

/**
 * Hard ceiling on how long a quit may take before we stop being polite.
 *
 * This is the safety net for the field blocker. Any single stuck async handle —
 * an SSE socket still held open by companionServer, a tesseract worker thread
 * that never settles, a pending poller timer — used to be enough to leave
 * ArenaBrain.exe alive forever with no window and no taskbar entry, which is
 * exactly what made the NSIS installer refuse to overwrite it. After this
 * timeout we exit unconditionally.
 */
const FORCE_EXIT_MS = 3000;

const gotLock = app.requestSingleInstanceLock();

if (!gotLock) {
  logger.info('main', 'another instance owns the single-instance lock — quitting');
  app.quit();
} else {
  let orchestrator: Orchestrator | null = null;
  let tray: Tray | null = null;
  let overlayWindow: BrowserWindow | null = null;
  let controlWindow: BrowserWindow | null = null;
  /** Set the moment a real quit begins, so window 'close' stops being intercepted. */
  let isQuitting = false;
  let forceExitTimer: ReturnType<typeof setTimeout> | null = null;

  function armForceExit(): void {
    if (forceExitTimer !== null) return;
    forceExitTimer = setTimeout(() => {
      logger.warn('main', 'forced exit after quit timeout');
      app.exit(0);
    }, FORCE_EXIT_MS);
    // unref: a clean shutdown must still exit immediately, not linger for 3s.
    forceExitTimer.unref();
  }

  function destroyWindows(): void {
    for (const win of [overlayWindow, controlWindow]) {
      try {
        if (win !== null && !win.isDestroyed()) win.destroy();
      } catch (err) {
        logger.warn('main', 'destroying a window failed', err);
      }
    }
    overlayWindow = null;
    controlWindow = null;
  }

  function destroyTray(): void {
    try {
      tray?.destroy();
    } catch (err) {
      logger.warn('main', 'destroying the tray failed', err);
    }
    tray = null;
  }

  void app.whenReady().then(async () => {
    // Cross-BUILD guard: requestSingleInstanceLock above only stops a second
    // copy of the SAME install (same userData). The sentinel port + legacy
    // process scan stop the packaged exe and the dev build from running over
    // each other — two overlays overlap on screen and paint into each
    // other's OCR regions.
    const sentinel = await acquireSentinel();
    // Everything that IS us: the main process plus every Electron helper, all
    // of which share the ArenaBrain.exe image name once packaged. Omitting the
    // helpers made the scan report our own children as a rival install.
    const ownPids = app.isPackaged
      ? [process.pid, ...app.getAppMetrics().map((m) => m.pid)]
      : [];
    const foreignPids =
      sentinel.status === 'acquired' ? await packagedAppPids(ownPids) : [];
    const legacyRunning = foreignPids.length > 0;
    if (sentinel.status === 'other-instance' || legacyRunning) {
      logger.warn('main', 'another ArenaBrain is already running — quitting', {
        sentinel: sentinel.status,
        legacyRunning,
        // the evidence, so a false positive is diagnosable from the log alone
        foreignPids,
        ownPids,
      });
      try {
        dialog.showErrorBox(
          'ArenaBrain is already running',
          'Another ArenaBrain (a different install or the dev build) is already running.\n' +
            'Two overlays fight over the same screen and corrupt each other’s card reads.\n' +
            'Close the other one first.',
        );
      } catch {
        // headless — the log line is enough
      }
      try {
        sentinel.server?.close();
      } catch {
        // best effort
      }
      app.quit();
      return;
    }
    if (sentinel.status === 'foreign-port') {
      logger.warn(
        'main',
        'sentinel port busy with a non-ArenaBrain service — continuing without cross-build protection',
      );
    } else {
      logger.info('main', 'cross-build single-instance sentinel acquired');
    }

    try {
      const settings = new SettingsStore();
      registerSettingsIpc(settings);
      logger.info('main', 'settings loaded', settings.get());

      const overlay = createOverlayWindow();
      const control = createControlWindow();
      overlayWindow = overlay;
      controlWindow = control;

      const resourcesRoot = app.isPackaged
        ? process.resourcesPath
        : join(app.getAppPath(), '..', '..');
      logger.info('main', 'windows created', { resourcesRoot });

      orchestrator = new Orchestrator({
        overlayWindow: overlay,
        controlWindow: control,
        settings,
        appPaths: { userData: app.getPath('userData'), resourcesRoot },
        logger,
      });
      orchestrator.start();
      logger.info('main', 'orchestrator started');

      const showControl = (): void => {
        if (control.isDestroyed()) return;
        if (control.isMinimized()) control.restore();
        control.show();
        control.focus();
      };

      const iconPath = resolveTrayIconPath({
        isPackaged: app.isPackaged,
        resourcesPath: process.resourcesPath,
        appPath: app.getAppPath(),
      });
      tray = createAppTray({
        iconPath,
        onShowControl: showControl,
        onToggleOverlay: () => {
          if (overlay.isDestroyed()) return;
          const visible = overlay.isVisible();
          logger.info('main', `tray toggle overlay -> ${visible ? 'hidden' : 'visible'}`);
          if (visible) overlay.hide();
          else overlay.showInactive();
        },
        onQuit: () => {
          logger.info('main', 'quit requested from the tray menu');
          app.quit();
        },
      });
      if (tray === null) {
        // Not fatal, but it IS the loss of the guaranteed escape hatch, so it is
        // logged loudly — and the control-window close handler below falls back
        // to "closing quits" so the app can never become unreachable.
        logger.error('main', 'tray icon unavailable — falling back to close-to-quit', { iconPath });
      } else {
        logger.info('main', 'tray created', { iconPath });
      }

      ipcMain.removeAllListeners(IPC.appQuit);
      ipcMain.on(IPC.appQuit, () => {
        logger.info('main', 'quit requested from the control panel');
        app.quit();
      });

      /**
       * Close-to-tray, but ONLY when there is a tray.
       *
       * With a tray icon the control window is just a view: hiding it keeps
       * ArenaBrain running in the background (the point of an overlay) while the
       * tray menu guarantees the user can always show it again or quit. Because
       * neither window is ever really closed in that state, 'window-all-closed'
       * cannot fire and strand the app — and if something does destroy both
       * windows, 'window-all-closed' still quits.
       *
       * Without a tray, hiding would recreate the exact bug this change exists
       * to kill: a running process with no window and no taskbar entry. So when
       * createAppTray returned null we let the close through and quit.
       */
      control.on('close', (event) => {
        if (isQuitting) return;
        if (tray === null) return;
        event.preventDefault();
        control.hide();
        logger.info('main', 'control window hidden to tray (use the tray menu to quit)');
      });

      control.on('closed', () => {
        if (isQuitting) return;
        logger.info('main', 'control window closed — quitting');
        app.quit();
      });

      app.on('second-instance', () => {
        logger.info('main', 'second instance launched — focusing control window');
        showControl();
      });
    } catch (err) {
      reportFatal('startup failed', err);
    }
  });

  app.on('window-all-closed', () => {
    app.quit();
  });

  app.on('before-quit', () => {
    if (isQuitting) return;
    isQuitting = true;
    logger.info('main', 'before-quit — stopping orchestrator');
    try {
      orchestrator?.stop();
    } catch (err) {
      logger.error('main', 'orchestrator stop failed', err);
    }
    orchestrator = null;
    destroyTray();
    // The overlay is frameless and skipTaskbar: nothing else will ever close it,
    // and while it lives the process lives. Destroy it explicitly rather than
    // hoping every subsystem released its handles.
    destroyWindows();
    armForceExit();
  });

  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
    // idempotent — belt and braces if something quit without before-quit firing
    destroyTray();
    destroyWindows();
    armForceExit();
    logger.info('main', 'will-quit');
  });
}
