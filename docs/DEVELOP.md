# Developing on Windows

You have the full git repo with history. Everything below runs natively on Windows.

## 1. Prerequisites

- **Node.js 22 or 24** — https://nodejs.org (LTS is fine)
- **pnpm** — after installing Node, run `corepack enable` in an admin PowerShell
- **Git** — https://git-scm.com
- Optional: VS Code

```powershell
node -v      # v22 or v24
pnpm -v      # 10.x
```

## 2. First run

```powershell
cd arena-brain
pnpm install          # a few minutes: downloads Electron + native modules
pnpm test             # 348 tests should pass
pnpm typecheck        # all 8 packages clean
```

`pnpm install` on Windows pulls the **win32-x64** builds of sharp / node-screenshots
automatically. The `supportedArchitectures` block in the root `package.json` (which exists so the
Mac could cross-build for Windows) is harmless here — you can delete it if you only ever build on
Windows.

## 3. Develop without the game

```powershell
pnpm dev:replay       # terminal 1 — fake Live Client API on :2999, replays a synthetic 3x6 game
pnpm dev:overlay      # terminal 2 — the Electron app, pointed at the same URL as the real game
```

Production code cannot tell the replay server from League — same URL, same payloads. The control
panel's **Replay** tab has play/pause/seek/speed. The **UI Preview** tab renders the overlay with
canned data for pure styling work.

Handy: `$env:ARENA_DEBUG="1"` before `pnpm dev:overlay` logs a line per view-model push.

## 4. Develop with the real game

Just start League (Arena, **Borderless**) and run `pnpm dev:overlay` — the default
`liveClientBaseUrl` already points at Riot's local API on `https://127.0.0.1:2999`.

## 5. Build an installer

```powershell
pnpm --filter @arena-brain/overlay package:win
# -> apps\overlay\release\ArenaBrain-Setup-<version>.exe  (+ Portable)
```

On Windows, `scripts/stage-win.ts` runs against your native platform, so it's simpler than the
Mac cross-build path. The `release-gate` script (`pnpm --filter @arena-brain/overlay release-gate`)
launches the **packaged** app against the replay server and asserts logging, phone mode, and a live
view-model. It discovers the binary per platform — `release\win-unpacked\ArenaBrain.exe` on Windows,
`release/mac*/ArenaBrain.app` on macOS — and tears the process tree down with `taskkill /T` on
Windows, so it runs unmodified on both. **Do not skip this step** — v0.1 shipped broken precisely
because the packaged app was never launched.

## 6. Push to your own GitHub

The repo has a clean history and no remote yet:

```powershell
git remote add origin https://github.com/<you>/arena-brain.git
git push -u origin main
```

Make it **private** if you'd rather not publish a League tool publicly.

## Where things live

| Want to change… | Go to |
|---|---|
| What advice is given | `packages/core/src/engine/` (`scoring.ts`, `goldPlan.ts`, `rules.ts`, `weights.json`) |
| Effect tags driving context rules | `data/tags/augments.yaml`, `data/tags/items.yaml` |
| **OCR screen coordinates** | `data/regions/16x9.json` (the calibration everything hinges on) |
| Shop/round detection | `packages/core/src/state/` (`incomeDetector.ts`, `phaseStateMachine.ts`) |
| Overlay look | `apps/overlay/src/renderer/overlay/`, `styles/overlay.css` |
| Phone page | `apps/overlay/src/renderer/phone/`, `styles/phone.css`, `src/main/companionServer.ts` |
| App wiring (polling, OCR loop, IPC) | `apps/overlay/src/main/orchestrator.ts` |
| Patch data refresh | `pnpm fetch-static` (add `--offline` to rebuild from `data/raw`) |
| **Release data refresh** | `pnpm fetch-static:release` — fetches priors for ALL champions (~5 min, 233 OP.GG calls) and writes `data/snapshots/priors.json` + `augment-tiers.json`. **Required before cutting a release**: without it ~230 champions ship with no stats fallback |

## The one job that unblocks the headline feature

`data/regions/16x9.json` holds **placeholder** coordinates, so the augment offer panel can't name
your offers yet. Play a game with the app running (it auto-records to
`Documents\ArenaBrain\recordings\`), open a `shot-*.png` from a shop phase in any image editor,
read off where the three augment card titles sit as fractions of screen size
(x = pixels ÷ 1920, y = pixels ÷ 1080), and put those in the `augmentName` rectangles. Then verify
offline: drop screenshots into `fixtures/screenshots/` and extend `packages/ocr/test`.

## House rules worth keeping

- **Never display win rates** for Arena augments/items — Riot policy. The view-model schema
  enforces this and `packages/shared/test/policyFirewall.test.ts` fails the build if it's bypassed.
- Only official local APIs + screenshots of your own screen. No injection, no memory reading.
- Keep `packages/core` free of Electron imports so it stays unit-testable.
