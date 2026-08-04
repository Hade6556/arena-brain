import { describe, expect, it, vi } from 'vitest';
import { join } from 'node:path';

/**
 * src/main/tray.ts imports electron, which cannot be loaded under plain node,
 * so the module is stubbed. The stub is deliberately faithful to the real API
 * contract that matters here:
 *   - nativeImage.createFromPath() does NOT throw on a bad path, it returns an
 *     empty image
 *   - `new Tray(emptyImage)` is what throws
 * Those two facts are the whole reason createAppTray has to guard.
 */

interface FakeImage {
  empty: boolean;
  isEmpty(): boolean;
}

const trayInstances: FakeTray[] = [];
const builtTemplates: unknown[][] = [];

class FakeTray {
  tooltip: string | null = null;
  contextMenu: unknown = null;
  readonly listeners = new Map<string, () => void>();

  constructor(image: FakeImage) {
    if (image.empty) throw new Error('Failed to load image from path');
    trayInstances.push(this);
  }
  setToolTip(value: string): void {
    this.tooltip = value;
  }
  setContextMenu(menu: unknown): void {
    this.contextMenu = menu;
  }
  on(event: string, handler: () => void): void {
    this.listeners.set(event, handler);
  }
}

vi.mock('electron', () => ({
  nativeImage: {
    createFromPath: (path: string): FakeImage => {
      const empty = !path.endsWith('tray.png');
      return { empty, isEmpty: () => empty };
    },
  },
  Menu: {
    buildFromTemplate: (template: unknown[]): { template: unknown[] } => {
      builtTemplates.push(template);
      return { template };
    },
  },
  Tray: FakeTray,
}));

const { buildTrayMenuTemplate, createAppTray, resolveTrayIconPath, TRAY_TOOLTIP } = await import(
  '../src/main/tray.js'
);

function handlers() {
  return {
    onShowControl: vi.fn(),
    onToggleOverlay: vi.fn(),
    onQuit: vi.fn(),
  };
}

describe('resolveTrayIconPath', () => {
  it('reads from process.resourcesPath when packaged', () => {
    expect(
      resolveTrayIconPath({
        isPackaged: true,
        resourcesPath: '/Apps/ArenaBrain.app/Contents/Resources',
        appPath: '/Apps/ArenaBrain.app/Contents/Resources/app.asar',
      }),
    ).toBe(join('/Apps/ArenaBrain.app/Contents/Resources', 'build', 'tray.png'));
  });

  it('reads from the app path in dev — apps/overlay/build/tray.png', () => {
    expect(
      resolveTrayIconPath({
        isPackaged: false,
        resourcesPath: '/unused',
        appPath: '/repo/apps/overlay',
      }),
    ).toBe(join('/repo/apps/overlay', 'build', 'tray.png'));
  });
});

describe('buildTrayMenuTemplate', () => {
  it('offers show / toggle / separator / quit, in that order', () => {
    const template = buildTrayMenuTemplate(handlers());
    expect(template.map((item) => item.label ?? item.type)).toEqual([
      'Show control panel',
      'Show/hide overlay',
      'separator',
      'Quit ArenaBrain',
    ]);
  });

  it('separates the destructive Quit item from the rest', () => {
    const template = buildTrayMenuTemplate(handlers());
    const quitIndex = template.findIndex((item) => item.label === 'Quit ArenaBrain');
    expect(template[quitIndex - 1]?.type).toBe('separator');
  });

  it('wires each item to its callback', () => {
    const cbs = handlers();
    const template = buildTrayMenuTemplate(cbs);
    for (const item of template) item.click?.(undefined as never, undefined, undefined as never);
    expect(cbs.onShowControl).toHaveBeenCalledTimes(1);
    expect(cbs.onToggleOverlay).toHaveBeenCalledTimes(1);
    expect(cbs.onQuit).toHaveBeenCalledTimes(1);
  });
});

describe('createAppTray', () => {
  it('creates a tray with the tooltip, a context menu and click handlers', () => {
    const cbs = handlers();
    const tray = createAppTray({ ...cbs, iconPath: '/somewhere/build/tray.png' });

    expect(tray).not.toBeNull();
    const fake = tray as unknown as FakeTray;
    expect(fake.tooltip).toBe(TRAY_TOOLTIP);
    expect(TRAY_TOOLTIP).toBe('ArenaBrain');
    expect(fake.contextMenu).not.toBeNull();
    expect([...fake.listeners.keys()].sort()).toEqual(['click', 'double-click']);
  });

  it('shows the control panel on single AND double click', () => {
    const cbs = handlers();
    const tray = createAppTray({ ...cbs, iconPath: '/somewhere/build/tray.png' });
    const fake = tray as unknown as FakeTray;
    fake.listeners.get('click')?.();
    fake.listeners.get('double-click')?.();
    expect(cbs.onShowControl).toHaveBeenCalledTimes(2);
  });

  // The whole point: a broken icon degrades to "no tray", never to a crash on
  // startup. index.ts logs the null and keeps close-to-quit as the fallback.
  it('returns null instead of throwing when the icon cannot be loaded', () => {
    const before = trayInstances.length;
    const tray = createAppTray({ ...handlers(), iconPath: '/nope/missing.png' });
    expect(tray).toBeNull();
    expect(trayInstances.length).toBe(before);
  });

  it('never throws even if Tray construction itself blows up', () => {
    expect(() => createAppTray({ ...handlers(), iconPath: '' })).not.toThrow();
  });
});
