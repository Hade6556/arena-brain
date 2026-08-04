# ArenaBrain on Windows — v0.2.1

## If a previous version won't close ("ArenaBrain cannot be closed")

v0.1/v0.2 could be left running with no window you could close and nothing in the taskbar
(the overlay is frameless + hidden from the taskbar, and there was no tray icon). The installer
then refuses to overwrite the locked `.exe`. To clear it:

- **PowerShell:** `Stop-Process -Name ArenaBrain -Force`
- **or Task Manager** (`Ctrl+Shift+Esc`) → Details tab → every `ArenaBrain.exe` → End task.
- **or** just run `ArenaBrain-Portable-0.2.1.exe`, which needs no install at all.

**Fixed in v0.2.1:** there is now a **system-tray icon** (right-click → *Quit ArenaBrain*), a
**Quit ArenaBrain** button in the control panel, and a 3-second force-exit safety net so the
process can never survive a quit.


## What changed since v0.1 (the build that failed)

| Symptom you hit | Cause | Fix in v0.2 |
|---|---|---|
| Overlay "invisible" all game | First death latched phase=COMBAT forever, and COMBAT = 15% opacity | Death only means combat *while dead*; respawn recovers. Opacity floor is now 0.55, shop = 100% + amber highlight |
| Appeared once near the end | A late gold tick happened to match the exact `+2500` shop trigger | Tolerant income windows (450–700 / 2400–3000, across up to 2 ticks) |
| "Only mock data" | You were looking at the control panel's Scenarios preview | Tab renamed **"UI Preview (mock data)"** with a warning banner |
| Status never changed | It was three 8px dots, two of them the same grey | Now readable text chips: **LIVE / WAITING / WRONG MODE**, phase, OCR, stats, round, patch |
| Camera edge-scroll broke | Overlay sat flush against the screen edge and grabbed the cursor on hover | Window inset 28px from every edge; hover no longer captures the mouse |
| No way to tell what went wrong | No logs, no crash handler, ~20 silent failures | Log file + crash dialogs + a **Diagnostics tab** |

Also new: **Phone mode** (below), lazy-loaded native modules (a native failure now degrades instead
of silently killing the app), and a packaged-app release gate — v0.2 was actually launched and
verified end-to-end before shipping, which never happened for v0.1.

## Install

1. Download, unzip, run `ArenaBrain-Setup-0.2.0.exe` → SmartScreen: **More info → Run anyway**.
2. Launch ArenaBrain, queue Arena, play. No terminals, no setup.

## Option A — in-game overlay (Borderless)

League → Settings → Video → **Window Mode: Borderless**. The overlay stays readable the entire
game now. Hotkeys: `Ctrl+Shift+S` force-scan · `Ctrl+Shift+O` hide/show · `Ctrl+Shift+X` kill switch.

## Option B — phone mode (if Borderless stutters on your PC)

Because Borderless costs you FPS: keep League in **Exclusive Fullscreen** and read the advice on
your phone instead.

1. In ArenaBrain's control panel → Settings → **Phone mode** → enable.
2. Windows Firewall will ask once → **Allow** (Private networks).
3. The panel shows a URL like `http://192.168.1.23:17878` — open it on your phone (same Wi-Fi).
4. The phone page shows the same live advice, always at full brightness, and reconnects on its own.

It serves read-only game advice on your home network only.

## If something looks wrong

Control panel → **Diagnostics** tab: live status, counters (polls / UI pushes / scans), the last 5
connection errors, and the log tail. Hit **Open logs folder** and send me
`%APPDATA%\ArenaBrain\logs\main.log` — that file alone should now explain any failure.

## Still expected to be imperfect

The **augment offer panel** still can't name your offers — the OCR screen regions in
`data/regions/16x9.json` are placeholder coordinates. v0.2 fixes the scanner so it *runs* (it now
scans every 4s looking for a shop, and speeds to 900ms once it finds one); accuracy needs
calibration against your real 1080p screen.

**To unlock it:** play a couple of games, then zip `Documents\ArenaBrain\recordings\` and send it
back. The screenshots in there let me set the real coordinates, verify the live Arena payload
shape, and tune the income windows against your actual gold curve.

## Verified before shipping (release gate, 9/9)

no static native imports in the main bundle · replay server reachable · packaged app launches ·
log file written · phone `/healthz` 200 · SSE delivers a live view-model with real advice ·
phone page served · clean shutdown.
