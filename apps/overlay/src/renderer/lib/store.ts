import { create } from 'zustand';
import type { OverlayViewModel } from '@arena-brain/shared';

export const EMPTY_VM: OverlayViewModel = {
  status: { liveClient: 'waiting', statsSource: 'none', ocr: 'off' },
  phase: 'UNKNOWN',
  round: { estimate: null, confidence: 'low' },
  me: null,
  enemyIntel: null,
  offerPanel: null,
  goldPlan: null,
  toasts: [],
};

export interface VmState {
  vm: OverlayViewModel;
  /** Wholesale replacement — the main process owns all view-model derivation. */
  hydrate: (vm: OverlayViewModel) => void;
}

export const useVmStore = create<VmState>()((set) => ({
  vm: EMPTY_VM,
  hydrate: (vm: OverlayViewModel) => set({ vm }),
}));
