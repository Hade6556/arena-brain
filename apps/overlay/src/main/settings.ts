import { EventEmitter } from 'node:events';
import Store from 'electron-store';
import { ipcMain } from 'electron';
import { DEFAULT_SETTINGS, IPC } from '@arena-brain/shared';
import type { AppSettings, HotkeySettings } from '@arena-brain/shared';

/** Payload of the SettingsStore 'change' event. */
export interface SettingsChangeEvent {
  next: AppSettings;
  /** only the keys whose value actually differs from the previous settings */
  changed: (keyof AppSettings)[];
}

function hotkeysDiffer(a: HotkeySettings, b: HotkeySettings): boolean {
  const keys = new Set<keyof HotkeySettings>([
    ...(Object.keys(a) as (keyof HotkeySettings)[]),
    ...(Object.keys(b) as (keyof HotkeySettings)[]),
  ]);
  for (const key of keys) {
    if (a[key] !== b[key]) return true;
  }
  return false;
}

function diffSettings(prev: AppSettings, next: AppSettings): (keyof AppSettings)[] {
  const keys = new Set<keyof AppSettings>([
    ...(Object.keys(prev) as (keyof AppSettings)[]),
    ...(Object.keys(next) as (keyof AppSettings)[]),
  ]);
  const changed: (keyof AppSettings)[] = [];
  for (const key of keys) {
    if (key === 'hotkeys') {
      if (hotkeysDiffer(prev.hotkeys, next.hotkeys)) changed.push(key);
    } else if (!Object.is(prev[key], next[key])) {
      changed.push(key);
    }
  }
  return changed;
}

/**
 * Persisted app settings.
 *
 * Emits 'change' with { next, changed } so subsystems can react to exactly the
 * keys that moved (restart the poller only when pollIntervalMs changed, rebind
 * hotkeys only when hotkeys changed, ...) instead of tearing everything down.
 */
export class SettingsStore extends EventEmitter {
  private readonly store: Store<AppSettings>;

  constructor() {
    super();
    this.store = new Store<AppSettings>({ name: 'settings', defaults: DEFAULT_SETTINGS });
  }

  get(): AppSettings {
    const raw = this.store.store;
    return {
      ...DEFAULT_SETTINGS,
      ...raw,
      hotkeys: { ...DEFAULT_SETTINGS.hotkeys, ...raw.hotkeys },
    };
  }

  set(patch: Partial<AppSettings>): AppSettings {
    const current = this.get();
    const next: AppSettings = {
      ...current,
      ...patch,
      hotkeys: { ...current.hotkeys, ...(patch.hotkeys ?? {}) },
    };
    this.store.store = next;

    const changed = diffSettings(current, next);
    if (changed.length > 0) {
      const event: SettingsChangeEvent = { next, changed };
      // a listener must never take the settings write down with it
      try {
        this.emit('change', event);
      } catch {
        // swallowed on purpose: `next` is already persisted
      }
    }
    return next;
  }
}

export function registerSettingsIpc(settings: SettingsStore): void {
  ipcMain.handle(IPC.settingsGet, () => settings.get());
  ipcMain.handle(IPC.settingsSet, (_event, patch: Partial<AppSettings>) => settings.set(patch));
}
