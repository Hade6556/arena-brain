import { contextBridge, ipcRenderer } from 'electron';
import type { IpcRendererEvent } from 'electron';
import { IPC } from '@arena-brain/shared';
import type {
  AppSettings,
  CompanionInfo,
  DiagnosticsSnapshot,
  OverlayViewModel,
  PreloadApi,
  ReplayControlPayload,
} from '@arena-brain/shared';

const api: PreloadApi = {
  onVmUpdate(cb: (vm: OverlayViewModel) => void): () => void {
    const listener = (_event: IpcRendererEvent, vm: OverlayViewModel): void => cb(vm);
    ipcRenderer.on(IPC.vmUpdate, listener);
    return () => {
      ipcRenderer.removeListener(IPC.vmUpdate, listener);
    };
  },
  getSettings(): Promise<AppSettings> {
    return ipcRenderer.invoke(IPC.settingsGet) as Promise<AppSettings>;
  },
  setSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
    return ipcRenderer.invoke(IPC.settingsSet, patch) as Promise<AppSettings>;
  },
  setInteractive(interactive: boolean): void {
    ipcRenderer.send(IPC.interactivitySet, interactive);
  },
  replayControl(payload: ReplayControlPayload): Promise<void> {
    return ipcRenderer.invoke(IPC.replayControl, payload) as Promise<void>;
  },
  openRecordings(): void {
    ipcRenderer.send(IPC.recordingsOpen);
  },
  getDiagnostics(): Promise<DiagnosticsSnapshot> {
    return ipcRenderer.invoke(IPC.diagnosticsGet) as Promise<DiagnosticsSnapshot>;
  },
  tailLogs(lines?: number): Promise<string[]> {
    return ipcRenderer.invoke(IPC.logsTail, lines) as Promise<string[]>;
  },
  openLogs(): void {
    ipcRenderer.send(IPC.logsOpen);
  },
  getCompanionInfo(): Promise<CompanionInfo | null> {
    return ipcRenderer.invoke(IPC.companionInfo) as Promise<CompanionInfo | null>;
  },
  quitApp(): void {
    ipcRenderer.send(IPC.appQuit);
  },
};

contextBridge.exposeInMainWorld('arenaBrain', api);
