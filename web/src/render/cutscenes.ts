// Film sequences ("cutscenes") for BrickBreaker.
//
// Every cutscene is a pure function of time: draw(ctx, w, h, time, cc) paints
// the whole frame – backdrop, staged characters acting, camera moves,
// particles, title cards, letterbox and subtitles (with a speaker portrait).
// Layout is responsive from 9:16 phones to 16:9 TVs: the "stage" is a world
// space ~1050 units wide whose x positions are squeezed on narrow screens.

import type { BossId, CharacterDrawOpts, CharacterId, HeroId, Pose, SceneId } from '../game/types';
import { drawBackground, sceneInfo } from './backgrounds';
import { carryHandsY, characterHeight, characterName, drawCharacter, drawCharacterEx, drawPortrait, type DrawExtras } from './characters';

export type CutsceneId = 'intro' | 'bossIntro' | 'bossDefeat' | 'victory' | 'gameOver' | 'levelClear' | 'heroSelect';

export interface CutsceneContext {
  hero: HeroId;
  boss?: BossId;
  level: number;
  score: number;
  t: (key: string, params?: Record<string, string | number>) => string;
  reduceMotion: boolean;
  quality: 'low' | 'medium' | 'high' | 'ultra';
}

export interface Subtitle {
  start: number;
  end: number;
  speaker: CharacterId;
  key: string;
}

export interface Cutscene {
  id: CutsceneId;
  duration: number;
  subtitles(cc: CutsceneContext): Subtitle[];
  draw(ctx: CanvasRenderingContext2D, w: number, h: number, time: number, cc: CutsceneContext): void;
}

const TAU = Math.PI * 2;
const PI = Math.PI;
const sin = Math.sin;
const cos = Math.cos;
const clamp = (v: number, a: number, b: number): number => (v < a ? a : v > b ? b : v);
const lerp = (a: number, b: number, k: number): number => a + (b - a) * k;
const frac = (v: number): number => v - Math.floor(v);
const rnd = (n: number): number => frac(sin(n * 127.1 + 311.7) * 43758.5453);
const smooth = (k: number): number => {
  const x = clamp(k, 0, 1);
  return x * x * (3 - 2 * x);
};
const easeOut = (k: number): number => 1 - Math.pow(1 - clamp(k, 0, 1), 3);
const easeOutBack = (k: number): number => {
  const x = clamp(k, 0, 1);
  const c1 = 1.70158;
  return 1 + (c1 + 1) * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
};
/** 0..1 progress of time through [a, b] */
const seg = (t: number, a: number, b: number): number => clamp((t - a) / (b - a), 0, 1);
/** smooth keyframes: [[t, v], ...] */
function kf(t: number, keys: [number, number][]): number {
  if (t <= keys[0][0]) return keys[0][1];
  for (let i = 1; i < keys.length; i++) {
    if (t <= keys[i][0]) {
      const [t0, v0] = keys[i - 1];
      const [t1, v1] = keys[i];
      return lerp(v0, v1, smooth((t - t0) / (t1 - t0)));
    }
  }
  return keys[keys.length - 1][1];
}

const DISPLAY = "'Bungee', 'Fredoka', system-ui, 'Segoe UI', sans-serif";
const TEXT = "'Fredoka', system-ui, 'Segoe UI', Roboto, sans-serif";

const BOSS_SCENE: Record<BossId, SceneId> = { bruno: 'gameRoom', purrsula: 'amusementPark', hootsworth: 'woods', kongo: 'jungle' };
const HEROES: HeroId[] = ['rocco', 'pip', 'hedda', 'olle'];
const COLORS: Partial<Record<CharacterId, string>> = {
  rocco: '#ff8a3d',
  pip: '#7fc8ff',
  hedda: '#ff5fae',
  olle: '#4fd6a8',
  bruno: '#ffcf4a',
  purrsula: '#ff4a6a',
  hootsworth: '#e0b060',
  kongo: '#c07bff',
  snail: '#9ad06a',
  bee: '#ffd23a',
  duck: '#ffdf3a',
};

// ---------------------------------------------------------------------------
// Stage
// ---------------------------------------------------------------------------

interface Cam {
  x: number;
  y: number;
  z: number;
  /** screen shake amplitude (px) */
  shake?: number;
}

interface Stage {
  ctx: CanvasRenderingContext2D;
  w: number;
  h: number;
  time: number;
  cc: CutsceneContext;
  /** world -> px */
  k: number;
  /** x squeeze for narrow screens */
  sq: number;
  /** ground line (px) */
  gy: number;
  cam: Cam;
  subs: Subtitle[];
  speaking: Set<CharacterId>;
  lb: number;
  q: number;
  /** cutscene extras each actor was drawn with (so portraits match) */
  extras: Partial<Record<CharacterId, DrawExtras>>;
}

function mkStage(ctx: CanvasRenderingContext2D, w: number, h: number, time: number, cc: CutsceneContext, cam: Cam, subs: Subtitle[]): Stage {
  const a = w / Math.max(1, h);
  const sq = clamp(a / 1.75, 0.5, 1);
  const lb = Math.round(h * (a < 1 ? 0.07 : 0.085));
  const fs = clamp(Math.min(h * 0.03, w * 0.042), 14, 32);
  // keep the feet just above the subtitle panel
  const gy = h - lb - Math.max(h * 0.12, fs * (a < 1 ? 6.6 : 4.9));
  const k = Math.max(0.05, Math.min(w / (1050 * sq), (gy - lb) / 430));
  const speaking = new Set<CharacterId>();
  for (const s of subs) if (time >= s.start && time < s.end - 0.15) speaking.add(s.speaker);
  const q = { low: 0, medium: 1, high: 2, ultra: 3 }[cc.quality] ?? 2;
  const c2 = { ...cam };
  if (cc.reduceMotion) c2.shake = 0;
  return { ctx, w, h, time, cc, k, sq, gy, cam: c2, subs, speaking, lb, q, extras: {} };
}

/** world point -> screen */
function scr(st: Stage, x: number, y: number): { x: number; y: number; s: number } {
  const z = st.cam.z;
  const sh = st.cam.shake ?? 0;
  const jx = sh ? sin(st.time * 71) * sh : 0;
  const jy = sh ? cos(st.time * 83) * sh : 0;
  return {
    x: st.w / 2 + (x - st.cam.x) * st.sq * st.k * z + jx,
    y: st.gy + (y - st.cam.y) * st.k * z + jy,
    s: st.k * z,
  };
}

interface ActOpts {
  pose?: Pose;
  facing?: 1 | -1;
  s?: number;
  t?: number;
  lookX?: number;
  lookY?: number;
  flash?: number;
  extras?: DrawExtras;
  mouthOpen?: number;
  alpha?: number;
  speed?: number;
}

function act(st: Stage, id: CharacterId, x: number, y: number, o: ActOpts = {}): void {
  const p = scr(st, x, y);
  let pose: Pose = o.pose ?? 'idle';
  const talking = st.speaking.has(id);
  if (talking && pose === 'idle') pose = 'talk';
  const opts: CharacterDrawOpts = {
    pose,
    t: o.t ?? st.time,
    facing: o.facing ?? 1,
    scale: p.s * (o.s ?? 1),
    lookX: o.lookX,
    lookY: o.lookY,
    flash: o.flash,
    speed: o.speed,
    mouthOpen: o.mouthOpen ?? (talking && pose !== 'talk' ? 0.15 + 0.6 * Math.abs(sin(st.time * 9.3) * sin(st.time * 3.1 + 0.7)) : undefined),
  };
  const ctx = st.ctx;
  const fadeA = o.alpha !== undefined && o.alpha < 1;
  if (fadeA) {
    if ((o.alpha ?? 0) <= 0.01) return;
    ctx.save();
    ctx.globalAlpha *= o.alpha ?? 1;
  }
  if (o.extras) st.extras[id] = o.extras;
  // detail budget: full detail for the leads, cheaper rendering for the crowd
  const lead = id === st.cc.hero || id === st.cc.boss || talking;
  const maxLod = Math.min(st.q >= 2 ? 2 : st.q, lead ? 2 : 1);
  if (o.extras || maxLod < 2) drawCharacterEx(ctx, id, p.x, p.y, opts, { ...o.extras, maxLod });
  else drawCharacter(ctx, id, p.x, p.y, opts);
  if (fadeA) ctx.restore();
}

