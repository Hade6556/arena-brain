# HUD augment-tray cell fixtures

Real 1920x1080 capture crops of the picked-augment tray (bottom-left of the
ability bar), cut at the calibrated `augmentTray` cell rects from
`src/regions.ts` (34x27px = the top 80% of a 34px tile; grid x=568/609/650,
y=995/1036). Produced by `scripts/calibrate-tray.ts --save-fixtures`; source
frames live in `C:/Users/btixa/Documents/ArenaBrain/recordings/`.

Match them against `data/snapshots/augment-icon-hashes.json` with
`dHash` + `hamming` from `src/iconHash.ts`. Distances below are from the
calibration run (patch 16.15.1 index, bg `#0a1214`, assetTopFraction 0.8);
recommended acceptance: `d <= 12` and second-best-distinct margin `>= 2`.

| file | state | expected nearest entry | d |
| --- | --- | --- | --- |
| `20260804-113248-shot-1019719-r0c0.png` | filled (prismatic starburst) | `DrawYourSword` | 5 |
| `20260804-113248-shot-1019719-r0c1.png` | filled (prismatic sword) | `SymphonyofWar` | 2 |
| `20260804-113248-shot-1019719-r0c2.png` | filled (prismatic gear) | `AndMyAxe`-family, occluded | 15 (no match — see below) |
| `20260804-113248-shot-1019719-r1c0.png` | empty: placeholder glyph | nothing within 18 | — |
| `20260804-113248-shot-1019719-r1c2.png` | empty: dark slot, right half under the portrait ring badge | nothing within 19 | — |
| `20260804-095528-shot-108563-r0c0.png` | empty: placeholder (round-1 tray) | nothing within 18 | — |

Notes for the reader/e2e side:

- Column 2 (`r0c2`) is clipped bottom-right by the champion portrait's gold
  flare — a fixed HUD ornament. Even with the bottom band cropped out its true
  matches run d=11..15, so a c2 read failing ACCEPT=12 is expected some of the
  time; identity should come from repeated frames (or offer context), never by
  loosening the threshold past the noise floor (empty cells sit at d>=18 in a
  14-frame corpus).
- CDragon reuses icon artwork across augments (byte-identical files), so some
  index hashes map to several apiNames (e.g. the shield family
  `BigBrain|MindtoMatter|MountainSoul|NumbToPain`). A tray hash identifies the
  artwork group; the engine disambiguates from what was actually offered.
