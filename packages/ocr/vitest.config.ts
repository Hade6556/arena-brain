import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    /*
     * Known tesseract.js internal noise, not a test defect: disposing the
     * engine while a recognize is in flight (exactly what the settle-on-
     * dispose e2e pins) makes tesseract's queue drain call postMessage on the
     * already-terminated worker. The rejection happens inside tesseract's own
     * promise chain where our code cannot attach a handler. Everything OUR
     * API returns settles correctly — that is what the test asserts.
     */
    onUnhandledError(error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes("reading 'postMessage'")) return false;
      return;
    },
  },
});
