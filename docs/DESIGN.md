# BrickBreaker – design and architecture

This document describes how BrickBreaker is put together: the overall
architecture, the game design, the front-end modules, the server and the
security model. For installing and running it see [INSTALL.md](INSTALL.md),
for every setting see [CONFIGURATION.md](CONFIGURATION.md), for playing see
[USAGE.md](USAGE.md) and for the hardening details see [SECURITY.md](SECURITY.md).

## 1. Overview

```
 ┌───────────────────────────── browser ─────────────────────────────┐
 │  Preact UI (menus, HUD, settings, help, top 10, cut-scene player)  │
 │        │ actions / HUD ticks                                        │
 │  GameController ── requestAnimationFrame loop                       │
 │    ├─ InputManager  (keyboard · mouse · touch · gamepad)            │
 │    ├─ AutoPilot     (demo / attract mode)                           │
 │    ├─ Game engine   (fixed 240 Hz steps, deterministic, seeded)     │
 │    │     └─ events ─► AudioEngine (Web Audio synth: music + sfx)    │
 │    └─ Renderer      Renderer2D (Canvas 2D) │ Renderer3D (three.js)  │
 │                         ▲ characters.ts · backgrounds.ts            │
 │  net/api.ts  ── fetch ──┐          net/arcade.ts ◄─ arcade bridge   │
 └─────────────────────────┼──────────────────────────────────────────┘
                           ▼
 ┌────────────── brickbreaker (Go, single static binary) ─────────────┐
 │  embedded front-end (web/dist)  ·  /api/health  ·  /api/config      │
 │  /api/highscores (top 10 per variant × difficulty + overall)        │
 │  config: defaults < file < env < flags   ·   TLS + reload on SIGHUP │
 │  hardening: no_new_privs · Landlock · seccomp-bpf · caps            │
 └─────────────────────────────────────────────────────────────────────┘
```

* The **game runs entirely in the browser**. The server only serves files,
  hands out client defaults and keeps the high-score tables.
* Everything the player sees and hears is **generated in code**: the
  characters, scenes, bricks and effects are vector drawings on a canvas, the
  music and sound effects are synthesised with the Web Audio API. There are no
  image or audio files, which keeps the build small and the art resolution
  independent (it is as sharp on a 4K TV as on a phone).
* The Go binary embeds the built front-end, so one file is the whole game.

## 2. Repository layout

