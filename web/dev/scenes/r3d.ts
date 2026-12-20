// Dev harness for the three.js renderer (not shipped).
import { Game } from '../../src/game/engine';
import { AutoPilot } from '../../src/game/ai';
import { THEMES } from '../../src/game/settings';
import { CAPSULE_COLOR } from '../../src/game/capsules';
import { BRICK_H, BRICK_TOP, BRICK_W, POWERUPS, type Brick, type BrickKind, type HeroId, type ParticleKind, type RenderOptions, type SceneId } from '../../src/game/types';
import { Renderer3D } from '../../src/render/renderer3d';

const p = new URLSearchParams(location.search);
const host = document.getElementById('host')!;
const W = Number(p.get('w') ?? innerWidth);
const H = Number(p.get('h') ?? innerHeight);
host.style.width = `${W}px`;
host.style.height = `${H}px`;
const level = Number(p.get('level') ?? 40);
const sceneOverride = p.get('scene') as SceneId | null;
const theme = THEMES.find((t) => t.id === p.get('theme')) ?? THEMES[0];
const opts: RenderOptions = {
  theme,
  quality: (p.get('q') ?? 'high') as RenderOptions['quality'],
  showFps: false,
  reduceMotion: p.get('rm') === '1',
  colorBlind: false,
  heroTint: p.get('tint') ?? '',
  t: (k) => k,
};

const game = new Game({ variant: 'arkanoid', difficulty: 'normal', hero: (p.get('hero') ?? 'rocco') as HeroId, startLevel: level, demo: true, seed: 7, skipCutscenes: true });
const pilot = new AutoPilot(0.1);
const r = new Renderer3D(host);
r.resize(W, H, Number(p.get('dpr') ?? 1));
const s = game.state;

function showcase() {
  const kinds: BrickKind[] = ['normal', 'tough', 'metal', 'gold', 'explosive', 'ice', 'jelly', 'gift', 'captive'];
  const colors = ['#ff4d5e', '#ff9f43', '#ffd93d', '#4cd964', '#3ec7ff', '#4f7cff', '#a66bff', '#ff6bcb'];
  const bricks: Brick[] = [];
  let id = 9000;
  for (let row = 0; row < 7; row++)
    for (let c = 0; c < 14; c++) {
      if (row === 6 && c % 3 === 1) continue;
      const kind = kinds[(c + row * 2) % kinds.length];
      const maxHp = kind === 'metal' ? 4 : kind === 'tough' ? 2 : kind === 'gold' ? 99 : 1;
      const hp = kind === 'metal' ? 1 + ((c + row) % 4) : kind === 'tough' ? 1 + (c % 2) : maxHp;
      bricks.push({ id: id++, x: c * BRICK_W + 2, y: BRICK_TOP + 160 + row * BRICK_H, w: BRICK_W - 4, h: BRICK_H - 4, kind, hp, maxHp, color: colors[(c + row) % colors.length], flash: (c * 7 + row) % 11 === 0 ? 0.8 : 0, alive: true, points: 50, row });
    }
  s.bricks = bricks;
  s.capsules = POWERUPS.slice(0, 6).map((k, i) => ({ id: 500 + i, kind: k, x: 120 + i * 150, y: 760 + (i % 2) * 90, vy: 120, spin: i }));
  s.enemies = [
    { id: 700, kind: 'frog', x: 250, y: 650, vx: 60, vy: 0, r: 22, t: 0, alive: true },
    { id: 701, kind: 'duck', x: 760, y: 600, vx: -60, vy: 0, r: 22, t: 0, alive: true },
  ];
  const kindsP: ParticleKind[] = ['spark', 'shard', 'confetti', 'star', 'smoke', 'feather', 'leaf', 'bubble'];
  for (let i = 0; i < 160; i++) {
    const k = kindsP[i % kindsP.length];
    s.particles.push({ x: 300 + (i % 20) * 22, y: 560 + Math.floor(i / 20) * 14, vx: 0, vy: 0, life: 0.3 + (i % 7) * 0.1, maxLife: 1, color: colors[i % colors.length], size: k === 'smoke' ? 10 : 6, rot: i, vr: 0, kind: k, gravity: 0 });
  }
  s.particles.push({ x: 500, y: 520, vx: 0, vy: -40, life: 0.8, maxLife: 1, color: '#ffd93d', size: 26, rot: 0, vr: 0, kind: 'text', text: '+500 COMBO x12', gravity: 0 });
  s.combo = 12;
  s.shield = 2;
  s.warpOpen = true;
  const p0 = s.paddles[0];
  if (p0) {
    p0.laser = 5;
    p0.x = 430;
  }
  s.lasers = [{ x: 380, y: 800, vy: -900 }, { x: 480, y: 820, vy: -900 }];
  if (s.balls.length < 2 && s.balls[0]) s.balls.push({ ...s.balls[0], id: 99, x: 640, y: 900, vx: 300, vy: -400, fire: true, trail: [] });
  if (s.boss) {
    s.boss.projectiles = (['pin', 'yarn', 'book', 'banana', 'coconut', 'note'] as const).map((k, i) => ({ kind: k, x: 150 + i * 140, y: 470 + (i % 2) * 40, vx: 0, vy: 100, r: 14, rot: i }));
  }
  void CAPSULE_COLOR;
}

const step = 1 / 60;
let simT = 0;
function sim(dt: number) {
  if (sceneOverride) s.scene = sceneOverride;
  game.update(dt, pilot.input(s, simT));
  simT += dt;
}
const simSecs = Number(p.get('sim') ?? 3);
for (let t = 0; t < simSecs; t += step) sim(step);
if (s.phase === 'ready') game.beginPlay?.();
for (let t = 0; t < 0.5; t += step) sim(step);
if (p.get('show')) showcase();
if (sceneOverride) s.scene = sceneOverride;

const frames: number[] = [];
let last = performance.now();
let tt = simT;
function frame() {
  const now = performance.now();
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  if (!p.get('still')) {
    sim(dt);
    tt += dt;
  }
  const a = performance.now();
  r.render(s, tt, opts);
  frames.push(performance.now() - a);
  if (frames.length > 120) frames.shift();
  (window as unknown as { __perf: number }).__perf = frames.reduce((x, y) => x + y, 0) / frames.length;
  (window as unknown as { __ready: boolean }).__ready = true;
  if (!p.get('still') || frames.length < 3) requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
(window as unknown as { __r: Renderer3D }).__r = r;
