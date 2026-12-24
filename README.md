# BrickBreaker

*Animals. Paddles. Absolutely no dignity.*

A brick-breaking game in the spirit of the 1976 wall-and-paddle classic and
its 1986 capsule-catching successors, starring a crew of animals who behave
suspiciously like people. Rocco the raccoon, Pip the penguin, Hedda the
hedgehog and Olle the moose carry the paddle through 40 levels and seven
scenes. Along the way they meet a bouncer bulldog, a ringmistress cat, a
professor owl and, at the very end, King Kongo.

It runs in any modern browser, on phones, tablets, desktops and 4K TVs. A
single hardened Go binary serves it, and it fits straight into
[arcadelauncher](https://github.com/rom/arcadelauncher).

![Title screen](docs/images/title.jpg)

| | |
|---|---|
| ![Arcade hall, 2D](docs/images/arcade-2d.jpg) | ![Beach, 2D demo](docs/images/gameplay-2d.jpg) |
| ![Boss intro cut-scene (Swedish)](docs/images/boss-intro.jpg) | ![Boss fight in 3D](docs/images/boss-3d.jpg) |
| ![Jungle in 3D](docs/images/jungle.jpg) | ![New game: hero and variant](docs/images/setup.jpg) |
| ![Built-in help (Swedish)](docs/images/help-sv.jpg) | <img src="docs/images/phone.jpg" alt="Phone, portrait" width="260"> |

## Features

- **40 levels, seven scenes:** arcade hall, game room, living room, amusement
  park, beach, woods and jungle, plus a grand tour.
- **Bosses:** a boss every 10 levels and the megaboss **King Kongo** at
  level 40. Every boss has its own phases, attacks and animated intro and
  defeat cut-scenes.
- **Progression:** every level you clear earns XP, **stamina** (a wider
  paddle) and **strength** (harder hits). Beating a boss gives a bigger
  boost, and XP raises your rank from *Rookie Raccoon* upwards.
- **Variants,** chosen at the start:
  - *Arkanoid-ish:* capsules, critters, silver and gold bricks.
  - *Classic 1976:* eight colour rows, the ball speeds up, and the paddle
    halves when the ball hits the ceiling.
  - *Progressive:* the wall creeps down.
  - *Cavity:* trapped balls.
  - *Double:* two paddles.
  - *Time Attack*, *Zen* and *Survival*.
- **Six difficulties:** super easy, easy, normal, hard, super hard and
  insane.
- **Power-ups:** 12 capsules, among them laser, catch, multiball, expand,
  slow, fireball and warp, plus a few nasty ones.
- **Characters:** hand-built, highly detailed animated characters with
  poses, walk cycles, blinking, talking and reactions. There are film-style
  cut-scenes for the intro, boss intros, boss defeats, game over and the
  victory finale.
- **2D and 3D views:** switch at any time with V. The 3D view uses three.js.
- **Music and sound:** a different synthesized soundtrack for every level,
  with tempo and layers that react to the action, special boss, megaboss,
  victory and game-over themes, and 35 sound effects. Everything is
  generated in the browser, so there are no audio files.
- **English and Swedish:** pick a flag in the top right corner or in Settings.
- **Top 10:** a high-score list kept by the server, with a local fallback.
- **Demo mode:** it starts after idling on the title screen, or with
  `?demo=1`.
- **Built-in help** covering rules, controls, variants, difficulty, bricks,
  power-ups, bosses and progression.
- **Settings:** rebind keys, pick a colour theme (neon, retro, candy, forest,
  ocean or high contrast), set ball and paddle colours and the hero tint,
  choose graphics quality, turn on reduced motion or colour-blind help,
  adjust volumes, and more.
- **Controls:** keyboard, mouse, touch and gamepad.
- **Arcade launcher:** starts from and exits cleanly back to
  [arcadelauncher](https://github.com/rom/arcadelauncher). Hold Esc, use the
  *Quit* button, or press Select + Start on a gamepad.

## Quick start

You need Go 1.24 or newer, Node.js 20 or newer, and GNU make.

```bash
git clone https://github.com/rom/BrickBreaker.git
```

```bash
cd BrickBreaker && make run
```

Then open <http://127.0.0.1:8080/>. To use another port or listen on
every interface:

```bash
./bin/brickbreaker -addr 0.0.0.0 -port 9000
```

The server takes every option either on the command line or from a YAML
config file:

- `./bin/brickbreaker -help` lists the options.
- `-print-config` prints the effective configuration.
- `-write-config` writes a starter config file.

See [CONFIGURATION](docs/CONFIGURATION.md) for details.

## Documentation

| Document | What's in it |
|---|---|
| [docs/USAGE.md](docs/USAGE.md) | How to play: controls, rules, variants, difficulty, bosses, settings, URL parameters |
| [docs/INSTALL.md](docs/INSTALL.md) | Building, systemd, Docker, TLS (self-signed and Let's Encrypt), reverse proxy, arcade launcher, HTTP API |
| [docs/CONFIGURATION.md](docs/CONFIGURATION.md) | Every command-line flag and config file key |
| [docs/SECURITY.md](docs/SECURITY.md) | Hardening: Landlock, seccomp, capabilities, no_new_privs, systemd sandboxing, SELinux and AppArmor policies, CSP |
| [docs/DESIGN.md](docs/DESIGN.md) | Design and architecture: engine, rendering, characters, audio, i18n, server |

## Development

```bash
make dev
```

`make dev` runs the API server and the Vite dev server with hot reload.

```bash
make test
```

`make test` runs the Go tests (including the hardening tests) and the
front-end tests (engine, i18n and audio).

```bash
node scripts/screenshots.mjs http://127.0.0.1:8080/
```

This regenerates the screenshots in `docs/images/`. It needs Playwright and
a running server.

## Licence

GPL-3.0. See [LICENSE](LICENSE).
