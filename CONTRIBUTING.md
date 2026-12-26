# Contributing

Thanks for looking. This is a small app and it stays small on purpose.

## Setup

```bash
npm install
npm start          # build and run the app
npm run typecheck  # type-check main, core, preload, and renderer
npm run lint       # run Oxlint
npm run core:test  # smoke test of the file logic, no GUI, no writes
```

Node 22. Works on macOS/Linux for everything except actually driving the game:
`npm run core:test` skips the live checks when there's no KovaaK's install, and
`src/core/kovaaks.ts` is plain Node so it can be reasoned about anywhere. Any
change that touches how the game reads a file has to be tried on Windows with
KovaaK's installed before it ships.

## Ground rules

- **Lightweight TypeScript + esbuild, no UI framework.** The renderer is plain
  HTML/CSS/TS bundled with `esbuild` (`scripts/build.js`) into `out/`.
- **No new runtime dependencies** without saying why in the PR. The app ships
  with one runtime dependency (`electron-updater`) and that is a feature.
- **All filesystem and game access lives in main.** `src/preload.ts` is the whole
  renderer→main surface (typed in `src/shared/types.ts`); the renderer never
  touches `fs` or `child_process`.
- **Writes go through `src/core/fsatomic.ts`.** The game re-reads these files at
  moments we don't control, so a torn write is a real bug, not a theoretical one.
- **Don't guess at game behaviour, verify it.**
- **Adding a theme field?** Add one row to `THEME_FIELDS` in `kovaaks.ts` and
  both directions (theme file → preset, preset → proxy theme file) come free.
  The round-trip check in `selftest.ts` fails if a row only maps one way.

## Style

Two-space indent, single quotes, no semicolons — match the file you're in.
`.editorconfig` covers the mechanical part.

`npm run lint` runs Oxlint (`.oxlintrc.json`), split by environment: main,
preload, core, and scripts get Node globals; the renderer gets browser globals
only. `npm run typecheck` checks `tsconfig.node.json` and `tsconfig.renderer.json`
separately to enforce that same boundary at compile time.

The renderer is organized as ES modules (`src/renderer/renderer.ts` entry point,
with one module per page plus `src/renderer/shared.ts` for shared UI helpers).

## Pull requests

- Branch off `main`, one topic per PR.
- Conventional commit subjects (`feat:`, `fix:`, `docs:`, `chore:`, `feat!:` for
  breaking).
- CI runs `typecheck`, `lint`, `build:prod`, and `core:test` on Linux and Windows;
  it has to be green.
- Say what you tested, and whether you tested it against a real KovaaK's install.

## Layout

| Path | What |
|---|---|
| `src/shared/types.ts` | Shared domain types and IPC contract (`KovaApi`) |
| `src/core/kovaaks.ts` | Pure Node file logic: detect / read / diff / apply |
| `src/core/presets.ts` | The local preset store |
| `src/core/fsatomic.ts` | Atomic writes |
| `src/core/history.ts`, `progress.ts` | The stats folder: sessions, bests, rank odds |
| `src/core/clipper.ts` | Autoclipper trimming (ffmpeg arguments) |
| `src/core/companion.ts` | The stream overlay's setup payload |
| `src/main.ts` | Electron main, owns filesystem, game, OBS and kova access |
| `src/preload.ts` | The entire renderer↔main IPC surface |
| `src/renderer/` | The UI, one ES module per page |
| `scripts/build.js` | esbuild bundler for main, preload, renderer, and tests |
| `scripts/release.js` | Release driver — see README |
| `scripts/draw-icons.js` | Draws `app.ico` and the tray icons |
| `scripts/build-ffmpeg.sh` | The autoclipper's cut-only ffmpeg |

The README explains how releases work and why the
release script does things in the order it does.
