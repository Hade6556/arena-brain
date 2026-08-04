import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));

// Only native/heavy deps stay external (required from node_modules at runtime
// in the packaged app). Everything pure-JS — including workspace packages and
// electron-store — is bundled into out/main so the staged app ships without it.
const nativeExternals = ['sharp', 'node-screenshots', 'tesseract.js'];

export default defineConfig({
  main: {
    build: {
      externalizeDeps: false,
      rollupOptions: {
        external: nativeExternals,
      },
    },
  },
  preload: {
    build: {
      externalizeDeps: false,
      rollupOptions: {
        external: nativeExternals,
      },
    },
  },
  renderer: {
    plugins: [react()],
    build: {
      rollupOptions: {
        input: {
          overlay: resolve(here, 'src/renderer/overlay.html'),
          control: resolve(here, 'src/renderer/control.html'),
          // phone mode: served over the LAN by src/main/companionServer.ts
          phone: resolve(here, 'src/renderer/phone.html'),
        },
      },
    },
  },
});
