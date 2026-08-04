import { Menu, Tray, nativeImage } from 'electron';
import type { MenuItemConstructorOptions } from 'electron';
import { join } from 'node:path';

/**
 * System-tray presence — the fix for the field blocker.
 *
 * ArenaBrain can legitimately end up running with the overlay as its only
 * visible window, and that window is `frame:false, transparent:true,
 * skipTaskbar:true` — no title bar, no close button, no taskbar entry. With no
 * tray icon and no in-app quit control there was literally no way for a user to
 * stop the process, so ArenaBrain.exe stayed locked and the NSIS installer
 * reported "ArenaBrain cannot be closed" and refused to overwrite it.
 *
 * The tray is therefore a hard requirement, not a nicety: it is the guaranteed
 * reachable surface from which the app can always be quit.
 *
 * Everything here is defensive. A tray that cannot be created must degrade to
 * `null` and be logged by the caller — it must NEVER take startup down with it.
 */

export interface AppTrayOptions {
  onShowControl(): void;
  onToggleOverlay(): void;
  onQuit(): void;
  iconPath: string;
}

export const TRAY_TOOLTIP = 'ArenaBrain';

export interface TrayIconPathEnv {
  isPackaged: boolean;
  /** process.resourcesPath — only meaningful when packaged */
  resourcesPath: string;
  /** app.getAppPath() — apps/overlay in dev */
  appPath: string;
}

/**
 * Where tray.png lives at runtime.
 *
 * Packaged: electron-builder copies apps/overlay/build/ to <resources>/build
 * (see the `extraResources` entry in electron-builder.yml AND
 * electron-builder-mac.yml — both, or the mac release gate would not see it).
 * Dev: app.getAppPath() is apps/overlay, and build/ sits right there.
 *
 * Kept pure and separate from createAppTray so it is unit-testable.
 */
export function resolveTrayIconPath(env: TrayIconPathEnv): string {
  const root = env.isPackaged ? env.resourcesPath : env.appPath;
  return join(root, 'build', 'tray.png');
}

/**
 * The context-menu template. Pure data, so the shape (labels, ordering, the
 * separator before the destructive action) can be asserted in a test without
 * standing up a real Tray.
 */
export function buildTrayMenuTemplate(
  opts: Pick<AppTrayOptions, 'onShowControl' | 'onToggleOverlay' | 'onQuit'>,
): MenuItemConstructorOptions[] {
  return [
    { label: 'Show control panel', click: () => opts.onShowControl() },
    { label: 'Show/hide overlay', click: () => opts.onToggleOverlay() },
    { type: 'separator' },
    { label: 'Quit ArenaBrain', click: () => opts.onQuit() },
  ];
}

/**
 * Creates the tray icon, or returns null if it cannot be created.
 *
 * Returning null (instead of throwing) is deliberate: a missing or corrupt icon
 * file, a platform with no tray, or a headless CI box must not stop the app
 * from starting. The caller logs the null and keeps the "closing the control
 * window quits" fallback so the app stays reachable either way.
 */
export function createAppTray(opts: AppTrayOptions): Tray | null {
  try {
    const image = nativeImage.createFromPath(opts.iconPath);
    // createFromPath does not throw on a missing/unreadable file — it hands back
    // an empty image, and `new Tray(emptyImage)` is what would then throw.
    if (image.isEmpty()) return null;

    const tray = new Tray(image);
    tray.setToolTip(TRAY_TOOLTIP);
    tray.setContextMenu(Menu.buildFromTemplate(buildTrayMenuTemplate(opts)));
    // Windows uses single click, macOS double click — wire both to the same thing.
    tray.on('click', () => opts.onShowControl());
    tray.on('double-click', () => opts.onShowControl());
    return tray;
  } catch {
    return null;
  }
}