| Path | What |
|------|------|
| `cmd/brickbreaker/` | the server's `main` |
| `internal/config/` | flags, environment, config file, validation |
| `internal/…` | HTTP server, high-score store, rate limiting, hardening |
| `web/embed.go` | `go:embed` of the built front-end (`web/dist`) |
| `web/src/game/` | engine, rules, levels, autopilot, input, settings (no DOM in the engine) |
| `web/src/render/` | layout, 2D renderer, 3D renderer, characters, scenes, cut-scenes |
| `web/src/audio/` | Web Audio engine, music sequencer, song generator, sound effects |
| `web/src/i18n/` | string tables (`en.ts`, `sv.ts`, plus cut-scene and song strings) |
| `web/src/ui/` | Preact screens, HUD, panels, the controller |
| `web/src/net/` | server API client (with offline fallback) and the arcade bridge glue |
| `deploy/` | systemd, SELinux, AppArmor, nginx, arcade launcher catalog entry |
| `scripts/` | certificates (self-signed, Let's Encrypt), install, screenshots |
| `docs/` | this documentation and the screenshots |

## 3. Game design

### 3.1 Tone and cast

BrickBreaker is a homage to *Breakout* (1976) and *Arkanoid* (1986) with a
silly cartoon cast of animals who act like people. The hero does not *become*
the paddle: they carry it over their head like a waiter's tray and sprint
back and forth below the field, which keeps the ball always visible.

* **Heroes:** Rocco the Raccoon, Pip the Penguin, Hedda the Hedgehog and Olle
  the Moose. The hero is purely cosmetic (every hero plays the same, so the
  choice is about personality, not balance).
* **Bosses:** Bruno the Bulldog (level 10), Countess Purrsula (20), Professor
  Hootsworth (30) and the megaboss King Kongo (40), who bought every arcade in
  the world to turn them into banana-themed tax offices.
* **Critters:** bees, bats, crabs, parrots, squirrels, frogs, ducks and snails
  drift through the field as Arkanoid-style enemies and populate the scenes.

### 3.2 Campaign

40 hand-designed levels in seven scenes, each 14 bricks wide:

| Levels | Scene | Boss |
|--------|-------|------|
| 1–5 | Arcade hall | |
| 6–10 | Game room | 10: Bruno the Bulldog |
| 11–15 | Living room | |
| 16–20 | Amusement park | 20: Countess Purrsula |
| 21–25 | Beach | |
| 26–30 | Woods | 30: Professor Hootsworth |
| 31–35 | Jungle | |
| 36–39 | Grand tour (arcade, living room, beach, woods) | |
| 40 | Jungle temple | 40: King Kongo (megaboss, 3 phases) |

Brick maps are strings in `web/src/game/levels.ts` (the legend is at the top
of the file), so levels are easy to read and edit. Beyond level 40 (Survival)
levels are generated from a seed and mirrored for symmetry.

### 3.3 Variants (rulesets)

A `RuleSet` (see `rules.ts`) switches features on and off:

| Variant | Rules |
|---------|-------|
| Arkanoid-ish | capsules, enemies, silver/gold bricks, bosses |
| Classic 1976 | 8 colour rows, no capsules, speed-ups after 4 and 12 hits and at the orange/red rows, paddle halves at the ceiling |
| Progressive | the wall descends; new rows enter at the top (Super Breakout) |
| Cavity | captive balls inside glass bricks are freed when the brick breaks (Super Breakout) |
| Double | two stacked paddles, two balls (Super Breakout) |
| Time Attack | level clock, leftover seconds become points |
| Zen | no lives lost |
| Survival | endless descending rows; a new wave every 45 s |

### 3.4 Difficulty

Six presets in `DIFFICULTY` (`rules.ts`) scale ball speed, paddle width,
lives, capsule frequency, the share of bad capsules, boss health and
aggression, aim assist, enemy rate and the score multiplier, from *Super easy*
(62 % speed, 155 % paddle, 9 lives, ×0.5) to *Insane* (150 % speed, 66 %
paddle, 1 life, ×3).

### 3.5 Progression: XP, stamina and strength

Every level won grants XP (more for bosses, speed and spare lives) and raises
**stamina** and **strength** by 1 (3 after a boss). XP determines the rank
(12 funny ranks). Stamina widens the paddle slightly and shortens the daze
from boss projectiles; strength adds damage against tough/silver bricks and
bosses. The formulas live in `rules.ts` (`levelReward`, `brickDamage`,
`bossDamage`, `stunTime`, `staminaWidth`).

### 3.6 Bosses

A boss has a hit box, a health bar, phases (2, or 3 for King Kongo) and a
small state machine (`enter → idle ⇄ attack/hurt/dizzy → enrage → defeat`).
Bosses throw projectiles on ballistic arcs aimed at the paddle; a hit dazes
the paddle. Three quick hits make a boss dizzy. Kongo summons minions from
phase 2. Each boss has its own entrance and defeat cut-scene.

## 4. Front-end architecture

### 4.1 Engine (`web/src/game/engine.ts`)

* **Deterministic fixed step.** `update(dt)` accumulates real time and runs
  `step()` at 240 Hz (at most 12 steps per frame, then the backlog is
  dropped). This is the loop design of
  [Wizard Pinball](https://github.com/rom/Wizard_Pinball)'s engine; the vector
  helpers (`vec.ts`) are ported from its `geometry.ts`.
* **Ball physics.** Wizard Pinball uses planck.js (Box2D) for its rigid
  bodies. A brick breaker needs perfectly elastic, predictable bounces, so the
  ball uses an axis-separated swept circle-vs-rectangle solver: move along x,
  resolve, move along y, resolve. At 240 Hz the ball moves at most ~6 units
  per step (radius 11), so it never tunnels. The paddle uses the classic
  Arkanoid model where the contact point sets the angle (±62°, softened by aim
  assist on easy levels) plus a little "english" from paddle velocity. The
  ball is never allowed closer than ~17° to horizontal.
* **No DOM, no randomness from outside.** The engine is plain TypeScript with
  a seeded PRNG, which makes it unit-testable (`__tests__/engine.test.ts`
  runs every variant × difficulty and lets the autopilot beat all bosses).
* **Events out.** The engine pushes `GameEvent`s (sound effects with stereo
  pan and pitch, music changes, intensity, boss intro/defeat, level clear,
  game over, victory); the controller routes them to audio and UI.

### 4.2 Rendering

Both renderers implement the same `Renderer` interface (`types.ts`) and can
be swapped at any time with **V**.

* `layout.ts` computes where the 1000×1200 field sits for any viewport:
  side panels in landscape (HUD on the right, a large animated hero on the
  left), a top bar in portrait. The DOM HUD uses the same layout.
* `renderer2d.ts` draws the scene, a framed glass playfield, pre-rendered
  glossy brick sprites (cached per kind/colour/damage/scale), animated sheens,
  balls with trails and glow, the hero carrying a scene-specific paddle
  (skateboard, serving tray, cushion, bumper cart, surfboard, log, vine),
  critters, bosses, projectiles and particles.
* `renderer3d.ts` (three.js) builds the board in 3D: instanced bevelled
  bricks with physically based materials, glossy balls, a 3D paddle, and
  billboards for the characters (drawn by the same `characters.ts` into
  canvas textures). The scene backdrop is the 2D scene on a large textured
  plane.
* `characters.ts` draws every character procedurally in any pose
  (idle, walk, run, carry, cheer, sad, hit, throw, taunt, talk, dance, dizzy,
  victory, defeat, swing, fly) as a pure function of time.
* `backgrounds.ts` paints the seven scenes in layers; static layers are
  cached in off-screen canvases and only the moving parts are redrawn.
* `cutscenes.ts` contains the film sequences (intro, boss intros and defeats,
  level clear, game over, victory, hero select) with camera moves, staging,
  speech bubbles and subtitles in the current language.

### 4.3 Audio

`audio/` is a small Web Audio workstation: a look-ahead step sequencer,
synthesised instruments, a song generator that gives each of the 40 levels
its own deterministic track in the style of its scene, special tracks (title,
boss, megaboss, victory, game over, cut-scene, survival) and cartoon sound
effects with voice limiting. The engine is created lazily on the first user
gesture (browser autoplay rules) and suspends when the page is hidden.

### 4.4 UI

Preact components in `ui/`: title (with an animated hero-select backdrop and
language flags), new-game setup (hero, variant, difficulty, start level,
view), HUD, pause, level-clear card with the stats gained, game over / victory
with top-10 name entry, top-10 tables, settings (language, defaults,
key bindings, themes, colours, quality, accessibility, volumes) and the
built-in help. Menus work with mouse, touch, keyboard (arrow keys) and
gamepad. Sizes are in `vmin`-based units clamped for phones and 4K TVs.

### 4.5 Internationalisation

`i18n/index.ts` is a flat key → string table per language with `{param}`
interpolation and an English fallback. Feature modules contribute their own
tables (cut-scene subtitles, song titles). A unit test enforces that English
and Swedish have the same keys and placeholders. The language is chosen with
the flags on the title screen or in Settings, defaults to the browser
language (or the server's `default-language`), and can be forced with
`?lang=sv`.

### 4.6 Persistence

Settings and the player profile (highest level reached per variant, career
XP, best score, last name used) are stored in `localStorage`, validated field
by field when loaded. High scores go to the server; when it cannot be reached
they are kept locally and the top-10 screen says so.

## 5. Server

The Go server (`cmd/brickbreaker`, `internal/…`) is deliberately small:

* serves the embedded front-end with strict security headers (CSP
  `script-src 'self'`, no inline scripts) and long-lived caching of hashed
  assets;
* `GET /api/health`, `GET /api/config` (client defaults from the server
  configuration), `GET/POST /api/highscores` (top 10 per variant and
  difficulty plus an overall table, validated, plausibility-checked,
  rate-limited and written atomically);
* configuration from defaults, a YAML/JSON file, `BRICKBREAKER_*`
  environment variables and command-line flags, in that order of precedence;
* optional TLS with certificate reload on `SIGHUP`;
* Linux hardening after start-up: `no_new_privs`, Landlock file-system (and,
  where supported, network) rules, a seccomp-bpf allow list and dropped
  capabilities. See [SECURITY.md](SECURITY.md).

## 6. Arcade launcher integration

BrickBreaker is a good citizen of [arcadelauncher](https://github.com/rom/arcadelauncher):

* the catalog entry is in `deploy/arcadelauncher/brickbreaker.json`
  (command line with `{address}`, `{port}`, `{data}`, health path, high-score
  paths, controls in English and Swedish, key map);
* starts fast (static binary, tiny API) and answers `/api/health`;
* a short **Esc** tap pauses the game while a long hold is left to the
  launcher's bridge to return to the arcade; *Back to the arcade* in the menus
  holds Esc for the bridge, so leaving works with mouse and touch too;
* finished runs are POSTed to `/api/highscores`, which the bridge reports to
  the launcher as the end of a round, and the launcher's hall of fame reads
  `/api/highscores?variant=all&difficulty=all`;
* when the bridge freezes the game (boss mode) the page reports itself hidden
  and the game pauses and silences its audio;
* the game reads gamepads natively (`nativeGamepad: true`).

Standalone, *Quit* goes to `-launcher-url` (or `?return=` on the page URL) if
one is configured, and is hidden otherwise.

## 7. Testing

* `go test ./...` – configuration precedence, validation, the score store,
  HTTP handlers and headers, and the hardening in a subprocess.
* `cd web && npx vitest run` – engine (every variant × difficulty, physics
  invariants, the autopilot clearing levels and beating every boss), i18n
  parity, audio generation.
* `scripts/screenshots.mjs` drives the real game in headless Chromium and
  captures the images in `docs/images/`.