function hexA(hex: string, a: number): string {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h[0] + h[0] + h[1] + h[1] + h[2] + h[2] : h, 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a.toFixed(3)})`;
}

function backdrop(st: Stage, scene: SceneId, energy = 0.3, dim = 0): void {
  const { ctx, w, h } = st;
  ctx.save();
  // slight parallax: translate only (scaling would thrash the backdrop cache)
  const px = clamp(-st.cam.x * st.k * 0.08, -w * 0.04, w * 0.04);
  ctx.translate(Math.round(px - w * 0.04), Math.round(-h * 0.02));
  drawBackground(ctx, scene, Math.round(w * 1.08), Math.round(h * 1.04), st.time, { quality: st.cc.quality, reduceMotion: st.cc.reduceMotion, energy });
  ctx.restore();
  // stage floor so every scene has a consistent ground for the actors
  const info = sceneInfo(scene);
  const g = ctx.createLinearGradient(0, st.gy - h * 0.06, 0, h);
  g.addColorStop(0, 'rgba(0,0,0,0)');
  g.addColorStop(0.25, hexA(info.floor, 0.55));
  g.addColorStop(1, hexA(info.floor, 0.95));
  ctx.fillStyle = g;
  ctx.fillRect(0, st.gy - h * 0.06, w, h);
  const g2 = ctx.createLinearGradient(0, st.gy - 2, 0, st.gy + h * 0.05);
  g2.addColorStop(0, hexA(info.accent, 0.18));
  g2.addColorStop(1, hexA(info.accent, 0));
  ctx.fillStyle = g2;
  ctx.fillRect(0, st.gy - 2, w, h * 0.05);
  // vignette
  const v = ctx.createRadialGradient(w / 2, h * 0.45, Math.min(w, h) * 0.3, w / 2, h * 0.5, Math.max(w, h) * 0.75);
  v.addColorStop(0, 'rgba(0,0,0,0)');
  v.addColorStop(1, `rgba(5,0,15,${(0.55 + dim * 0.4).toFixed(3)})`);
  ctx.fillStyle = v;
  ctx.fillRect(0, 0, w, h);
  if (dim > 0) {
    ctx.fillStyle = `rgba(8,4,20,${(dim * 0.5).toFixed(3)})`;
    ctx.fillRect(0, 0, w, h);
  }
}

// ---------------------------------------------------------------------------
// Overlays: letterbox, subtitles, title cards, fades
// ---------------------------------------------------------------------------

function letterbox(st: Stage): void {
  const { ctx, w, h, time } = st;
  const b = st.lb * easeOut(seg(time, 0, 0.7));
  if (b <= 0) return;
  ctx.fillStyle = '#05030a';
  ctx.fillRect(0, 0, w, b);
  ctx.fillRect(0, h - b, w, b);
}

function fade(st: Stage, dur: number, inT = 0.6, outT = 0.5): void {
  const { ctx, w, h, time } = st;
  const a = Math.max(1 - seg(time, 0, inT), seg(time, dur - outT, dur));
  if (a <= 0.001) return;
  ctx.fillStyle = `rgba(4,2,10,${a.toFixed(3)})`;
  ctx.fillRect(0, 0, w, h);
}

function flashFx(st: Stage, at: number, len = 0.35, col = '255,255,255'): void {
  if (st.cc.reduceMotion) return;
  const a = 1 - seg(st.time, at, at + len);
  if (st.time < at || a <= 0) return;
  st.ctx.fillStyle = `rgba(${col},${(a * 0.7).toFixed(3)})`;
  st.ctx.fillRect(0, 0, st.w, st.h);
}

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxW: number): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let cur = '';
  for (const wd of words) {
    const tryL = cur ? cur + ' ' + wd : wd;
    if (ctx.measureText(tryL).width > maxW && cur) {
      lines.push(cur);
      cur = wd;
    } else cur = tryL;
  }
  if (cur) lines.push(cur);
  return lines;
}

function rr(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function lipFlap(time: number): number {
  return 0.15 + 0.6 * Math.abs(sin(time * 9.3) * sin(time * 3.1 + 0.7));
}

/** subtitle panel with the speaker's portrait, name and typed-on text */
function subtitles(st: Stage): void {
  const { ctx, w, h, time, cc } = st;
  const cur = st.subs.filter((s) => time >= s.start && time < s.end);
  if (!cur.length) return;
  const s = cur[cur.length - 1];
  const a = Math.min(seg(time, s.start, s.start + 0.2), 1 - seg(time, s.end - 0.2, s.end));
  const text = cc.t(s.key, { score: cc.score, level: cc.level, hero: characterName(cc.hero) });
  const fs = clamp(Math.min(h * 0.03, w * 0.042), 14, 32);
  const pw = Math.min(w * 0.94, fs * 34);
  const port = fs * 3.4;
  ctx.save();
  ctx.globalAlpha *= a;
  ctx.font = `600 ${fs}px ${TEXT}`;
  const lines = wrapText(ctx, text, pw - port - fs * 2);
  const ph = Math.max(port + fs * 0.6, fs * 1.9 + lines.length * fs * 1.25 + fs * 0.6);
  const px = (w - pw) / 2;
  const py = h - st.lb - ph - fs * 0.5 + (1 - a) * 12;
  rr(ctx, px, py, pw, ph, fs * 0.8);
  const g = ctx.createLinearGradient(0, py, 0, py + ph);
  g.addColorStop(0, 'rgba(32,22,60,0.92)');
  g.addColorStop(1, 'rgba(14,9,30,0.94)');
  ctx.fillStyle = g;
  ctx.fill();
  const col = COLORS[s.speaker] ?? '#ffe27a';
  ctx.lineWidth = Math.max(2, fs * 0.12);
  ctx.strokeStyle = hexA(col, 0.85);
  ctx.stroke();
  // portrait in a round frame
  const cx = px + fs * 0.4 + port / 2;
  const cy = py + ph / 2;
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, port / 2, 0, TAU);
  const pg = ctx.createRadialGradient(cx, cy - port * 0.2, 2, cx, cy, port / 2);
  pg.addColorStop(0, hexA(col, 0.9));
  pg.addColorStop(1, '#1a1030');
  ctx.fillStyle = pg;
  ctx.fill();
  ctx.clip();
  const talking = time < s.end - 0.15;
  drawPortrait(ctx, s.speaker, cx, cy + port * 0.04, port * 1.02, { pose: talking ? 'talk' : 'idle', t: time, mouthOpen: talking ? lipFlap(time) : 0 }, st.extras[s.speaker]);
  ctx.restore();
  ctx.beginPath();
  ctx.arc(cx, cy, port / 2, 0, TAU);
  ctx.strokeStyle = col;
  ctx.lineWidth = Math.max(2, fs * 0.14);
  ctx.stroke();
  // name + text (typewriter)
  const tx = px + port + fs * 1.0;
  let ty = py + fs * 1.2;
  ctx.font = `700 ${fs * 0.8}px ${DISPLAY}`;
  ctx.fillStyle = col;
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  ctx.fillText(characterName(s.speaker), tx, ty);
  ctx.font = `600 ${fs}px ${TEXT}`;
  ctx.fillStyle = '#fff8ea';
  const total = lines.reduce((n, l) => n + l.length, 0);
  let shown = st.cc.reduceMotion ? total : Math.floor(clamp((time - s.start) * 45, 0, total + 1));
  for (const l of lines) {
    ty += fs * 1.25;
    if (shown <= 0) break;
    ctx.fillText(l.slice(0, shown), tx, ty);
    shown -= l.length;
  }
  ctx.restore();
}

/** big bouncy title text */
function title(st: Stage, text: string, x: number, y: number, size: number, t0: number, t1: number, o: { col?: string; col2?: string; sub?: string; rot?: number } = {}): void {
  const { ctx, time } = st;
  if (time < t0 || time > t1) return;
  const kin = easeOutBack(seg(time, t0, t0 + 0.5));
  const kout = 1 - seg(time, t1 - 0.35, t1);
  const a = Math.min(seg(time, t0, t0 + 0.15), kout);
  if (a <= 0) return;
  ctx.save();
  ctx.globalAlpha *= a;
  ctx.translate(x, y);
  ctx.rotate((o.rot ?? -0.04) + sin(time * 2) * 0.01);
  const sc = st.cc.reduceMotion ? 1 : (0.3 + kin * 0.7) * (1 + sin(time * 3) * 0.015);
  ctx.scale(sc, sc);
  ctx.font = `900 ${size}px ${DISPLAY}`;
  let fsz = size;
  const maxW = st.w * 0.9;
  const mw = ctx.measureText(text).width;
  if (mw > maxW) {
    fsz = (size * maxW) / mw;
    ctx.font = `900 ${fsz}px ${DISPLAY}`;
  }
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.fillStyle = 'rgba(0,0,0,0.35)';
  ctx.fillText(text, fsz * 0.06, fsz * 0.1);
  ctx.lineWidth = fsz * 0.16;
  ctx.strokeStyle = '#1a0b2e';
  ctx.strokeText(text, 0, 0);
  const g = ctx.createLinearGradient(0, -fsz * 0.5, 0, fsz * 0.5);
  g.addColorStop(0, o.col ?? '#fff5b8');
  g.addColorStop(0.5, o.col2 ?? '#ffc93d');
  g.addColorStop(1, '#ff8a1e');
  ctx.fillStyle = g;
  ctx.fillText(text, 0, 0);
  ctx.lineWidth = fsz * 0.03;
  ctx.strokeStyle = 'rgba(255,255,255,0.7)';
  ctx.strokeText(text, 0, -fsz * 0.03);
  if (o.sub) {
    let ss = Math.max(fsz * 0.36, 14);
    ctx.font = `700 ${ss}px ${TEXT}`;
    const sw = ctx.measureText(o.sub).width;
    if (sw > maxW) {
      ss *= maxW / sw;
      ctx.font = `700 ${ss}px ${TEXT}`;
    }
    ctx.lineWidth = ss * 0.25;
    ctx.strokeStyle = '#1a0b2e';
    ctx.strokeText(o.sub, 0, fsz * 0.5 + ss * 0.9);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(o.sub, 0, fsz * 0.5 + ss * 0.9);
  }
  ctx.restore();
}

// ---------------------------------------------------------------------------
// Particles & props (deterministic in time)
// ---------------------------------------------------------------------------

const CONFETTI = ['#ff4f7b', '#ffd23a', '#3fd6ff', '#7dff6a', '#c07bff', '#ff9a2a', '#ffffff'];

function confetti(st: Stage, t0: number, n: number, rate = 1): void {
  const { ctx, w, h, time } = st;
  if (time < t0) return;
  const count = Math.round(n * [0.4, 0.7, 1, 1.3][st.q]);
  for (let i = 0; i < count; i++) {
    const sp = (60 + rnd(i) * 90) * (h / 700) * rate;
    const start = t0 + rnd(i * 3.3) * 1.2;
    if (time < start) continue;
    const life = time - start;
    const y = ((life * sp + rnd(i * 5.1) * h * 0.3) % (h + 60)) - 30;
    const x = rnd(i * 7.7) * w + sin(life * (1.5 + rnd(i) * 2) + i) * 25;
    const rot = life * (3 + rnd(i * 9) * 6) + i;
    const s = (5 + rnd(i * 2.2) * 6) * Math.max(0.7, h / 900);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot);
    ctx.scale(1, Math.abs(cos(life * 6 + i)) * 0.9 + 0.1);
    ctx.fillStyle = CONFETTI[i % CONFETTI.length];
    if (i % 3 === 0) {
      ctx.beginPath();
      ctx.arc(0, 0, s * 0.5, 0, TAU);
      ctx.fill();
    } else ctx.fillRect(-s * 0.5, -s * 0.3, s, s * 0.6);
    ctx.restore();
  }
}

function fireworks(st: Stage, t0: number, n: number, every = 0.7): void {
  const { ctx, w, h, time } = st;
  if (time < t0) return;
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (let b = 0; b < n; b++) {
    const bt = t0 + b * every;
    const life = time - bt;
    if (life < 0 || life > 1.8) continue;
    const bx = w * (0.15 + rnd(b * 3.1) * 0.7);
    const by = h * (0.12 + rnd(b * 5.7) * 0.3);
    const col = CONFETTI[b % 6];
    if (life < 0.35) {
      const k = life / 0.35;
      const ry = lerp(h * 0.9, by, easeOut(k));
      ctx.fillStyle = hexA('#fff2c0', 0.9);
      ctx.beginPath();
      ctx.arc(bx, ry, 3, 0, TAU);
      ctx.fill();
      continue;
    }
    const k = (life - 0.35) / 1.45;
    const rad = easeOut(k) * Math.min(w, h) * (0.12 + rnd(b) * 0.08);
    const pn = st.q >= 2 ? 26 : 14;
    for (let i = 0; i < pn; i++) {
      const a = (i / pn) * TAU + b;
      const x = bx + cos(a) * rad;
      const y = by + sin(a) * rad + k * k * 40;
      const r = (1 - k) * 4 + 1;
      ctx.fillStyle = hexA(col, (1 - k) * 0.95);
      ctx.beginPath();
      ctx.arc(x, y, r, 0, TAU);
      ctx.fill();
      if (st.q >= 2) {
        ctx.strokeStyle = hexA(col, (1 - k) * 0.35);
        ctx.lineWidth = r * 0.8;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(bx + cos(a) * rad * 0.75, by + sin(a) * rad * 0.75 + k * k * 30);
        ctx.stroke();
      }
    }
    const fl = ctx.createRadialGradient(bx, by, 0, bx, by, rad * 0.8);
    fl.addColorStop(0, hexA(col, (1 - k) * 0.35));
    fl.addColorStop(1, hexA(col, 0));
    ctx.fillStyle = fl;
    ctx.fillRect(bx - rad, by - rad, rad * 2, rad * 2);
  }
  ctx.restore();
}

function dust(st: Stage, x: number, y: number, t0: number, size = 1): void {
  const { ctx, time } = st;
  const life = time - t0;
  if (life < 0 || life > 1.2) return;
  const p = scr(st, x, y);
  const k = life / 1.2;
  for (let i = 0; i < 10; i++) {
    const dir = i < 5 ? -1 : 1;
    const a = rnd(i * 4.4);
    const px = p.x + dir * (30 + a * 80) * easeOut(k) * p.s * size;
    const py = p.y - (6 + rnd(i) * 30) * easeOut(k) * p.s * size;
    const r = (12 + a * 16) * (0.5 + k) * p.s * size;
    ctx.fillStyle = `rgba(235,225,215,${((1 - k) * 0.55).toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(px, py, r, 0, TAU);
    ctx.fill();
  }
}

