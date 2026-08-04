/**
 * Renders preview.html in the project's own Electron/Chromium and writes a PNG,
 * so overlay CSS can be eyeballed without launching a game.
 *
 * Usage: electron scripts/preview/shot.cjs <out.png>
 */
const { app, BrowserWindow } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

const out = process.argv[2] || path.join(__dirname, 'preview.png');

app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1560,
    height: 400,
    show: false,
    backgroundColor: '#1d2733',
    webPreferences: { offscreen: true },
  });

  await win.loadFile(path.join(__dirname, 'preview.html'));
  // let fonts/layout settle before capturing
  await new Promise((r) => setTimeout(r, 900));

  const image = await win.webContents.capturePage();
  fs.writeFileSync(out, image.toPNG());
  console.log(`wrote ${out}`);
  app.quit();
});

