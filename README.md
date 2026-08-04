# arena-brain

A live helper overlay for **League of Legends Arena** (the 3x6 / 2v2 rotating mode, internal name `CHERRY`).
It watches your game through **Riot's official local Live Client Data API** plus lightweight
screen-capture OCR of the augment/anvil offer screens, and shows ranked, explained buy advice
in a transparent always-on-top overlay.

**No injection. No memory reading. No input automation.** The game process is never touched —
this is the same architectural class as Blitz/OP.GG/Arena Assistant overlays and is compatible
with Vanguard. League must run in **Borderless** window mode.

## Riot policy compliance

- Raw **win rates for Arena augments/items are never displayed** (Riot developer policy).
  The UI shows derived tiers, composite scores, average placement and pick rate instead —
  enforced structurally: the renderer can only receive `OverlayViewModel`, whose strict zod
  schema rejects win-rate-shaped fields (see `packages/shared/test/policyFirewall.test.ts`).
- All offer options are always shown **ranked with reasons** — the tool highlights, never dictates.
- Personal-use tool. If you ever distribute it, register it on the Riot Developer Portal.

## Layout

| Path | What |
|---|---|
| `packages/shared` | Frozen contracts: types, zod schemas, economy constants |
| `packages/core` | Pure TS brain: API clients, state/phase/round tracking, scoring engine |
| `packages/ocr` | Screen capture → preprocess → tesseract → fuzzy match against catalogs |
| `packages/replay` | JSONL replay format + playback clock |
| `apps/overlay` | The Electron app (transparent overlay + control panel) |
| `apps/replay-server` | Fake `https://127.0.0.1:2999` for development without the game |
| `tools/recorder` | Run on the gaming PC: records real games (JSONL + screenshots) |
| `tools/fetch-static` | Refresh patch catalogs (DDragon/CDragon) + OP.GG stat snapshots |
| `data/` | Bundled snapshots, curated augment/item effect tags, OCR region presets |
| `fixtures/` | Synthetic replay + OCR regression corpus |

## Development (any OS, no game needed)

```bash
pnpm install
pnpm test                    # everything: engine fixtures, OCR corpus, policy firewall
pnpm fetch-static -- --offline   # build catalogs from bundled data/raw fixtures
pnpm dev:replay              # fake Live Client API on :2999 replaying a synthetic 3x6 game
pnpm dev:overlay             # Electron overlay pointed at it (identical URL as the real game)
```

## On the gaming PC (Windows)

1. League settings → Video → Window Mode: **Borderless**.
2. Record a real Arena evening: `pnpm --filter @arena-brain/recorder start` — produces a
   replay JSONL + screenshot corpus for OCR calibration.
3. Package the overlay: `pnpm --filter @arena-brain/overlay package:win`, install, play.
   Hotkeys: force-scan `Ctrl+Shift+S`, toggle overlay `Ctrl+Shift+O`, kill switch `Ctrl+Shift+X`.

## Data sources

- Live game: `https://127.0.0.1:2999/liveclientdata/*` (official, local, self-signed cert).
- Pre-game: LCU champ-select session (lockfile auth) to prefetch stats.
- Static: DDragon `item.json` (map 30), CommunityDragon `cdragon/arena/en_us.json`.
- Stats priors: OP.GG arena endpoints (cached 24h, bundled snapshot fallback; the app
  works stats-free if unavailable).

Known limitation: augment/anvil **offers** are not exposed by any Riot API — they are read
from your own screen via OCR of three small fixed regions during shop phases only.
