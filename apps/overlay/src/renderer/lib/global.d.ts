import type { PreloadApi } from '@arena-brain/shared';

declare global {
  interface Window {
    /** Absent when the page runs outside Electron (plain browser dev). */
    arenaBrain?: PreloadApi;
  }
}

export {};