function twinkles(st: Stage, n: number, region: { x: number; y: number; w: number; h: number }, seed = 0): void {
  const { ctx, time } = st;
  for (let i = 0; i < n; i++) {
    const j = i + seed * 31;
    const ph = frac(time * (0.4 + rnd(j) * 0.6) + rnd(j * 2.3));
    const a = sin(ph * PI);
    const x = region.x + rnd(j * 3.7) * region.w;
    const y = region.y + rnd(j * 6.1) * region.h;
    const r = (3 + rnd(j * 1.3) * 6) * a;
    ctx.fillStyle = `rgba(255,250,220,${(a * 0.9).toFixed(3)})`;
    ctx.beginPath();
    ctx.moveTo(x, y - r * 2);
    ctx.quadraticCurveTo(x, y, x + r * 2, y);
    ctx.quadraticCurveTo(x, y, x, y + r * 2);
    ctx.quadraticCurveTo(x, y, x - r * 2, y);
    ctx.quadraticCurveTo(x, y, x, y - r * 2);
    ctx.fill();
  }
}

/** soft cone of light from above */
function spotlight(st: Stage, x: number, col: string, a: number, wid = 130): void {
  if (a <= 0.01) return;
  const { ctx } = st;
  const p = scr(st, x, 0);
  const top = scr(st, x * 0.6, -620);
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  const g = ctx.createLinearGradient(0, top.y, 0, p.y);
  g.addColorStop(0, hexA(col, 0.05 * a));
  g.addColorStop(1, hexA(col, 0.24 * a));
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.moveTo(top.x - 14 * p.s, top.y);
  ctx.lineTo(top.x + 14 * p.s, top.y);
  ctx.lineTo(p.x + wid * p.s, p.y);
  ctx.lineTo(p.x - wid * p.s, p.y);
  ctx.closePath();
  ctx.fill();
  const r = wid * 1.1 * p.s;
  if (!(r > 0)) { ctx.restore(); return; }
  const pool = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r);
  pool.addColorStop(0, hexA(col, 0.4 * a));
  pool.addColorStop(1, hexA(col, 0));
  ctx.translate(p.x, p.y);
  ctx.scale(1, 0.22);
  ctx.fillStyle = pool;
  ctx.fillRect(-wid * 1.2 * p.s, -wid * 1.2 * p.s, wid * 2.4 * p.s, wid * 2.4 * p.s);
  ctx.restore();
}

