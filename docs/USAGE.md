# Playing BrickBreaker

Everything here is also in the game's built-in help (**H** or the **?**
button), in English and Swedish.

## Starting

Open the game in a browser (by default <http://127.0.0.1:8080/>, see
[INSTALL.md](INSTALL.md)). On the title screen:

* **Play** – choose a hero, a variant, a difficulty, a start level (levels
  unlock as you reach them) and 2D or 3D, then **Start!**
* **Top 10** – the high-score tables, overall or per variant and difficulty.
* **Settings** – language, defaults, keys, themes, colours, quality, sound.
* **Help** – the rules, controls, variants, bricks, power-ups and bosses.
* **Demo** – watch the computer play. The demo also starts by itself when
  the title screen has been idle for a while (configurable). Any key or tap
  ends it.
* The **flags** in the top-right corner switch between English and Swedish
  (hidden during play).

## Controls

| Action | Keyboard (default) | Mouse | Touch | Gamepad |
|--------|-------------------|-------|-------|---------|
| Move | ← → or A D | move | drag anywhere | left stick / D-pad |
| Launch ball, fire laser | Space or ↑ | click | tap | A |
| Pause | P or Esc (tap) | | ⏸ button | Start |
| 2D / 3D view | V | | pause menu | Y |
| Mute | M | | settings | |
| Full screen | F | | title screen | |
| Help | H or F1 | | ? button | |

All keys can be changed in **Settings → Controls** (two keys per action).
In the arcade launcher, *hold* Esc (or Select + Start) to return to the
arcade.

## Rules

* Keep the ball in play and break all bricks to clear a level. Gold bricks
  are indestructible and do not count.
* The point where the ball hits the paddle sets its direction; moving while
  you hit adds spin.
* Bricks broken without touching the paddle build a **combo**; every five
  raise the multiplier (up to ×4).
* Losing the ball costs a life. With no lives left the game is over; a top-10
  score lets you enter your name.

### Bricks

| Brick | Behaviour |
|-------|-----------|
| Normal | one hit |
| Tough | two hits (three from level 21), shows cracks |
| Silver | many hits |
| Gold | indestructible |
| Explosive | destroys its neighbours (chain reactions!) |
| Ice | shatters and slows the ball |
| Jelly | wobbles and speeds the ball up |
| Gift | always drops a capsule |
| Glass | holds a sleeping captive ball (Cavity) |

### Power-up capsules

| Letter | Effect |
|--------|--------|
| E | Expand: wider paddle |
| R | Shrink (bad): narrower paddle |
| C | Catch: the ball sticks; launch to release |
| L | Laser: fire with the launch key |
| S | Slow ball |
| Q | Fast ball (bad) |
| D | Disruption: multiball |
| F | Fireball: burns through bricks for 10 s |
| P | Extra life |
| B | Break: opens a warp gate on the right; ride into it to skip the level |
| M | Magnet: falling balls bend towards the paddle |
| N | Net: a shield catches the next three balls |

Bad capsules have dark stripes.

## Variants

Arkanoid-ish, Classic 1976, Progressive, Cavity, Double, Time Attack, Zen and
Survival – see [DESIGN.md](DESIGN.md#33-variants-rulesets) for the rules.

## Difficulty

Super easy, Easy, Normal, Hard, Super hard and Insane change ball speed,
paddle width, lives, capsule luck, boss strength and the score multiplier.

## Bosses and progression

Every 10th level ends with a boss (Bruno the Bulldog, Countess Purrsula,
Professor Hootsworth) and level 40 with the megaboss King Kongo. Hit them
with the ball or lasers; knock their projectiles away with the ball; three
quick hits make a boss dizzy.

Every level won earns XP and +1 stamina and +1 strength (+3 after a boss).
Stamina gives a slightly wider paddle and shorter dazes; strength cracks
tough bricks and bosses faster. XP raises your rank, from *Rookie Raccoon* to
*Supreme Brick Overlord*.

## Settings

* **General:** language, default difficulty / variant / view, cut-scenes on
  or off, demo when idle, FPS counter, reset progress or settings.
* **Controls:** two keys per action, paddle speed for keyboard play, mouse /
  touch steering on or off.
* **Look:** six themes (Neon Night, Retro 1976, Candy Shop, Forest Floor,
  Deep Ocean, High Contrast), custom ball / paddle / hero colours, graphics
  quality (Low → Ultra for 4K), colour-blind brick patterns, reduced motion,
  screen shake.
* **Sound:** master, music and effects volume, mute.

Settings and progress are stored in the browser on this device.

## URL parameters

| Parameter | Example | Effect |
|-----------|---------|--------|
| `lang` | `?lang=sv` | language |
| `variant`, `difficulty`, `hero`, `view` | `?variant=classic&view=3d` | preselect |
| `autostart=1` (+ `level`) | `?autostart=1&level=10` | skip the menus |
| `demo=1` | `?demo=1&level=33&view=3d` | start in demo mode (`level`, `variant`, `hero` and `view` pin the demo) |
| `return` | `?return=https://arcade.example/` | where *Quit* goes |