/** the Golden Paddle trophy (world coords, y = base) */
function trophy(st: Stage, x: number, y: number, s = 1): void {
  const { ctx } = st;
  const p = scr(st, x, y);
  const k = p.s * s;
  // halo
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  const hg = ctx.createRadialGradient(p.x, p.y - 70 * k, 0, p.x, p.y - 70 * k, 110 * k);
  hg.addColorStop(0, 'rgba(255,220,120,0.45)');
  hg.addColorStop(1, 'rgba(255,220,120,0)');
  ctx.fillStyle = hg;
  ctx.fillRect(p.x - 110 * k, p.y - 180 * k, 220 * k, 220 * k);
  ctx.restore();
  ctx.save();
  ctx.translate(p.x, p.y);
  ctx.scale(k, k);
  ctx.lineJoin = 'round';
  const gold = (y0: number, y1: number): CanvasGradient => {
    const g = ctx.createLinearGradient(-40, y0, 40, y1);
    g.addColorStop(0, '#fff3b0');
    g.addColorStop(0.4, '#ffc933');
    g.addColorStop(0.7, '#d48a10');
    g.addColorStop(1, '#ffe27a');
    return g;
  };
  rr(ctx, -30, -18, 60, 18, 4);
  ctx.fillStyle = '#3a1f4a';
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#1a0b16';
  ctx.stroke();
  rr(ctx, -18, -30, 36, 14, 3);
  ctx.fillStyle = gold(-30, -16);
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(-6, -30);
  ctx.quadraticCurveTo(-4, -50, -14, -62);
  ctx.lineTo(14, -62);
  ctx.quadraticCurveTo(4, -50, 6, -30);
  ctx.closePath();
  ctx.fillStyle = gold(-62, -30);
  ctx.fill();
  ctx.stroke();
  rr(ctx, -46, -82, 92, 20, 10);
  ctx.fillStyle = gold(-82, -62);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = 'rgba(255,255,255,0.65)';
  rr(ctx, -38, -79, 50, 5, 2.5);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(0, -96, 11, 0, TAU);
  ctx.fillStyle = gold(-107, -85);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = 'rgba(255,255,255,0.8)';
  ctx.beginPath();
  ctx.arc(-4, -100, 3.5, 0, TAU);
  ctx.fill();
  ctx.restore();
  twinkles(st, 4, { x: p.x - 60 * k, y: p.y - 120 * k, w: 120 * k, h: 90 * k }, 7);
}

/** a big arcade jumbotron with someone talking on it */
function jumbotron(st: Stage, id: CharacterId, x: number, y: number, wd: number, ht: number, on: number, extra?: CharacterId): void {
  if (on <= 0.01) return;
  const { ctx, time } = st;
  const p = scr(st, x, y);
  const W = wd * p.s;
  const H = ht * p.s * on;
  ctx.save();
  ctx.translate(p.x, p.y);
  // support poles
  ctx.fillStyle = '#20182e';
  ctx.fillRect(-W * 0.3, H / 2, 8 * p.s, 400 * p.s);
  ctx.fillRect(W * 0.3 - 8 * p.s, H / 2, 8 * p.s, 400 * p.s);
  rr(ctx, -W / 2 - 10 * p.s, -H / 2 - 10 * p.s, W + 20 * p.s, H + 20 * p.s, 12 * p.s);
  const fg = ctx.createLinearGradient(0, -H / 2, 0, H / 2);
  fg.addColorStop(0, '#4a3a6a');
  fg.addColorStop(1, '#1c1430');
  ctx.fillStyle = fg;
  ctx.fill();
  ctx.lineWidth = 3 * p.s;
  ctx.strokeStyle = '#0a0612';
  ctx.stroke();
  // marquee bulbs around the frame
  for (let i = 0; i < 14; i++) {
    const on2 = (i + Math.floor(time * 6)) % 2 === 0;
    ctx.fillStyle = on2 ? '#ffe27a' : '#6a5020';
    ctx.beginPath();
    ctx.arc(-W / 2 + (i + 0.5) * (W / 14), -H / 2 - 5 * p.s, 2.6 * p.s, 0, TAU);
    ctx.fill();
  }
  ctx.beginPath();
  ctx.rect(-W / 2, -H / 2, W, H);
  ctx.save();
  ctx.clip();
  const sg = ctx.createRadialGradient(0, 0, 0, 0, 0, W * 0.7);
  sg.addColorStop(0, '#5b3a1a');
  sg.addColorStop(1, '#1c0d06');
  ctx.fillStyle = sg;
  ctx.fillRect(-W / 2, -H / 2, W, H);
  // banana-money pattern
  ctx.fillStyle = 'rgba(255,210,58,0.16)';
  ctx.font = `700 ${18 * p.s}px ${TEXT}`;
  for (let i = 0; i < 14; i++) {
    const bx = -W / 2 + frac(rnd(i) + time * 0.05) * W;
    const by = -H / 2 + rnd(i * 4) * H;
    ctx.fillText('$', bx, by);
  }
  const talking = st.speaking.has(id);
  drawPortrait(ctx, id, extra ? -W * 0.14 : 0, H * 0.04, Math.min(W * 0.8, H * 1.05), { pose: talking ? 'talk' : 'idle', t: time, mouthOpen: talking ? lipFlap(time) : 0 });
  if (extra) {
    const t2 = st.speaking.has(extra);
    drawCharacter(ctx, extra, W * 0.33, H * 0.28, { pose: t2 ? 'talk' : 'idle', t: time, scale: H / 150, facing: -1 });
  }
  ctx.fillStyle = 'rgba(0,0,0,0.18)';
  for (let yy = -H / 2; yy < H / 2; yy += 4) ctx.fillRect(-W / 2, yy, W, 1.5);
  const gl = ctx.createLinearGradient(-W / 2, -H / 2, W / 2, H / 2);
  gl.addColorStop(0, 'rgba(255,255,255,0.16)');
  gl.addColorStop(0.4, 'rgba(255,255,255,0)');
  ctx.fillStyle = gl;
  ctx.fillRect(-W / 2, -H / 2, W, H);
  if (on < 1) {
    ctx.fillStyle = `rgba(255,255,255,${(1 - on).toFixed(3)})`;
    ctx.fillRect(-W / 2, -H / 2, W, H);
  }
  ctx.restore();
  ctx.restore();
}

/** an object tumbling along a parabola (world coords), landing on the floor */
function tumble(st: Stage, t0: number, x0: number, y0: number, vx: number, vy: number, draw: (ctx: CanvasRenderingContext2D, s: number, rot: number) => void, spin = 8, floor = -6): void {
  const life = st.time - t0;
  if (life < 0) return;
  const G = 900;
  // time when it hits the floor
  const tl = (-vy + Math.sqrt(Math.max(0, vy * vy + 2 * G * (floor - y0)))) / G;
  const lt = Math.min(life, tl);
  const x = x0 + vx * lt;
  const y = y0 + vy * lt + 0.5 * G * lt * lt;
  const rot = lt * spin;
  const p = scr(st, x, y);
  const ctx = st.ctx;
  ctx.save();
  ctx.translate(p.x, p.y);
  ctx.rotate(life >= tl ? Math.round(rot / PI) * PI : rot);
  draw(ctx, p.s, rot);
  ctx.restore();
}

function drawShades(ctx: CanvasRenderingContext2D, s: number): void {
  ctx.scale(s, s);
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(-34, -8);
  ctx.quadraticCurveTo(0, -12, 34, -8);
  ctx.quadraticCurveTo(34, 6, 24, 9);
  ctx.quadraticCurveTo(10, 10, 4, 2);
  ctx.quadraticCurveTo(-4, 2, -10, 9);
  ctx.quadraticCurveTo(-30, 10, -34, -8);
  ctx.closePath();
  ctx.fillStyle = '#10111a';
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#000000';
  ctx.stroke();
  ctx.strokeStyle = 'rgba(160,190,255,0.7)';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(-26, -4);
  ctx.lineTo(-14, -5);
  ctx.moveTo(12, -5);
  ctx.lineTo(26, -6);
  ctx.stroke();
}

function drawTopHat(ctx: CanvasRenderingContext2D, s: number): void {
  ctx.scale(s, s);
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#000000';
  ctx.fillStyle = '#1f1a24';
  ctx.beginPath();
  ctx.ellipse(0, 0, 36, 7, 0, 0, TAU);
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(-24, 0);
  ctx.lineTo(-27, -50);
  ctx.quadraticCurveTo(0, -56, 27, -50);
  ctx.lineTo(24, 0);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#c81f3c';
  ctx.fillRect(-25, -15, 50, 9);
  ctx.strokeStyle = '#8a3aa0';
  ctx.lineWidth = 6;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(18, -12);
  ctx.quadraticCurveTo(40, -40, 30, -70);
  ctx.stroke();
}

function drawMortar(ctx: CanvasRenderingContext2D, s: number): void {
  ctx.scale(s, s);
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#000000';
  ctx.fillStyle = '#1e1b26';
  ctx.beginPath();
  ctx.moveTo(-50, 0);
  ctx.lineTo(0, -12);
  ctx.lineTo(54, 0);
  ctx.lineTo(0, 10);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.strokeStyle = '#f2c037';
  ctx.beginPath();
  ctx.moveTo(0, -1);
  ctx.lineTo(30, 4);
  ctx.lineTo(32, 22);
  ctx.stroke();
}

function drawCrown(ctx: CanvasRenderingContext2D, s: number): void {
  ctx.scale(s, s);
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#000000';
  ctx.lineJoin = 'round';
  const g = ctx.createLinearGradient(0, -24, 0, 8);
  g.addColorStop(0, '#fff3b0');
  g.addColorStop(1, '#d48a10');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.moveTo(-24, 6);
  ctx.lineTo(-27, -18);
  ctx.lineTo(-14, -6);
  ctx.lineTo(-6, -24);
  ctx.lineTo(2, -6);
  ctx.lineTo(12, -24);
  ctx.lineTo(18, -6);
  ctx.lineTo(29, -18);
  ctx.lineTo(26, 6);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#e8243c';
  ctx.beginPath();
  ctx.arc(1, 0, 4, 0, TAU);
  ctx.fill();
}

function paper(ctx: CanvasRenderingContext2D, s: number, rot: number): void {
  ctx.scale(s, s * (Math.abs(cos(rot * 0.7)) * 0.9 + 0.1));
  ctx.fillStyle = '#fbf6e8';
  ctx.strokeStyle = '#3a2a20';
  ctx.lineWidth = 2;
  ctx.fillRect(-14, -18, 28, 36);
  ctx.strokeRect(-14, -18, 28, 36);
  ctx.fillStyle = '#9aa';
  for (let i = 0; i < 4; i++) ctx.fillRect(-10, -12 + i * 7, 20, 2);
  ctx.fillStyle = '#e03030';
  ctx.font = `bold 12px ${TEXT}`;
  ctx.fillText('B-', 2, 14);
}

/** little grumpy rain cloud (gameOver) */
function rainCloud(st: Stage, x: number, y: number, s: number): void {
  const { ctx, time } = st;
  const p = scr(st, x, y);
  const k = p.s * s;
  ctx.save();
  ctx.translate(p.x + sin(time * 1.3) * 6 * k, p.y);
  ctx.strokeStyle = 'rgba(150,200,255,0.8)';
  ctx.lineWidth = 2.5 * k;
  ctx.lineCap = 'round';
  for (let i = 0; i < 12; i++) {
    const ph = frac(time * 1.6 + rnd(i));
    const rx = (-40 + rnd(i * 3) * 80) * k;
    const ry = (10 + ph * 220) * k;
    ctx.globalAlpha = 1 - ph;
    ctx.beginPath();
    ctx.moveTo(rx, ry);
    ctx.lineTo(rx - 3 * k, ry + 12 * k);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  const g = ctx.createLinearGradient(0, -40 * k, 0, 20 * k);
  g.addColorStop(0, '#9aa3b8');
  g.addColorStop(1, '#5c6478');
  ctx.fillStyle = g;
  ctx.strokeStyle = '#1e2030';
  ctx.lineWidth = 3 * k;
  ctx.beginPath();
  ctx.arc(-30 * k, 0, 22 * k, PI * 0.5, PI * 1.5);
  ctx.arc(-8 * k, -18 * k, 26 * k, PI * 1.05, PI * 1.95);
  ctx.arc(24 * k, -8 * k, 24 * k, PI * 1.25, PI * 0.5);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#1e2030';
  ctx.beginPath();
  ctx.arc(-12 * k, -6 * k, 3 * k, 0, TAU);
  ctx.arc(8 * k, -6 * k, 3 * k, 0, TAU);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(-2 * k, 8 * k, 6 * k, PI * 1.15, PI * 1.85);
  ctx.stroke();
  ctx.restore();
}

/** ringing phone (Bruno's mum) */
function phone(st: Stage, x: number, y: number, ring: boolean): void {
  const { ctx, time } = st;
  const p = scr(st, x, y);
  const k = p.s * 1.4;
  ctx.save();
  ctx.translate(p.x, p.y);
  ctx.rotate(ring ? sin(time * 50) * 0.15 : 0);
  rr(ctx, -10 * k, -18 * k, 20 * k, 36 * k, 4 * k);
  ctx.fillStyle = '#2a2a36';
  ctx.fill();
  ctx.lineWidth = 2.5 * k;
  ctx.strokeStyle = '#000000';
  ctx.stroke();
  rr(ctx, -7 * k, -13 * k, 14 * k, 24 * k, 2 * k);
  ctx.fillStyle = ring ? '#7fffd0' : '#3a4a6a';
  ctx.fill();
  if (ring) {
    // heart = "MUM" calling
    ctx.fillStyle = '#ff4f7b';
    ctx.beginPath();
    ctx.arc(-2.2 * k, -3 * k, 2.6 * k, 0, TAU);
    ctx.arc(2.2 * k, -3 * k, 2.6 * k, 0, TAU);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(-4.6 * k, -2 * k);
    ctx.lineTo(0, 3.5 * k);
    ctx.lineTo(4.6 * k, -2 * k);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.9)';
    ctx.lineWidth = 2 * k;
    for (const s of [-1, 1]) {
      for (let i = 1; i <= 2; i++) {
        ctx.beginPath();
        ctx.arc(0, 0, (14 + i * 7) * k, s > 0 ? -0.6 : PI - 0.6, s > 0 ? 0.6 : PI + 0.6);
        ctx.stroke();
      }
    }
  }
  ctx.restore();
}

// ---------------------------------------------------------------------------
// The cutscenes
// ---------------------------------------------------------------------------

function sub(start: number, end: number, speaker: CharacterId, key: string): Subtitle {
  return { start, end, speaker, key };
}

// ----- intro -------------------------------------------------------------------

const INTRO_DUR = 15;

function introSubs(cc: CutsceneContext): Subtitle[] {
  return [
    sub(2.6, 5.0, cc.hero, `cs.intro.hero.${cc.hero}`),
    sub(5.6, 7.9, 'bruno', 'cs.intro.2'),
    sub(8.3, 10.5, 'kongo', 'cs.intro.3'),
    sub(10.5, 11.7, 'snail', 'cs.intro.4'),
    sub(11.8, 13.2, cc.hero, 'cs.intro.5'),
    sub(13.2, 14.7, 'kongo', 'cs.intro.6'),
  ];
}

function drawIntro(ctx: CanvasRenderingContext2D, w: number, h: number, time: number, cc: CutsceneContext): void {
  const T = time;
  const camX = kf(T, [[0, -160], [2.4, -120], [3.2, -60], [5.0, -20], [6.0, 140], [8.0, 140], [8.8, 0], [11.5, 0], [12.0, -60], [14, -20]]);
  const camZ = kf(T, [[0, 1.0], [2.4, 1.0], [3.4, 1.18], [5.0, 1.18], [6.0, 1.0], [8.4, 0.9], [11.2, 0.92], [12.2, 1.1], [13.4, 0.98]]);
  const st = mkStage(ctx, w, h, T, cc, { x: camX, y: 0, z: camZ, shake: T > 5.2 && T < 5.7 ? 6 : 0 }, introSubs(cc));
  const lights = T > 4.9 && T < 5.6 && !cc.reduceMotion ? (sin(T * 60) > 0 ? 0.6 : 0) : 0;
  backdrop(st, 'arcade', 0.4 + (T > 8 ? 0.3 : 0), lights);
  // critters in the back
  act(st, 'bee', -500 + frac(T * 0.06) * 1000, -330 + sin(T * 2) * 20, { pose: 'fly', s: 0.9 });
  act(st, 'parrot', 560 - frac(T * 0.05 + 0.5) * 1150, -380 + sin(T * 1.6) * 16, { pose: 'fly', facing: -1, s: 0.9 });
  // jumbotron with King Kongo (+ his accountant snail)
  jumbotron(st, 'kongo', 60, -345, 380, 210, seg(T, 7.9, 8.4), 'snail');
  const hx = kf(T, [[0, -640], [2.4, -150], [15, -150]]);
  let hp: Pose = T < 2.4 ? 'walk' : 'idle';
  if (T > 5.0 && T < 5.9) hp = 'hit';
  else if (T > 8.4 && T < 10.5) hp = 'sad';
  else if (T > 11.8 && T < 13.2) hp = 'taunt';
  else if (T >= 13.2) hp = 'cheer';
  spotlight(st, hx, '#ffe7a0', seg(T, 1.5, 2.5) * 0.9);
  // henchmen arrive (Bruno bursts in, Purrsula & Hootsworth follow)
  const bx = kf(T, [[0, 900], [4.9, 900], [5.4, 200], [15, 200]]);
  const px = kf(T, [[0, 1000], [5.8, 1000], [6.8, 400], [15, 400]]);
  const ox = kf(T, [[0, 1000], [6.2, 1000], [7.2, 560], [15, 560]]);
  act(st, 'hootsworth', ox, -40 - (T > 6.2 && T < 7.2 ? sin(seg(T, 6.2, 7.2) * PI) * 120 : 0), { pose: T < 7.2 && T > 6.2 ? 'fly' : 'idle', facing: -1, s: 0.62 });
  act(st, 'purrsula', px, -30, { pose: T < 6.8 && T > 5.8 ? 'walk' : 'idle', facing: -1, s: 0.7 });
  act(st, 'bruno', bx, 0, { pose: T < 5.4 && T > 4.9 ? 'run' : T > 11.8 && T < 13.2 ? 'taunt' : 'idle', facing: -1, s: 0.85 });
  dust(st, 200, 0, 5.35, 1.2);
  act(st, cc.hero, hx, 0, { pose: hp, facing: 1, s: 1.05, lookX: T > 5 ? 0.8 : 0 });
  title(st, cc.t('cs.intro.title'), w / 2, h * 0.3, Math.min(w * 0.085, h * 0.12), 0.3, 2.6, { sub: cc.t('cs.intro.subtitle') });
  title(st, cc.t('cs.intro.go'), w / 2, h * 0.3, Math.min(w * 0.1, h * 0.14), 13.5, 15, { rot: 0.05 });
  letterbox(st);
  subtitles(st);
  flashFx(st, 5.0, 0.25);
  fade(st, INTRO_DUR, 0.8, 0.5);
}

// ----- boss intro ------------------------------------------------------------------

const BOSS_INTRO_DUR = 7.5;

function bossIntroSubs(cc: CutsceneContext): Subtitle[] {
  const b = cc.boss ?? 'bruno';
  if (b === 'kongo') return [sub(2.6, 4.7, 'kongo', 'cs.bossIntro.kongo.1'), sub(4.8, 7.0, 'snail', 'cs.bossIntro.kongo.2')];
  return [sub(2.6, 4.7, b, `cs.bossIntro.${b}.1`), sub(4.8, 7.1, b, `cs.bossIntro.${b}.2`)];
}

function drawBossIntro(ctx: CanvasRenderingContext2D, w: number, h: number, time: number, cc: CutsceneContext): void {
  const T = time;
  const boss = cc.boss ?? 'bruno';
  const land = boss === 'kongo' ? 1.5 : 1.2;
  const camZ = kf(T, [[0, 1], [land, 1], [land + 0.3, 1.15], [4.6, 1.2], [5.2, 1.08]]);
  const camX = kf(T, [[0, 0], [land, 40], [4.6, 100], [5.4, 60]]);
  const shake = T > land && T < land + 0.4 ? (boss === 'kongo' ? 12 : 6) : 0;
  const st = mkStage(ctx, w, h, T, cc, { x: camX, y: 0, z: camZ, shake }, bossIntroSubs(cc));
  backdrop(st, BOSS_SCENE[boss], 0.7, boss === 'purrsula' ? 0.5 : 0.1);
  const BX = 240;
  let by = 0;
  let pose: Pose = 'idle';
  let extras: DrawExtras = {};
  switch (boss) {
    case 'bruno': {
      // crashes in from above, lands, cracks knuckles... then mum calls
      by = T < land ? -Math.pow(1 - T / land, 2) * 500 : 0;
      pose = T < land ? 'fly' : T < 2.6 ? 'taunt' : 'idle';
      break;
    }
    case 'purrsula': {
      // lowered in on a trapeze into a spotlight; a hairball ruins the moment
      by = T < land ? -(1 - easeOut(T / land)) * 520 : 0;
      pose = T < land ? 'idle' : T < 4.8 ? 'taunt' : 'idle';
      extras = { hairball: T > 4.8 && T < 6.0 ? seg(T, 4.8, 6.0) : 0 };
      spotlight(st, BX, '#fff0c0', 1, 120);
      if (T < land + 0.5) {
        const p = scr(st, BX, by - 330);
        const p2 = scr(st, BX, -1000);
        ctx.strokeStyle = '#d8c8a0';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(p.x - 60 * p.s, p.y);
        ctx.lineTo(p2.x - 60 * p.s, p2.y);
        ctx.moveTo(p.x + 60 * p.s, p.y);
        ctx.lineTo(p2.x + 60 * p.s, p2.y);
        ctx.stroke();
        ctx.fillStyle = '#8a5a2a';
        ctx.fillRect(p.x - 66 * p.s, p.y - 4 * p.s, 132 * p.s, 9 * p.s);
      }
      break;
    }
    case 'hootsworth': {
      by = T < land ? -(1 - easeOut(T / land)) * 400 : 0;
      pose = T < land ? 'fly' : T < 4.8 ? 'idle' : 'taunt';
      // lectern stump
      const p = scr(st, BX + 150, 0);
      ctx.fillStyle = '#6a4426';
      ctx.strokeStyle = '#21160f';
      ctx.lineWidth = 3;
      rr(ctx, p.x - 26 * p.s, p.y - 80 * p.s, 52 * p.s, 80 * p.s, 6 * p.s);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#fbf6e8';
      ctx.fillRect(p.x - 30 * p.s, p.y - 90 * p.s, 60 * p.s, 12 * p.s);
      ctx.strokeRect(p.x - 30 * p.s, p.y - 90 * p.s, 60 * p.s, 12 * p.s);
      break;
    }
    case 'kongo': {
      by = T < land ? -Math.pow(1 - T / land, 2) * 700 : 0;
      pose = T < land ? 'fly' : T < 2.6 ? 'victory' : 'taunt';
      act(st, 'snail', BX + 230, 0, { pose: 'idle', facing: -1, s: 1.3 });
      break;
    }
  }
  if (T >= land) dust(st, BX, 0, land, boss === 'kongo' ? 2 : 1.3);
  act(st, boss, BX, by, { pose, facing: -1, s: 0.95, extras, flash: boss !== 'bruno' && T > 4.8 && T < 7 && pose === 'taunt' ? 0.8 : 0 });
  if (boss === 'bruno' && T > 4.6) phone(st, BX + 90, -170, T < 5.6);
  // the hero braces on the left
  act(st, cc.hero, -250, 0, { pose: T > land && T < land + 0.7 ? 'hit' : 'idle', facing: 1, lookX: 0.9 });
  title(st, cc.t(`boss.${boss}.name`), w / 2, h * 0.22, Math.min(w * 0.075, h * 0.1), land + 0.1, 2.6, { sub: cc.t(`boss.${boss}.title`), col: '#ffe2e2', col2: '#ff5a5a' });
  title(st, cc.t('cs.fight'), w / 2, h * 0.35, Math.min(w * 0.12, h * 0.16), 6.9, 7.5, { rot: -0.08 });
  letterbox(st);
  subtitles(st);
  flashFx(st, land, 0.3);
  fade(st, BOSS_INTRO_DUR, 0.4, 0.3);
}

// ----- boss defeat ---------------------------------------------------------------

const BOSS_DEFEAT_DUR = 6.5;

function bossDefeatSubs(cc: CutsceneContext): Subtitle[] {
  const b = cc.boss ?? 'bruno';
  if (b === 'kongo') return [sub(1.6, 3.8, 'kongo', 'cs.bossDefeat.kongo.1'), sub(3.9, 6.3, 'snail', 'cs.bossDefeat.kongo.2')];
  return [sub(1.6, 4.0, b, `cs.bossDefeat.${b}.1`), sub(4.1, 6.3, cc.hero, `cs.bossDefeat.${b}.2`)];
}

function drawBossDefeat(ctx: CanvasRenderingContext2D, w: number, h: number, time: number, cc: CutsceneContext): void {
  const T = time;
  const boss = cc.boss ?? 'bruno';
  const st = mkStage(ctx, w, h, T, cc, { x: kf(T, [[0, 80], [1.4, 110], [4.0, 110], [4.6, 0]]), y: 0, z: kf(T, [[0, 1.0], [1.2, 1.15], [4.0, 1.15], [4.6, 1.0]]), shake: T < 0.5 ? 8 : 0 }, bossDefeatSubs(cc));
  backdrop(st, BOSS_SCENE[boss], 0.9, 0.05);
  const BX = 220;
  const extras: DrawExtras = {};
  let pose: Pose = T < 1.2 ? 'dizzy' : 'defeat';
  if (boss === 'bruno') {
    extras.noGlasses = T > 0.6;
    pose = T < 0.6 ? 'hit' : T < 1.5 ? 'dizzy' : 'sad';
  } else if (boss === 'purrsula') {
    extras.noProp = T > 0.8;
    extras.hairball = T > 3.0 && T < 4.1 ? seg(T, 3.0, 4.1) : 0;
    pose = T < 1.2 ? 'dizzy' : T < 3.0 ? 'defeat' : 'sad';
  } else if (boss === 'hootsworth') {
    extras.noProp = T > 0.8;
    pose = T < 1.4 ? 'dizzy' : 'sad';
  } else {
    extras.noCrown = T > 0.5;
    extras.noProp = true;
    act(st, 'snail', BX + 230, 0, { pose: T > 4.0 ? 'walk' : 'idle', facing: T > 4.0 ? 1 : -1, s: 1.3 });
  }
  act(st, boss, BX, 0, { pose, facing: -1, s: 0.95, extras, flash: T < 0.5 ? 1 - T * 2 : 0 });
  // flying props are drawn over the boss
  if (boss === 'bruno') tumble(st, 0.6, BX + 20, -270, 200, -520, (c, s) => drawShades(c, s * 0.9), 9);
  else if (boss === 'purrsula') tumble(st, 0.5, BX + 10, -340, -170, -480, (c, s) => drawTopHat(c, s * 0.9), 6);
  else if (boss === 'hootsworth') {
    for (let i = 0; i < 7; i++) tumble(st, 0.4 + i * 0.12, BX, -200, (rnd(i) - 0.5) * 500, -420 - rnd(i * 3) * 300, (c, s, r) => paper(c, s, r), 3 + i);
    tumble(st, 0.5, BX, -330, 160, -600, (c, s) => drawMortar(c, s * 0.9), 7);
  } else tumble(st, 0.5, BX, -330, -220, -650, (c, s) => drawCrown(c, s * 1.2), 10);
  // hero celebrates
  const hp: Pose = T < 1.2 ? 'idle' : T < 4.1 ? 'cheer' : 'victory';
  act(st, cc.hero, -230, 0, { pose: hp, facing: 1 });
  if (T > 1.2) confetti(st, 1.2, 70);
  title(st, cc.t(`boss.${boss}.defeat`), w / 2, h * 0.2, Math.min(w * 0.06, h * 0.085), 1.0, 4.0, { col: '#fff7c0' });
  letterbox(st);
  subtitles(st);
  flashFx(st, 0, 0.4);
  fade(st, BOSS_DEFEAT_DUR, 0.3, 0.4);
}

// ----- victory -------------------------------------------------------------------

const VICTORY_DUR = 17;

function victorySubs(cc: CutsceneContext): Subtitle[] {
  return [
    sub(1.0, 3.4, cc.hero, 'cs.victory.1'),
    sub(3.6, 5.8, 'kongo', 'cs.victory.2'),
    sub(6.0, 8.0, 'bruno', 'cs.victory.3'),
    sub(8.1, 10.0, 'hootsworth', 'cs.victory.4'),
    sub(10.1, 12.0, 'purrsula', 'cs.victory.5'),
    sub(12.1, 14.0, 'snail', 'cs.victory.6'),
  ];
}

function drawVictory(ctx: CanvasRenderingContext2D, w: number, h: number, time: number, cc: CutsceneContext): void {
  const T = time;
  const camX = kf(T, [[0, -90], [3.4, -110], [5.4, 120], [8, 280], [10, 480], [12, 420], [13.2, 560], [14.2, 0], [17, 0]]);
  const camZ = kf(T, [[0, 1.08], [3.4, 1.1], [4.2, 1.1], [13.2, 1.1], [14.2, 0.85], [17, 0.85]]);
  const st = mkStage(ctx, w, h, T, cc, { x: camX, y: 0, z: camZ }, victorySubs(cc));
  backdrop(st, 'arcade', 1);
  fireworks(st, 0.5, 22, 0.7);
  // walking-on critters along the back
  const ground: CharacterId[] = ['frog', 'squirrel', 'crab', 'duck'];
  ground.forEach((id, i) => act(st, id, -620 + i * 130, -60, { pose: 'dance', s: 0.95, facing: i % 2 ? 1 : -1, t: T + i * 0.5 }));
  // the other heroes dance behind
  HEROES.filter((x) => x !== cc.hero).forEach((id, i) => act(st, id, -470 + i * 150, -30, { pose: i === 1 ? 'cheer' : 'dance', s: 0.8, facing: 1, t: T + i * 0.4 }));
  // the reformed henchmen
  act(st, 'hootsworth', 620, -40, { pose: T > 8.1 && T < 10 ? 'idle' : 'cheer', facing: -1, s: 0.62 });
  act(st, 'purrsula', 470, -30, { pose: T > 10.1 && T < 12 ? 'idle' : 'dance', facing: -1, s: 0.7, t: T + 0.3 });
  act(st, 'bruno', 300, 0, { pose: T > 6 && T < 8 ? 'idle' : 'dance', facing: -1, s: 0.85, extras: { noGlasses: true }, t: T + 0.7 });
  act(st, 'kongo', 110, 10, { pose: T > 3.6 && T < 5.8 ? 'sad' : 'dance', facing: -1, s: 0.72, extras: { noCrown: true }, t: T + 0.2 });
  act(st, 'snail', 760, 0, { pose: T > 12.1 && T < 14 ? 'idle' : 'dance', facing: -1, s: 1.4 });
  // flyers
  (['bee', 'bat', 'parrot'] as CharacterId[]).forEach((id, i) => {
    const x = -700 + frac(T * (0.07 + i * 0.015) + i / 3) * 1500;
    act(st, id, x, -330 - i * 30 + sin(T * 2 + i) * 30, { pose: 'fly', s: 1.1, facing: 1, t: T + i });
  });
  // the hero raises the Golden Paddle
  spotlight(st, -200, '#fff0b0', 1, 140);
  // ...held overhead like a waiter's tray, with a little hop on the beat
  const hop = cc.reduceMotion ? 0 : Math.max(0, sin(T * PI * 2.2)) * 14;
  act(st, cc.hero, -200, -hop, { pose: 'carry', facing: 1, s: 1.1, speed: 0 });
  trophy(st, -200, carryHandsY(cc.hero, 1.1) - hop + 4, 1.0);
  confetti(st, 0, 120);
  twinkles(st, st.q >= 2 ? 14 : 6, { x: 0, y: 0, w, h: h * 0.5 });
  title(st, cc.t('cs.victory.title'), w * (w > h ? 0.64 : 0.5), h * (w > h ? 0.24 : 0.14), Math.min(w * 0.08, h * 0.11), 0.4, 3.4, { sub: cc.t('cs.victory.sub') });
  title(st, cc.t('cs.theEnd'), w / 2, h * 0.3, Math.min(w * 0.12, h * 0.17), 14.2, 17, { sub: cc.t('cs.victory.score', { score: cc.score }), col: '#ffffff', col2: '#ffd23a' });
  letterbox(st);
  subtitles(st);
  fade(st, VICTORY_DUR, 0.6, 0.8);
}

// ----- game over -------------------------------------------------------------------

const GAME_OVER_DUR = 6.5;

function gameOverSubs(cc: CutsceneContext): Subtitle[] {
  return [sub(1.8, 3.9, 'snail', 'cs.gameOver.1'), sub(4.0, 6.3, cc.hero, `cs.gameOver.hero.${cc.hero}`)];
}

function drawGameOver(ctx: CanvasRenderingContext2D, w: number, h: number, time: number, cc: CutsceneContext): void {
  const T = time;
  const st = mkStage(ctx, w, h, T, cc, { x: kf(T, [[0, -40], [6.5, 30]]), y: 0, z: kf(T, [[0, 1.0], [6.5, 1.12]]) }, gameOverSubs(cc));
  backdrop(st, 'arcade', 0, 0.75);
  spotlight(st, -60, '#9ab8ff', 0.8, 150);
  rainCloud(st, -60, -(characterHeight(cc.hero) * 1.05 + 60), 1.2);
  act(st, cc.hero, -60, 0, { pose: T < 4.0 ? 'sad' : T < 5.2 ? 'idle' : 'cheer', facing: 1, s: 1.05, lookX: 0.6 });
  // the accountant snail slides in to console (and invoice) the hero
  const sx = kf(T, [[0, 520], [1.6, 150], [6.5, 150]]);
  act(st, 'snail', sx, 0, { pose: T < 1.6 ? 'walk' : 'idle', facing: -1, s: 1.6 });
  title(st, cc.t('cs.gameOver.title'), w > h ? w * 0.7 : w / 2, h * (w > h ? 0.3 : 0.16), Math.min(w * 0.085, h * 0.1), 0.2, 6.5, { col: '#d8e4ff', col2: '#7a9cff', sub: cc.t('cs.gameOver.score', { score: cc.score }) });
  letterbox(st);
  subtitles(st);
  fade(st, GAME_OVER_DUR, 0.6, 0.5);
}

// ----- level clear ---------------------------------------------------------------

const LEVEL_CLEAR_DUR = 3.2;

function drawLevelClear(ctx: CanvasRenderingContext2D, w: number, h: number, time: number, cc: CutsceneContext): void {
  const T = time;
  const st = mkStage(ctx, w, h, T, cc, { x: 0, y: 0, z: kf(T, [[0, 1.0], [0.5, 1.15], [3.2, 1.2]]) }, []);
  const cx = w / 2;
  const cy = h * 0.55;
  const bg = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(w, h) * 0.8);
  bg.addColorStop(0, '#ffcf5a');
  bg.addColorStop(0.5, '#ff7a3d');
  bg.addColorStop(1, '#6a1d6a');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(cc.reduceMotion ? 0 : T * 0.25);
  ctx.fillStyle = 'rgba(255,255,255,0.14)';
  for (let i = 0; i < 16; i++) {
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, Math.max(w, h), (i * TAU) / 16, (i * TAU) / 16 + TAU / 32);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
  const p = scr(st, 0, 0);
  ctx.fillStyle = 'rgba(40,10,50,0.35)';
  ctx.beginPath();
  ctx.ellipse(p.x, p.y + 6 * p.s, 170 * p.s, 30 * p.s, 0, 0, TAU);
  ctx.fill();
  act(st, cc.hero, 0, 0, { pose: T < 1.6 ? 'cheer' : 'victory', facing: 1, s: 1.15 });
  confetti(st, 0.1, 90, 1.4);
  title(st, cc.t('cs.levelClear.title'), w / 2, h * 0.2, Math.min(w * 0.1, h * 0.13), 0.1, 3.2, { sub: cc.t('cs.levelClear.sub', { level: cc.level }) });
  fade(st, LEVEL_CLEAR_DUR, 0.25, 0.3);
}

// ----- hero select (seamless loop) ------------------------------------------------

const HERO_SELECT_DUR = 12;

function drawHeroSelect(ctx: CanvasRenderingContext2D, w: number, h: number, time: number, cc: CutsceneContext): void {
  // every motion uses periods that divide 12s so the loop is seamless
  const T = time % HERO_SELECT_DUR;
  const st = mkStage(ctx, w, h, T, cc, { x: 0, y: 0, z: 1 }, []);
  st.lb = 0;
  backdrop(st, 'arcade', 0.5 + 0.3 * sin((T * TAU) / 6));
  const narrow = w / h < 1;
  const xs = narrow ? [-330, -110, 110, 330] : [-420, -150, 150, 420];
  const cols = ['#ff8a3d', '#7fc8ff', '#ff5fae', '#4fd6a8'];
  HEROES.forEach((id, i) => {
    const sel = id === cc.hero;
    const sweep = sin((T * TAU) / 6 + i * 1.7);
    spotlight(st, xs[i], cols[i], sel ? 1 : 0.35 + sweep * 0.15, 120);
  });
  HEROES.forEach((id, i) => {
    const sel = id === cc.hero;
    const ph = frac((T + i * 1.5) / 6);
    let pose: Pose = ph < 0.45 ? 'idle' : ph < 0.75 ? 'dance' : 'talk';
    if (sel) {
      pose = ph < 0.5 ? 'dance' : 'victory';
      // pulsing selection ring on the floor
      const p = scr(st, xs[i], 10);
      const pulse = 1 + sin(T * PI * 2) * 0.06;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.scale(1, 0.25);
      ctx.lineWidth = 6 * p.s;
      ctx.strokeStyle = hexA(cols[i], 0.9);
      ctx.shadowColor = cols[i];
      ctx.shadowBlur = 18 * p.s;
      ctx.beginPath();
      ctx.arc(0, 0, 110 * p.s * pulse, 0, TAU);
      ctx.stroke();
      ctx.restore();
    }
    act(st, id, xs[i], sel ? 10 : 0, { pose, facing: i < 2 ? 1 : -1, s: sel ? 1.12 : 0.95, t: T + i * 0.7 });
  });
  twinkles(st, st.q >= 2 ? 12 : 5, { x: 0, y: 0, w, h: h * 0.5 });
}

// ---------------------------------------------------------------------------

const CUTSCENES: Record<CutsceneId, Cutscene> = {
  intro: { id: 'intro', duration: INTRO_DUR, subtitles: introSubs, draw: drawIntro },
  bossIntro: { id: 'bossIntro', duration: BOSS_INTRO_DUR, subtitles: bossIntroSubs, draw: drawBossIntro },
  bossDefeat: { id: 'bossDefeat', duration: BOSS_DEFEAT_DUR, subtitles: bossDefeatSubs, draw: drawBossDefeat },
  victory: { id: 'victory', duration: VICTORY_DUR, subtitles: victorySubs, draw: drawVictory },
  gameOver: { id: 'gameOver', duration: GAME_OVER_DUR, subtitles: gameOverSubs, draw: drawGameOver },
  levelClear: { id: 'levelClear', duration: LEVEL_CLEAR_DUR, subtitles: () => [], draw: drawLevelClear },
  heroSelect: { id: 'heroSelect', duration: HERO_SELECT_DUR, subtitles: () => [], draw: drawHeroSelect },
};

export function getCutscene(id: CutsceneId): Cutscene {
  const cs = CUTSCENES[id] ?? CUTSCENES.intro;
  return {
    id: cs.id,
    duration: cs.duration,
    subtitles: cs.subtitles,
    draw(ctx, w, h, time, cc) {
      // a canvas that is collapsed (hidden, mid-layout) has nothing to paint
      if (!(w >= 8 && h >= 8)) return;
      ctx.save();
      try {
        const tt = id === 'heroSelect' ? time : clamp(time, 0, cs.duration);
        cs.draw(ctx, w, h, tt, cc);
      } finally {
        ctx.restore();
      }
    },
  };
}

/** every string key a cutscene can use (for tests / translators) */
export function allCutsceneKeys(): string[] {
  const keys = new Set<string>(['cs.intro.title', 'cs.intro.subtitle', 'cs.intro.go', 'cs.fight', 'cs.victory.title', 'cs.victory.sub', 'cs.theEnd', 'cs.victory.score', 'cs.gameOver.title', 'cs.gameOver.score', 'cs.levelClear.title', 'cs.levelClear.sub']);
  const t = (k: string): string => k;
  for (const hero of HEROES) {
    for (const boss of ['bruno', 'purrsula', 'hootsworth', 'kongo'] as BossId[]) {
      const cc: CutsceneContext = { hero, boss, level: 1, score: 0, t, reduceMotion: false, quality: 'high' };
      for (const id of Object.keys(CUTSCENES) as CutsceneId[]) for (const s of CUTSCENES[id].subtitles(cc)) keys.add(s.key);
    }
  }
  return [...keys].sort();
}
