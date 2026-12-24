// Scene art for BrickBreaker: seven animated, procedurally painted backdrops.
//
// Everything is drawn with Canvas 2D – no image files. Each scene is split in
// four layers:
//   back  – static, pre-rendered once per (language, scene, size, quality) to an offscreen canvas
//   mid   – animated parts drawn every frame (screens, wheels, waves, critters…)
//   front – static foreground overlay (big leaves, railings, vignette), cached too
//   top   – animated light effects on top (beams, fireflies, fireworks, mist)
// On 'low' quality or with reduceMotion the animated layers are baked into the
// cache once, so a frame costs a single drawImage (plus a few blinking lights on low).
//
// The game draws its 5:6 playfield in the centre on top, so every scene keeps
// its centre calm and puts the landmarks and the jokes towards the sides, the
// top band and the bottom band (portrait phones only show top & bottom).
import { getLang, t as t18 } from '../i18n';
import type { CharacterId, Pose, RenderOptions, SceneId } from '../game/types';
import { drawCharacter, drawPortrait } from './characters';
import { computeLayout, FRAME } from './layout';

export interface SceneDrawOpts {
  quality: RenderOptions['quality'];
  reduceMotion: boolean;
  /** 0..1 excitement (combos, boss fights) – crowds cheer, lights pulse */
  energy?: number;
}

export interface SceneInfo {
  /** what the hero rides as the paddle in this scene */
  paddleStyle: 'skateboard' | 'tray' | 'cushion' | 'cart' | 'surfboard' | 'log' | 'vine';
  /** dominant colours, used by the frame / HUD / 3D lights */
  accent: string;
  ambient: string;
  floor: string;
}

const INFO: Record<SceneId, SceneInfo> = {
  arcade: { paddleStyle: 'skateboard', accent: '#ff3df0', ambient: '#2a1050', floor: '#1a0b2e' },
  gameRoom: { paddleStyle: 'tray', accent: '#ffb347', ambient: '#3a2414', floor: '#5a3a22' },
  livingRoom: { paddleStyle: 'cushion', accent: '#f6c38a', ambient: '#5b4636', floor: '#7a5a3c' },
  amusementPark: { paddleStyle: 'cart', accent: '#ffd23f', ambient: '#1d2b64', floor: '#3c2f6b' },
  beach: { paddleStyle: 'surfboard', accent: '#00c2d1', ambient: '#ffe3a3', floor: '#f2d08b' },
  woods: { paddleStyle: 'log', accent: '#9bd36a', ambient: '#203a20', floor: '#3b2a1a' },
  jungle: { paddleStyle: 'vine', accent: '#3ddc84', ambient: '#0d3320', floor: '#1d4020' },
};

export function sceneInfo(scene: SceneId): SceneInfo {
  return INFO[scene];
}

// ---------------------------------------------------------------------------
// Small toolkit
// ---------------------------------------------------------------------------

type Ctx = CanvasRenderingContext2D;
type Canvas = HTMLCanvasElement;
const TAU = Math.PI * 2;

function rng(seed: number): () => number {
  let s = Math.floor(seed) % 2147483647;
  if (s <= 0) s += 2147483646;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

const rgbCache = new Map<string, [number, number, number]>();
function rgb(c: string): [number, number, number] {
  let v = rgbCache.get(c);
  if (v) return v;
  let s = c.replace('#', '');
  if (s.length === 3) s = s[0] + s[0] + s[1] + s[1] + s[2] + s[2];
  const n = parseInt(s.slice(0, 6), 16) || 0;
  v = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  rgbCache.set(c, v);
  return v;
}
function rgba(c: string, a: number): string {
  const [r, g, b] = rgb(c);
  return `rgba(${r},${g},${b},${a})`;
}
function mix(a: string, b: string, t: number): string {
  const A = rgb(a);
  const B = rgb(b);
  const f = (i: number) =>
    Math.round(A[i] + (B[i] - A[i]) * t)
      .toString(16)
      .padStart(2, '0');
  return `#${f(0)}${f(1)}${f(2)}`;
}
/** k<0 darker, k>0 lighter */
function shade(c: string, k: number): string {
  return k < 0 ? mix(c, '#000000', -k) : mix(c, '#ffffff', k);
}
function lin(c: Ctx, x0: number, y0: number, x1: number, y1: number, stops: [number, string][]): CanvasGradient {
  const g = c.createLinearGradient(x0, y0, x1, y1);
  for (const [o, col] of stops) g.addColorStop(o, col);
  return g;
}
function rad(c: Ctx, x: number, y: number, r0: number, r1: number, stops: [number, string][]): CanvasGradient {
  const g = c.createRadialGradient(x, y, Math.max(0, r0), x, y, Math.max(0.01, r1));
  for (const [o, col] of stops) g.addColorStop(o, col);
  return g;
}
function rr(c: Ctx, x: number, y: number, w: number, h: number, r: number): void {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  c.beginPath();
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
}
function ell(c: Ctx, x: number, y: number, rx: number, ry: number, rot = 0): void {
  c.beginPath();
  c.ellipse(x, y, Math.max(0.01, Math.abs(rx)), Math.max(0.01, Math.abs(ry)), rot, 0, TAU);
}
function circ(c: Ctx, x: number, y: number, r: number): void {
  c.beginPath();
  c.arc(x, y, Math.max(0.01, r), 0, TAU);
}
function poly(c: Ctx, pts: number[]): void {
  c.beginPath();
  c.moveTo(pts[0], pts[1]);
  for (let i = 2; i < pts.length; i += 2) c.lineTo(pts[i], pts[i + 1]);
  c.closePath();
}
function clamp(v: number, a: number, b: number): number {
  return v < a ? a : v > b ? b : v;
}
function makeCanvas(w: number, h: number): Canvas {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

/** Pre-rendered soft radial glow sprites, one per colour. */
const glowCache = new Map<string, Canvas>();
function glowSprite(color: string): Canvas {
  let s = glowCache.get(color);
  if (s) return s;
  s = makeCanvas(96, 96);
  const g = s.getContext('2d')!;
  g.fillStyle = rad(g, 48, 48, 0, 48, [
    [0, rgba(color, 1)],
    [0.18, rgba(color, 0.7)],
    [0.45, rgba(color, 0.22)],
    [1, rgba(color, 0)],
  ]);
  g.fillRect(0, 0, 96, 96);
  glowCache.set(color, s);
  return s;
}
/** Soft glow blob (caller chooses the composite mode). */
function glow(c: Ctx, x: number, y: number, r: number, color: string, a = 1): void {
  if (a <= 0.003 || r <= 0.5) return;
  c.globalAlpha = Math.min(1, a);
  c.drawImage(glowSprite(color), x - r, y - r, r * 2, r * 2);
  c.globalAlpha = 1;
}
function glowE(c: Ctx, x: number, y: number, rx: number, ry: number, color: string, a = 1): void {
  if (a <= 0.003 || rx <= 0.5 || ry <= 0.5) return;
  c.globalAlpha = Math.min(1, a);
  c.drawImage(glowSprite(color), x - rx, y - ry, rx * 2, ry * 2);
  c.globalAlpha = 1;
}

const FONT = '"Trebuchet MS", "Arial Rounded MT Bold", "Segoe UI", system-ui, sans-serif';

/** Neon tube lettering (static layers only – uses shadowBlur). */
function neonText(c: Ctx, text: string, x: number, y: number, size: number, color: string, align: CanvasTextAlign = 'center'): void {
  c.save();
  c.font = `bold ${size}px ${FONT}`;
  c.textAlign = align;
  c.textBaseline = 'middle';
  c.lineJoin = 'round';
  c.shadowColor = color;
  c.shadowBlur = size * 0.7;
  c.strokeStyle = rgba(color, 0.9);
  c.lineWidth = size * 0.15;
  c.strokeText(text, x, y);
  c.shadowBlur = size * 0.25;
  c.strokeText(text, x, y);
  c.shadowBlur = 0;
  c.strokeStyle = shade(color, 0.75);
  c.lineWidth = size * 0.05;
  c.strokeText(text, x, y);
  c.restore();
}

function chr(c: Ctx, id: CharacterId, x: number, y: number, scale: number, pose: Pose, t: number, facing: 1 | -1 = 1, extra?: { lookX?: number; mouthOpen?: number }): void {
  c.save();
  try {
    drawCharacter(c, id, x, y, { pose, t, facing, scale, lookX: extra?.lookX, mouthOpen: extra?.mouthOpen });
  } catch {
    /* a broken character must never take the backdrop down */
  }
  c.restore();
}

/** soft contact shadow under feet */
function footShadow(c: Ctx, x: number, y: number, rx: number, a = 0.35): void {
  c.fillStyle = `rgba(0,0,0,${a})`;
  ell(c, x, y, rx, rx * 0.22);
  c.fill();
}

/** Generic seeded star field. */
function stars(c: Ctx, R: () => number, x0: number, y0: number, w: number, h: number, n: number, u: number): void {
  for (let i = 0; i < n; i++) {
    const x = x0 + R() * w;
    const y = y0 + Math.pow(R(), 1.5) * h;
    const r = (0.4 + R() * 1.2) * u;
    c.fillStyle = `rgba(255,${Math.round(230 + R() * 25)},${Math.round(200 + R() * 55)},${(0.3 + R() * 0.7).toFixed(2)})`;
    circ(c, x, y, r);
    c.fill();
  }
}

// ---------------------------------------------------------------------------
// Layout: where the (approximate) playfield sits and which bands are visible
// ---------------------------------------------------------------------------

interface Layout {
  w: number;
  h: number;
  /** 1 at 1080p, 2 at 4K – the unit everything is sized in */
  u: number;
  cx: number;
  fx0: number;
  fx1: number;
  fy0: number;
  fy1: number;
  /** width of each side area next to the playfield */
  side: number;
  /** true when the side areas are too narrow for landmarks (portrait / square) */
  narrow: boolean;
  /** vertical centre of the top band where signs & skies live */
  topY: number;
  /** y where characters stand */
  ground: number;
  q: number; // 0 low .. 3 ultra
  /** height of the band below the playfield (portrait scenery lives there) */
  bandH: number;
  /** y at fraction f of the band below the playfield */
  by(f: number): number;
  /** x positions for n items spread over the visible areas (sides or full width) */
  spots(n: number): number[];
  /** horizontal anchor for a landmark on the left (-1) or right (1) side; frac 0 = outer edge, 1 = field edge */
  sideX(dir: -1 | 1, frac: number): number;
  /** scale for side landmarks so they fit the side width */
  sideK: number;
}

function makeLayout(w: number, h: number, q: number): Layout {
  const u = Math.min(h, w * 1.15) / 1080;
  // the real playfield placement (incl. its frame) – shared with the renderers & HUD
  const G = computeLayout(w, h);
  const fr = FRAME * G.scale;
  const fx0 = Math.max(0, G.field.x - fr);
  const fy0 = Math.max(0, G.field.y - fr);
  const fw = Math.min(w, G.field.w + fr * 2);
  const fh = G.field.h + fr * 2;
  const side = fx0;
  const narrow = side < 230 * u;
  const band = Math.max(0, h - fy0 - fh);
  // portrait: the scenery lives in the band below the playfield
  const topY = narrow ? fy0 + fh + band * 0.3 : h * 0.17;
  const ground = narrow ? h - Math.max(band * 0.07, 14 * u) : h - 64 * u;
  const sideW = narrow ? w * 0.22 : side;
  return {
    w,
    h,
    u,
    cx: w / 2,
    fx0,
    fx1: fx0 + fw,
    fy0,
    fy1: fy0 + fh,
    side,
    narrow,
    topY,
    ground,
    q,
    bandH: band,
    by: (f: number) => fy0 + fh + band * f,
    spots(n: number): number[] {
      const out: number[] = [];
      if (!narrow) {
        const nl = Math.ceil(n / 2);
        const nr = n - nl;
        for (let i = 0; i < nl; i++) out.push(side * ((i + 0.5) / nl));
        for (let i = 0; i < nr; i++) out.push(w - side * ((i + 0.5) / Math.max(1, nr)));
      } else {
        for (let i = 0; i < n; i++) out.push(w * ((i + 0.5) / n));
      }
      return out;
    },
    sideX(dir: -1 | 1, frac: number): number {
      const x = sideW * frac;
      return dir < 0 ? x : w - x;
    },
    sideK: clamp(sideW / (520 * u), 0.55, 1.25),
  };
}

// ---------------------------------------------------------------------------
// Scene builders
// ---------------------------------------------------------------------------

interface Anim {
  /** animated layer between the static back and front layers */
  mid?(c: Ctx, t: number, e: number): void;
  /** animated light effects on top */
  top?(c: Ctx, t: number, e: number): void;
  /** cheap extra animation used on 'low' quality (blinking lights etc.) */
  lite?(c: Ctx, t: number, e: number): void;
}
type Builder = (b: Ctx, f: Ctx, L: Layout) => Anim;

function vignette(c: Ctx, L: Layout, a = 0.55, color = '#000000'): void {
  const { w, h } = L;
  c.fillStyle = rad(c, w / 2, h * 0.5, Math.min(w, h) * 0.35, Math.hypot(w, h) * 0.62, [
    [0, rgba(color, 0)],
    [1, rgba(color, a)],
  ]);
  c.fillRect(0, 0, w, h);
}

/** Characters that animate every frame on medium+ or get painted once into the static layer. */
class Extras {
  list: ((c: Ctx, t: number, e: number) => void)[] = [];
  constructor(
    private b: Ctx,
    private animate: boolean,
  ) {}
  add(fn: (c: Ctx, t: number, e: number) => void): void {
    if (this.animate) this.list.push(fn);
    else fn(this.b, 1.3, 0);
  }
  draw(c: Ctx, t: number, e: number): void {
    for (const fn of this.list) fn(c, t, e);
  }
}

/** pose helper: excited extras cheer */
function hype(base: Pose, e: number, t: number, seed: number): Pose {
  if (e > 0.55 && Math.sin(t * 0.9 + seed * 3.7) > -0.2) return 'cheer';
  return base;
}

// ===========================================================================
// ARCADE – neon arcade hall
// ===========================================================================

interface Screen {
  x: number;
  y: number;
  w: number;
  h: number;
  kind: number;
  hue: string;
  seed: number;
  dim: number;
}

const NEON = ['#ff3df0', '#29e6ff', '#ffe23d', '#7dff5a', '#ff7a2f', '#a97bff'];

function arcadeCabinet(c: Ctx, x: number, base: number, s: number, hue: string, dir: number, label: string): Screen {
  const bw = 150 * s;
  const H = 400 * s;
  const x0 = x - bw / 2;
  const body = mix(hue, '#100820', 0.72);
  // side panel in 3/4 view
  const d = 34 * s * dir;
  const sx = dir > 0 ? x0 + bw : x0;
  c.fillStyle = mix(hue, '#05020a', 0.82);
  poly(c, [sx, base, sx + d, base - 10 * s, sx + d, base - H + 14 * s, sx, base - H]);
  c.fill();
  c.fillStyle = rgba(hue, 0.5);
  poly(c, [sx, base - H * 0.42, sx + d, base - H * 0.44, sx + d, base - H * 0.6, sx, base - H * 0.58]);
  c.fill();
  c.strokeStyle = rgba(hue, 0.9);
  c.lineWidth = 2 * s;
  c.beginPath();
  c.moveTo(sx + d, base - 10 * s);
  c.lineTo(sx + d, base - H + 14 * s);
  c.stroke();
  // body
  c.fillStyle = lin(c, x0, 0, x0 + bw, 0, [
    [0, shade(body, -0.25)],
    [0.5, body],
    [1, shade(body, -0.35)],
  ]);
  c.fillRect(x0, base - H, bw, H);
  // marquee
  const my = base - H;
  const mh = 54 * s;
  c.fillStyle = lin(c, 0, my, 0, my + mh, [
    [0, shade(hue, 0.55)],
    [1, hue],
  ]);
  c.fillRect(x0 + 5 * s, my + 5 * s, bw - 10 * s, mh - 8 * s);
  c.fillStyle = 'rgba(255,255,255,0.25)';
  c.fillRect(x0 + 5 * s, my + 5 * s, bw - 10 * s, 8 * s);
  c.save();
  c.font = `900 ${Math.round(20 * s)}px ${FONT}`;
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillStyle = shade(hue, -0.75);
  c.fillText(label, x, my + mh * 0.55, bw - 22 * s);
  c.restore();
  // bezel + screen
  const by = my + mh;
  const bh = 150 * s;
  c.fillStyle = '#07060d';
  c.fillRect(x0 + 7 * s, by, bw - 14 * s, bh);
  c.strokeStyle = rgba(hue, 0.35);
  c.lineWidth = 1.5 * s;
  c.strokeRect(x0 + 12 * s, by + 6 * s, bw - 24 * s, bh - 14 * s);
  const scr = { x: x0 + 20 * s, y: by + 14 * s, w: bw - 40 * s, h: bh - 32 * s };
  // control panel
  const cy = by + bh;
  c.fillStyle = lin(c, 0, cy, 0, cy + 40 * s, [
    [0, shade(hue, -0.15)],
    [1, shade(hue, -0.55)],
  ]);
  poly(c, [x0 - 8 * s, cy + 40 * s, x0 + bw + 8 * s, cy + 40 * s, x0 + bw - 2 * s, cy, x0 + 2 * s, cy]);
  c.fill();
  c.fillStyle = 'rgba(0,0,0,0.5)';
  c.fillRect(x0 - 8 * s, cy + 40 * s, bw + 16 * s, 8 * s);
  // joystick + buttons
  c.strokeStyle = '#222';
  c.lineWidth = 4 * s;
  c.beginPath();
  c.moveTo(x0 + 38 * s, cy + 24 * s);
  c.lineTo(x0 + 34 * s, cy + 2 * s);
  c.stroke();
  c.fillStyle = rad(c, x0 + 32 * s, cy, 0, 9 * s, [
    [0, '#ff8a8a'],
    [1, '#c0102a'],
  ]);
  circ(c, x0 + 34 * s, cy + 1 * s, 8 * s);
  c.fill();
  const bcols = ['#ffe23d', '#29e6ff', '#ff3df0'];
  for (let i = 0; i < 3; i++) {
    c.fillStyle = bcols[i];
    ell(c, x0 + 78 * s + i * 20 * s, cy + 20 * s - (i % 2) * 5 * s, 7 * s, 4.5 * s);
    c.fill();
  }
  // coin door
  rr(c, x - 32 * s, base - 160 * s, 64 * s, 76 * s, 5 * s);
  c.fillStyle = '#16121e';
  c.fill();
  c.strokeStyle = '#3a3346';
  c.lineWidth = 2 * s;
  c.stroke();
  for (let i = 0; i < 2; i++) {
    c.fillStyle = '#ff9a2a';
    c.fillRect(x - 22 * s + i * 26 * s, base - 146 * s, 18 * s, 24 * s);
    c.fillStyle = '#2a1608';
    c.fillRect(x - 15 * s + i * 26 * s, base - 142 * s, 4 * s, 16 * s);
  }
  c.save();
  c.globalCompositeOperation = 'lighter';
  glow(c, x - 13 * s, base - 134 * s, 18 * s, '#ff8a2a', 0.5);
  glow(c, x + 13 * s, base - 134 * s, 18 * s, '#ff8a2a', 0.5);
  c.restore();
  // kick plate + t-molding
  c.fillStyle = '#000';
  c.fillRect(x0, base - 14 * s, bw, 14 * s);
  c.strokeStyle = rgba(hue, 0.8);
  c.lineWidth = 2.5 * s;
  c.strokeRect(x0, base - H, bw, H);
  return { ...scr, kind: 0, hue, seed: 0, dim: 1 };
}

/** Cabinet names, looked up as `sign.game.<id>` when painted. */
const GAME_NAMES = ['snack', 'goose', 'banana', 'furry', 'moose', 'crabs', 'hop', 'turbo', 'owls', 'brawl'];

/** Tiny looping mini-games on the cabinet screens (cheap rects only). */
function drawScreen(c: Ctx, s: Screen, t: number): void {
  const { x, y, w, h } = s;
  c.fillStyle = '#03040c';
  c.fillRect(x, y, w, h);
  const tt = t + s.seed * 7.3;
  const px = Math.max(1, w / 30);
  c.save();
  c.beginPath();
  c.rect(x, y, w, h);
  c.clip();
  switch (s.kind % 5) {
    case 0: {
      // invaders
      const off = Math.sin(tt * 1.3) * w * 0.12;
      const drop = ((tt * 0.15) % 1) * h * 0.25;
      for (let r = 0; r < 3; r++)
        for (let k = 0; k < 5; k++) {
          c.fillStyle = ['#ff4fd8', '#5dffb0', '#ffe23d'][r];
          const bx = x + w * 0.16 + k * w * 0.15 + off;
          const byy = y + h * 0.12 + r * h * 0.16 + drop;
          c.fillRect(bx, byy, px * 3, px * 2);
          if (Math.floor(tt * 4) % 2) c.fillRect(bx - px, byy + px * 2, px, px);
          else c.fillRect(bx + px * 3, byy + px * 2, px, px);
        }
      c.fillStyle = '#29e6ff';
      const sx = x + w * 0.5 + Math.sin(tt * 2.1) * w * 0.35;
      c.fillRect(sx - px * 2, y + h * 0.86, px * 4, px * 2);
      c.fillStyle = '#fff';
      c.fillRect(sx - px * 0.5, y + h * (0.84 - ((tt * 1.7) % 1) * 0.7), px, px * 2);
      break;
    }
    case 1: {
      // pong
      const bxp = (Math.abs(((tt * 0.7) % 2) - 1) * 0.86 + 0.07) * w;
      const byp = (Math.abs(((tt * 0.93) % 2) - 1) * 0.8 + 0.1) * h;
      c.fillStyle = '#e8fff8';
      c.fillRect(x + px * 2, y + byp - h * 0.12, px * 1.5, h * 0.24);
      c.fillRect(x + w - px * 3.5, y + clamp(byp + Math.sin(tt * 3) * h * 0.1, 0, h) - h * 0.12, px * 1.5, h * 0.24);
      c.fillRect(x + bxp, y + byp, px * 1.5, px * 1.5);
      for (let i = 0; i < 8; i++) c.fillRect(x + w / 2 - px * 0.4, y + i * h * 0.13, px * 0.8, h * 0.07);
      break;
    }
    case 2: {
      // racer
      c.fillStyle = '#1a0f3a';
      c.fillRect(x, y, w, h * 0.42);
      c.fillStyle = '#ff7a2f';
      circ(c, x + w * 0.5, y + h * 0.42, h * 0.16);
      c.fill();
      c.fillStyle = '#0b3a2a';
      c.fillRect(x, y + h * 0.42, w, h * 0.58);
      c.fillStyle = '#333';
      poly(c, [x + w * 0.46, y + h * 0.42, x + w * 0.54, y + h * 0.42, x + w * 0.95, y + h, x + w * 0.05, y + h]);
      c.fill();
      c.fillStyle = '#fff';
      for (let i = 0; i < 5; i++) {
        const k = (i / 5 + tt * 0.8) % 1;
        const yy = y + h * 0.42 + k * k * h * 0.58;
        c.fillRect(x + w / 2 - k * px * 0.8, yy, Math.max(1, k * px * 1.6), k * h * 0.08 + 1);
      }
      c.fillStyle = '#ff3df0';
      c.fillRect(x + w * 0.5 + Math.sin(tt * 1.4) * w * 0.15 - px * 3, y + h * 0.78, px * 6, px * 3);
      break;
    }
    case 3: {
      // tiny brick breaker
      const cols = ['#ff4f6d', '#ffa23d', '#ffe23d', '#5dff8a', '#29c6ff'];
      const gone = Math.floor(tt * 2) % 40;
      for (let r = 0; r < 5; r++)
        for (let k = 0; k < 8; k++) {
          if ((r * 8 + k) * 7 % 40 < gone) continue;
          c.fillStyle = cols[r];
          c.fillRect(x + k * (w / 8) + 1, y + h * 0.1 + r * h * 0.07, w / 8 - 2, h * 0.05);
        }
      const bx2 = (Math.abs(((tt * 0.8) % 2) - 1) * 0.9 + 0.05) * w;
      const by2 = (Math.abs(((tt * 1.1) % 2) - 1) * 0.5 + 0.4) * h;
      c.fillStyle = '#fff';
      c.fillRect(x + bx2, y + by2, px * 1.5, px * 1.5);
      c.fillRect(x + bx2 - w * 0.1, y + h * 0.92, w * 0.22, px * 1.2);
      break;
    }
    default: {
      // attract mode: big blinking "INSERT COIN"
      c.fillStyle = `hsl(${(tt * 80) % 360},90%,60%)`;
      for (let i = 0; i < 6; i++) {
        const a = tt * 1.5 + (i * TAU) / 6;
        circ(c, x + w / 2 + Math.cos(a) * w * 0.3, y + h * 0.45 + Math.sin(a) * h * 0.25, px * 1.6);
        c.fill();
      }
      if (Math.floor(tt * 2) % 2) {
        c.fillStyle = '#ffe23d';
        c.font = `bold ${Math.max(5, Math.round(h * 0.13))}px monospace`;
        c.textAlign = 'center';
        c.fillText(t18('sign.coin'), x + w / 2, y + h * 0.9, w * 0.9);
      }
    }
  }
  c.restore();
  // scanlines + glass
  c.fillStyle = 'rgba(0,0,0,0.18)';
  const step = Math.max(2, h / 24);
  for (let yy = y; yy < y + h; yy += step) c.fillRect(x, yy, w, step * 0.4);
  c.fillStyle = 'rgba(255,255,255,0.07)';
  poly(c, [x, y, x + w * 0.6, y, x, y + h * 0.7]);
  c.fill();
  if (s.dim < 1) {
    c.fillStyle = `rgba(40,10,70,${1 - s.dim})`;
    c.fillRect(x, y, w, h);
  }
}

function carpet(c: Ctx, L: Layout, y0: number, R: () => number): void {
  const { w, h, u } = L;
  c.fillStyle = lin(c, 0, y0, 0, h, [
    [0, '#0c0420'],
    [1, '#160830'],
  ]);
  c.fillRect(0, y0, w, h - y0);
  const n = Math.round((w * (h - y0)) / (2600 * u * u));
  c.lineCap = 'round';
  c.lineJoin = 'round';
  for (let i = 0; i < n; i++) {
    const x = R() * w;
    const k = R();
    const y = y0 + k * (h - y0);
    const p = 0.35 + k * 0.9; // perspective
    const s = (8 + R() * 14) * u * p;
    const col = NEON[Math.floor(R() * NEON.length)];
    c.strokeStyle = rgba(col, 0.55 + k * 0.3);
    c.fillStyle = rgba(col, 0.55 + k * 0.3);
    c.lineWidth = 2.4 * u * p;
    const kind = Math.floor(R() * 5);
    c.save();
    c.translate(x, y);
    c.scale(1, 0.55);
    c.rotate(R() * TAU);
    if (kind === 0) {
      c.beginPath();
      c.moveTo(-s, 0);
      for (let j = 1; j <= 4; j++) c.lineTo(-s + (j * s) / 2, j % 2 ? -s * 0.4 : s * 0.4);
      c.stroke();
    } else if (kind === 1) {
      circ(c, 0, 0, s * 0.5);
      c.stroke();
    } else if (kind === 2) {
      poly(c, [0, -s * 0.6, s * 0.55, s * 0.4, -s * 0.55, s * 0.4]);
      c.stroke();
    } else if (kind === 3) {
      circ(c, 0, 0, s * 0.18);
      c.fill();
    } else {
      c.beginPath();
      c.arc(0, 0, s * 0.6, 0.3, 2.6);
      c.stroke();
    }
    c.restore();
  }
  // depth fade towards the back wall
  c.fillStyle = lin(c, 0, y0, 0, y0 + (h - y0) * 0.5, [
    [0, 'rgba(12,4,32,0.85)'],
    [1, 'rgba(12,4,32,0)'],
  ]);
  c.fillRect(0, y0, w, (h - y0) * 0.5);
}

const buildArcade: Builder = (b, f, L) => {
  const { w, h, u } = L;
  const R = rng(4242);
  const hy = L.narrow ? L.by(0.36) : h * 0.6;
  const ceil = L.narrow ? Math.max(L.fy0 * 0.5, 30 * u) : h * 0.085;
  const screens: Screen[] = [];
  const ex = new Extras(b, L.q >= 2);

  // back wall
  b.fillStyle = lin(b, 0, 0, 0, hy, [
    [0, '#12062a'],
    [0.5, '#1e0a40'],
    [1, '#2b0f52'],
  ]);
  b.fillRect(0, 0, w, hy);
  const pw = 120 * u;
  for (let x = 0, i = 0; x < w; x += pw, i++) {
    b.fillStyle = i % 2 ? 'rgba(255,255,255,0.025)' : 'rgba(0,0,0,0.12)';
    b.fillRect(x, ceil, pw, hy - ceil);
    b.fillStyle = 'rgba(0,0,0,0.35)';
    b.fillRect(x, ceil, 2 * u, hy - ceil);
  }
  // chevron wall stripe
  const sy = hy - 290 * u;
  b.fillStyle = 'rgba(0,0,0,0.25)';
  b.fillRect(0, sy - 18 * u, w, 36 * u);
  for (let x = 0; x < w; x += 40 * u) {
    b.fillStyle = rgba(NEON[Math.floor(x / (40 * u)) % 3], 0.18);
    poly(b, [x, sy - 14 * u, x + 20 * u, sy, x, sy + 14 * u, x + 10 * u, sy]);
    b.fill();
  }
  // long neon tubes
  b.save();
  b.shadowBlur = 18 * u;
  b.lineCap = 'round';
  for (const [yy, col] of [
    [sy - 26 * u, '#ff3df0'],
    [sy + 26 * u, '#29e6ff'],
  ] as [number, string][]) {
    b.shadowColor = col;
    b.strokeStyle = col;
    b.lineWidth = 4 * u;
    b.beginPath();
    b.moveTo(0, yy);
    b.lineTo(w, yy);
    b.stroke();
  }
  b.restore();

  // ceiling with truss and can lights
  b.fillStyle = lin(b, 0, 0, 0, ceil, [
    [0, '#05020c'],
    [1, '#0d0520'],
  ]);
  b.fillRect(0, 0, w, ceil);
  b.strokeStyle = '#2a2238';
  b.lineWidth = 3 * u;
  const ty = ceil - 18 * u;
  b.beginPath();
  b.moveTo(0, ty - 10 * u);
  b.lineTo(w, ty - 10 * u);
  b.moveTo(0, ty + 10 * u);
  b.lineTo(w, ty + 10 * u);
  for (let x = 0; x < w; x += 24 * u) {
    b.moveTo(x, ty - 10 * u);
    b.lineTo(x + 12 * u, ty + 10 * u);
    b.lineTo(x + 24 * u, ty - 10 * u);
  }
  b.stroke();
  const spots: { x: number; y: number; col: string; ph: number }[] = [];
  const nSpots = Math.max(4, Math.round(w / (300 * u)));
  for (let i = 0; i < nSpots; i++) {
    const x = ((i + 0.5) / nSpots) * w;
    const col = NEON[i % 4];
    b.fillStyle = '#1b1626';
    rr(b, x - 12 * u, ty + 8 * u, 24 * u, 26 * u, 4 * u);
    b.fill();
    b.fillStyle = shade(col, 0.6);
    ell(b, x, ty + 34 * u, 10 * u, 4 * u);
    b.fill();
    spots.push({ x, y: ty + 34 * u, col, ph: R() * TAU });
  }

  // far row of cabinets along the back wall
  const fs = 0.5 * u;
  const fstep = 96 * u;
  for (let x = fstep * 0.5 - R() * fstep * 0.3, i = 0; !L.narrow && x < w + fstep; x += fstep, i++) {
    const hue = NEON[(i * 5 + 1) % NEON.length];
    const scr = arcadeCabinet(b, x, hy + 6 * u, fs, hue, x < w / 2 ? 1 : -1, t18(`sign.game.${GAME_NAMES[i % GAME_NAMES.length]}`));
    screens.push({ ...scr, kind: i, seed: R(), dim: 0.75 });
  }
  // haze over the far row
  b.fillStyle = lin(b, 0, hy - 220 * u, 0, hy + 10 * u, [
    [0, 'rgba(60,20,110,0)'],
    [1, 'rgba(60,20,110,0.45)'],
  ]);
  b.fillRect(0, hy - 220 * u, w, 230 * u);
  // floor
  carpet(b, L, hy + 6 * u, R);
  b.fillStyle = 'rgba(0,0,0,0.5)';
  b.fillRect(0, hy + 2 * u, w, 6 * u);

  // signs ---------------------------------------------------------------
  const k = L.sideK;
  const lx = L.narrow ? w * 0.27 : L.side * 0.5;
  const rx = L.narrow ? w * 0.75 : w - L.side * 0.5;
  const sY = L.narrow ? L.by(0.14) : L.topY;
  const signS = L.narrow ? Math.min(52 * u, L.bandH * 0.085) : 64 * u * k;
  // ARCADE sign with backing
  b.font = `bold ${signS}px ${FONT}`;
  const word = t18('sign.arcade');
  const tw = b.measureText(word).width;
  rr(b, lx - tw / 2 - signS * 0.4, sY - signS * 0.85, tw + signS * 0.8, signS * 1.7, signS * 0.25);
  b.fillStyle = '#0c0718';
  b.fill();
  b.strokeStyle = '#3a2a5a';
  b.lineWidth = 3 * u;
  b.stroke();
  neonText(b, word, lx, sY, signS, '#ff3df0');
  // the broken last letter: prepare unlit sprite for flicker
  const last = word.slice(-1);
  b.font = `bold ${signS}px ${FONT}`;
  const eW = b.measureText(last).width;
  const eX = lx + tw / 2 - eW / 2;
  const eSpr = makeCanvas(eW + signS * 0.4, signS * 1.4);
  {
    const g = eSpr.getContext('2d')!;
    g.fillStyle = '#0c0718';
    g.fillRect(0, 0, eSpr.width, eSpr.height);
    g.font = `bold ${signS}px ${FONT}`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.lineWidth = signS * 0.12;
    g.strokeStyle = '#3d2a48';
    g.strokeText(last, eSpr.width / 2, eSpr.height / 2);
  }
  // sub sign
  neonText(b, t18('sign.open'), lx, sY + signS * 1.25, signS * 0.32, '#29e6ff');

  // HI-SCORE board
  const bw = (L.narrow ? Math.min(w * 0.36, 360 * u) : 330 * u * k);
  const bh = L.narrow ? Math.min(L.bandH * 0.25, bw * 0.75) : bw * 0.8;
  const bx = rx - bw / 2;
  const by = sY - bh * 0.45;
  rr(b, bx, by, bw, bh, 10 * u);
  b.fillStyle = '#05030c';
  b.fill();
  b.strokeStyle = '#29e6ff';
  b.lineWidth = 3 * u;
  b.save();
  b.shadowColor = '#29e6ff';
  b.shadowBlur = 14 * u;
  b.stroke();
  b.restore();
  neonText(b, t18('sign.hiscores'), rx, by + bh * 0.16, bh * 0.13, '#29e6ff');
  const rows = [
    ['1', 'ROCCO', '999990'],
    ['2', 'PIP', '870050'],
    ['3', 'HEDDA', '666666'],
    ['4', 'OLLE', '420000'],
    ['5', t18('sign.snail'), '000012'],
  ];
  b.font = `bold ${Math.round(bh * 0.1)}px "Courier New", monospace`;
  b.textBaseline = 'middle';
  rows.forEach((r, i) => {
    const yy = by + bh * (0.36 + i * 0.13);
    b.fillStyle = ['#ffe23d', '#ffffff', '#ff9a3d', '#7dff5a', '#ff5a7a'][i];
    b.textAlign = 'left';
    b.fillText(`${r[0]}. ${r[1]}`, bx + bw * 0.08, yy);
    b.textAlign = 'right';
    b.fillText(r[2], bx + bw * 0.92, yy);
  });

  // "NO SKATEBOARDS" sign – the hero rides one anyway
  if (!L.narrow) {
    const nx = L.narrow ? w * 0.5 : L.side * 0.5;
    const ny = L.narrow ? L.topY + L.fy0 * 0.05 : h * 0.38;
    const ns = (L.narrow ? 36 : 46) * u * (L.narrow ? 1 : k);
    if (!L.narrow) {
      rr(b, nx - ns * 1.6, ny - ns * 1.2, ns * 3.2, ns * 2.6, 6 * u);
      b.fillStyle = '#f4f1e8';
      b.fill();
      b.strokeStyle = '#222';
      b.lineWidth = 2 * u;
      b.stroke();
      // skateboard icon
      b.fillStyle = '#333';
      rr(b, nx - ns * 0.8, ny - ns * 0.25, ns * 1.6, ns * 0.3, ns * 0.15);
      b.fill();
      circ(b, nx - ns * 0.5, ny + ns * 0.17, ns * 0.12);
      b.fill();
      circ(b, nx + ns * 0.5, ny + ns * 0.17, ns * 0.12);
      b.fill();
      b.strokeStyle = '#d0202a';
      b.lineWidth = ns * 0.14;
      circ(b, nx, ny, ns * 0.95);
      b.stroke();
      b.beginPath();
      b.moveTo(nx - ns * 0.67, ny - ns * 0.67);
      b.lineTo(nx + ns * 0.67, ny + ns * 0.67);
      b.stroke();
      b.fillStyle = '#222';
      b.font = `bold ${Math.round(ns * 0.3)}px ${FONT}`;
      b.textAlign = 'center';
      b.fillText(t18('sign.noSkateboards'), nx, ny + ns * 1.15, ns * 3);
      b.fillStyle = '#b02';
      b.font = `italic ${Math.round(ns * 0.2)}px ${FONT}`;
      b.save();
      b.translate(nx + ns * 1.1, ny - ns * 0.95);
      b.rotate(0.25);
      b.fillText(t18('sign.sorryRocco'), 0, 0);
      b.restore();
    }
  }

  // near row ------------------------------------------------------------
  const nb = L.narrow ? L.ground + 8 * u : h * 0.92;
  const ns = (L.narrow ? 0.8 : clamp(k * 1.05, 0.8, 1.15)) * u;
  const step = 205 * ns;
  type Slot = { x: number; dir: 1 | -1; idx: number };
  const slots: Slot[] = [];
  if (L.narrow) {
    const n = Math.max(3, Math.floor(w / step));
    for (let i = 0; i < n; i++) slots.push({ x: ((i + 0.5) / n) * w, dir: i < n / 2 ? 1 : -1, idx: i < n / 2 ? i : n - 1 - i });
  } else {
    let i = 0;
    for (let x = L.side - 115 * ns; x > -60 * ns; x -= step) slots.push({ x, dir: 1, idx: i++ });
    i = 0;
    for (let x = w - L.side + 115 * ns; x < w + 60 * ns; x += step) slots.push({ x, dir: -1, idx: i++ });
  }
  const dancePads: { x: number; y: number; s: number }[] = [];
  let claw: { x: number; y: number; w: number; h: number; s: number } | null = null;
  // paint from the outside in so inner machines overlap outer ones
  slots.sort((a, b2) => Math.abs(b2.x - w / 2) - Math.abs(a.x - w / 2));
  let ci = 0;
  for (const sl of slots) {
    const hue = NEON[(ci++ * 3) % NEON.length];
    footShadow(b, sl.x, nb, 110 * ns, 0.55);
    if (sl.idx === 1 && sl.dir === 1) {
      // dance machine
      const s = ns;
      const sc = arcadeCabinet(b, sl.x, nb - 40 * s, s * 1.05, '#ff3df0', sl.dir, t18('sign.badgers'));
      screens.push({ ...sc, kind: 4, seed: R(), dim: 1 });
      b.fillStyle = '#1a1424';
      poly(b, [sl.x - 130 * s, nb, sl.x + 130 * s, nb, sl.x + 105 * s, nb - 44 * s, sl.x - 105 * s, nb - 44 * s]);
      b.fill();
      b.strokeStyle = '#6a5a8a';
      b.lineWidth = 2 * u;
      b.stroke();
      dancePads.push({ x: sl.x, y: nb - 22 * s, s });
    } else if (sl.idx === 1 && sl.dir === -1) {
      // claw machine
      const s = ns;
      const cw = 190 * s;
      const chh = 380 * s;
      const x0 = sl.x - cw / 2;
      const y0 = nb - chh;
      b.fillStyle = lin(b, x0, 0, x0 + cw, 0, [
        [0, '#c0186a'],
        [0.5, '#ff4fa8'],
        [1, '#a0105a'],
      ]);
      b.fillRect(x0, y0, cw, 50 * s);
      b.fillRect(x0, nb - 130 * s, cw, 130 * s);
      b.fillRect(x0, y0, 10 * s, chh);
      b.fillRect(x0 + cw - 10 * s, y0, 10 * s, chh);
      b.save();
      b.font = `900 ${Math.round(24 * s)}px ${FONT}`;
      b.textAlign = 'center';
      b.textBaseline = 'middle';
      b.fillStyle = '#fff6b0';
      b.fillText(t18('sign.megaClaw'), sl.x, y0 + 26 * s, cw - 20 * s);
      b.restore();
      // glass interior
      const gx = x0 + 10 * s;
      const gy = y0 + 50 * s;
      const gw = cw - 20 * s;
      const gh = chh - 180 * s;
      b.fillStyle = lin(b, 0, gy, 0, gy + gh, [
        [0, '#2a1a4a'],
        [1, '#3d2266'],
      ]);
      b.fillRect(gx, gy, gw, gh);
      // plush pile
      const pr = rng(77);
      for (let i = 0; i < 26; i++) {
        const px = gx + pr() * gw;
        const py = gy + gh - pr() * gh * 0.35;
        b.fillStyle = ['#ffd23f', '#7dd3ff', '#ff8ac2', '#a6ff7d', '#ffa64d', '#c9a2ff'][i % 6];
        circ(b, px, py, (10 + pr() * 8) * s);
        b.fill();
        b.fillStyle = '#222';
        circ(b, px - 3 * s, py - 2 * s, 1.6 * s);
        b.fill();
        circ(b, px + 3 * s, py - 2 * s, 1.6 * s);
        b.fill();
      }
      // a tiny Bruno plush sits on top of the pile, smug
      chr(b, 'bruno', gx + gw * 0.62, gy + gh - gh * 0.3, 0.22 * s, 'idle', 0.5, -1);
      claw = { x: gx, y: gy, w: gw, h: gh, s };
      // glass sheen
      b.fillStyle = 'rgba(255,255,255,0.08)';
      poly(b, [gx, gy, gx + gw * 0.35, gy, gx, gy + gh * 0.6]);
      b.fill();
      // prize chute & controls
      b.fillStyle = '#20102a';
      rr(b, x0 + 20 * s, nb - 90 * s, 60 * s, 50 * s, 6 * s);
      b.fill();
      b.fillStyle = '#ffe23d';
      circ(b, x0 + cw - 50 * s, nb - 110 * s, 9 * s);
      b.fill();
    } else {
      const sc = arcadeCabinet(b, sl.x, nb, ns, hue, sl.dir, t18(`sign.game.${GAME_NAMES[(ci * 7) % GAME_NAMES.length]}`));
      screens.push({ ...sc, kind: ci * 3 + 1, seed: R(), dim: 1 });
    }
  }

  // Bruno the bouncer guards the VIP rope at the far right
  if (!L.narrow && L.side > 380 * u) {
    const bx2 = w - L.side * 0.16;
    const ropeY = nb - 60 * ns;
    b.strokeStyle = '#c0102a';
    b.lineWidth = 7 * ns;
    b.beginPath();
    b.moveTo(bx2 - 120 * ns, ropeY);
    b.quadraticCurveTo(bx2 - 60 * ns, ropeY + 30 * ns, bx2 - 5 * ns, ropeY);
    b.stroke();
    for (const px of [bx2 - 120 * ns, bx2]) {
      b.fillStyle = lin(b, px - 6 * ns, 0, px + 6 * ns, 0, [
        [0, '#8a6a20'],
        [0.5, '#ffe08a'],
        [1, '#8a6a20'],
      ]);
      b.fillRect(px - 5 * ns, ropeY - 8 * ns, 10 * ns, nb - ropeY + 8 * ns);
      circ(b, px, ropeY - 10 * ns, 9 * ns);
      b.fill();
    }
    ex.add((c, t, e) => chr(c, 'bruno', bx2 + 40 * ns, nb + 4 * ns, 0.85 * ns, e > 0.6 ? 'taunt' : 'idle', t, -1));
  }

  // kids -------------------------------------------------------------------
  const kidS = (L.narrow ? 2.1 : 2.4) * ns;
  for (const sl of slots) {
    const x = sl.x;
    if (sl.idx === 0 && sl.dir === 1) {
      ex.add((c, t, e) => {
        footShadow(c, x + 70 * ns, nb, 34 * ns);
        chr(c, 'squirrel', x + 70 * ns, nb, kidS, hype('swing', e, t, 1), t, -1);
      });
    } else if (sl.idx === 1 && sl.dir === 1) {
      ex.add((c, t, e) => chr(c, 'frog', x, nb - 46 * ns, kidS, 'dance', t * (1 + e * 0.6), 1));
    } else if (sl.idx === 1 && sl.dir === -1) {
      ex.add((c, t, e) => {
        footShadow(c, x - 130 * ns, nb, 34 * ns);
        chr(c, 'duck', x - 130 * ns, nb, kidS, hype('idle', e, t, 2), t, 1, { lookX: 0.8 });
      });
    } else if (sl.idx === 0 && sl.dir === -1) {
      ex.add((c, t, e) => {
        footShadow(c, x - 75 * ns, nb, 34 * ns);
        chr(c, 'parrot', x - 75 * ns, nb - 20 * ns, kidS * 0.9, hype('talk', e, t, 3), t, 1);
      });
    }
  }
  // the snail slowly hauling a looong ticket strip across the floor
  const snailY = L.narrow ? L.ground + 14 * u : h - 22 * u;
  ex.add((c, t) => {
    const span = w + 400 * u;
    const x = ((t * 14 * u) % span) - 200 * u;
    c.fillStyle = '#ffcf5a';
    c.strokeStyle = '#b08020';
    c.lineWidth = 1 * u;
    for (let i = 0; i < 9; i++) {
      const tx = x - 40 * u - i * 22 * u;
      const ty = snailY + Math.sin(i * 0.9 + t) * 3 * u;
      c.fillRect(tx, ty - 6 * u, 20 * u, 12 * u);
      c.strokeRect(tx, ty - 6 * u, 20 * u, 12 * u);
    }
    chr(c, 'snail', x, snailY - 6 * u, 1.3 * u, 'walk', t, 1);
  });

  // front layer: haze + vignette
  vignette(f, L, 0.6, '#05010e');
  f.fillStyle = lin(f, 0, 0, 0, ceil * 3, [
    [0, 'rgba(10,0,25,0.6)'],
    [1, 'rgba(10,0,25,0)'],
  ]);
  f.fillRect(0, 0, w, ceil * 3);

  return {
    mid(c, t, e) {
      for (const s of screens) drawScreen(c, s, t);
      // screen light spilling on the floor / onto the room
      c.save();
      c.globalCompositeOperation = 'lighter';
      for (const s of screens) {
        const fl = 0.75 + 0.25 * Math.sin(t * 7 + s.seed * 30);
        glowE(c, s.x + s.w / 2, s.y + s.h / 2, s.w * 1.1, s.h * 1.1, s.hue, 0.12 * fl * s.dim);
      }
      // dance pads
      for (const d of dancePads) {
        const beat = Math.floor(t * 2.2 * (1 + e * 0.6));
        const cols = ['#ff3df0', '#29e6ff', '#ffe23d', '#7dff5a'];
        for (let i = 0; i < 4; i++) {
          const on = (beat + i * 3) % 4 === 0 || (e > 0.6 && (beat + i) % 2 === 0);
          const px = d.x + (i - 1.5) * 52 * d.s;
          c.fillStyle = on ? cols[i] : rgba(cols[i], 0.25);
          poly(c, [px, d.y - 13 * d.s, px + 16 * d.s, d.y, px + 6 * d.s, d.y, px + 6 * d.s, d.y + 11 * d.s, px - 6 * d.s, d.y + 11 * d.s, px - 6 * d.s, d.y, px - 16 * d.s, d.y]);
          c.fill();
          if (on) glow(c, px, d.y, 40 * d.s, cols[i], 0.6);
        }
      }
      c.restore();
      // claw
      if (claw) {
        const cl = claw;
        const cyc = (t * 0.25) % 1;
        const cx2 = cl.x + cl.w * (0.25 + 0.5 * (0.5 + 0.5 * Math.sin(t * 0.6)));
        const down = cyc < 0.5 ? 0 : Math.sin(((cyc - 0.5) / 0.5) * Math.PI);
        const cyy = cl.y + 10 * cl.s + down * cl.h * 0.45;
        c.strokeStyle = '#ccc';
        c.lineWidth = 1.5 * cl.s;
        c.beginPath();
        c.moveTo(cx2, cl.y);
        c.lineTo(cx2, cyy);
        c.stroke();
        c.fillStyle = '#d8d8e0';
        rr(c, cx2 - 9 * cl.s, cyy, 18 * cl.s, 12 * cl.s, 3 * cl.s);
        c.fill();
        c.strokeStyle = '#d8d8e0';
        c.lineWidth = 3 * cl.s;
        const open = 0.4 + 0.4 * (1 - down);
        for (const sd of [-1, 1]) {
          c.beginPath();
          c.moveTo(cx2 + sd * 6 * cl.s, cyy + 12 * cl.s);
          c.quadraticCurveTo(cx2 + sd * (14 + open * 10) * cl.s, cyy + 22 * cl.s, cx2 + sd * 6 * cl.s, cyy + 34 * cl.s);
          c.stroke();
        }
      }
      ex.draw(c, t, e);
    },
    top(c, t, e) {
      c.save();
      c.globalCompositeOperation = 'lighter';
      // sweeping light beams
      const len = h * 1.05;
      for (let i = 0; i < spots.length; i++) {
        const sp = spots[i];
        const a = Math.PI / 2 + Math.sin(t * (0.35 + e * 0.5) + sp.ph) * 0.55;
        const spread = 0.13;
        const x1 = sp.x + Math.cos(a - spread) * len;
        const y1 = sp.y + Math.sin(a - spread) * len;
        const x2 = sp.x + Math.cos(a + spread) * len;
        const y2 = sp.y + Math.sin(a + spread) * len;
        const g = c.createLinearGradient(sp.x, sp.y, sp.x + Math.cos(a) * len, sp.y + Math.sin(a) * len);
        const al = 0.09 + e * 0.12 + (e > 0.6 ? 0.06 * Math.sin(t * 9 + i) : 0);
        g.addColorStop(0, rgba(sp.col, al * 1.8));
        g.addColorStop(1, rgba(sp.col, 0));
        c.fillStyle = g;
        poly(c, [sp.x, sp.y, x1, y1, x2, y2]);
        c.fill();
        glow(c, sp.x, sp.y, 26 * u, sp.col, 0.5 + e * 0.3);
        // pool of light on the floor
        const fx = sp.x + Math.cos(a) * ((h * 0.85 - sp.y) / Math.max(0.2, Math.sin(a)));
        glowE(c, fx, h * 0.85, 140 * u, 40 * u, sp.col, 0.12 + e * 0.1);
      }
      // sign glow pulsing with the music
      const pulse = 0.25 + 0.1 * Math.sin(t * 2) + e * 0.25;
      glowE(c, lx, sY, tw * 0.75, signS * 1.3, '#ff3df0', pulse);
      glowE(c, rx, by + bh / 2, bw * 0.7, bh * 0.7, '#29e6ff', 0.12 + e * 0.15);
      c.restore();
      // broken E flicker
      const fl = Math.sin(t * 13) + Math.sin(t * 31.7) + Math.sin(t * 3.1) * 1.5;
      if (fl < -0.8) c.drawImage(eSpr, eX - eSpr.width / 2, sY - eSpr.height / 2);
    },
    lite(c, t) {
      const fl = Math.sin(t * 13) + Math.sin(t * 31.7) + Math.sin(t * 3.1) * 1.5;
      if (fl < -0.8) c.drawImage(eSpr, eX - eSpr.width / 2, sY - eSpr.height / 2);
    },
  };
};

// ===========================================================================
// shared bits for the indoor scenes
// ===========================================================================

function plankWall(c: Ctx, x0: number, y0: number, w: number, h: number, pw: number, base: string, R: () => number, u: number): void {
  for (let x = x0; x < x0 + w; x += pw) {
    const col = shade(base, (R() - 0.5) * 0.18);
    c.fillStyle = lin(c, x, 0, x + pw, 0, [
      [0, shade(col, -0.12)],
      [0.5, col],
      [1, shade(col, -0.18)],
    ]);
    c.fillRect(x, y0, pw, h);
    c.lineWidth = 1 * u;
    for (let i = 0; i < 6; i++) {
      c.strokeStyle = `rgba(${R() > 0.5 ? '40,20,8' : '150,100,60'},${(0.12 + R() * 0.15).toFixed(2)})`;
      const gx = x + R() * pw;
      const ph = R() * 10;
      c.beginPath();
      c.moveTo(gx, y0);
      for (let y = y0; y <= y0 + h; y += 18 * u) c.lineTo(gx + Math.sin(y / (40 * u) + ph) * 2.5 * u, y);
      c.stroke();
    }
    if (R() < 0.35) {
      const ky = y0 + R() * h;
      c.fillStyle = 'rgba(50,25,10,0.35)';
      ell(c, x + pw * (0.3 + R() * 0.4), ky, 4 * u, 9 * u);
      c.fill();
    }
    c.fillStyle = 'rgba(0,0,0,0.45)';
    c.fillRect(x, y0, 1.6 * u, h);
    c.fillStyle = 'rgba(255,220,170,0.08)';
    c.fillRect(x + 1.6 * u, y0, 1.2 * u, h);
  }
}

function plankFloor(c: Ctx, y0: number, w: number, h: number, base: string, R: () => number, u: number): void {
  let y = y0;
  let rh = 14 * u;
  while (y < h) {
    const pl = 260 * u * (rh / (14 * u));
    let x = -R() * pl;
    while (x < w) {
      const len = pl * (0.6 + R() * 0.8);
      c.fillStyle = shade(base, (R() - 0.5) * 0.2 - (1 - (y - y0) / Math.max(1, h - y0)) * 0.15);
      c.fillRect(x, y, len, rh);
      c.fillStyle = 'rgba(0,0,0,0.35)';
      c.fillRect(x, y, 1.2 * u, rh);
      c.strokeStyle = 'rgba(40,20,5,0.15)';
      c.lineWidth = 0.8 * u;
      c.beginPath();
      c.moveTo(x, y + rh * (0.3 + R() * 0.4));
      c.lineTo(x + len, y + rh * (0.3 + R() * 0.4));
      c.stroke();
      x += len;
    }
    c.fillStyle = 'rgba(0,0,0,0.3)';
    c.fillRect(0, y, w, 1.2 * u);
    y += rh;
    rh *= 1.09;
  }
}

/** wall sconce with a warm glow (static part) */
function sconce(c: Ctx, x: number, y: number, s: number, col = '#ffd08a'): void {
  c.save();
  c.globalCompositeOperation = 'lighter';
  glowE(c, x, y - 10 * s, 120 * s, 150 * s, '#ff9a40', 0.35);
  c.restore();
  c.fillStyle = '#6a4a20';
  rr(c, x - 8 * s, y + 10 * s, 16 * s, 26 * s, 4 * s);
  c.fill();
  c.fillStyle = lin(c, 0, y - 30 * s, 0, y + 12 * s, [
    [0, shade(col, 0.4)],
    [1, col],
  ]);
  poly(c, [x - 16 * s, y + 12 * s, x + 16 * s, y + 12 * s, x + 10 * s, y - 30 * s, x - 10 * s, y - 30 * s]);
  c.fill();
}

function frame(c: Ctx, x: number, y: number, w: number, h: number, s: number, col = '#c89a3a'): void {
  c.fillStyle = 'rgba(0,0,0,0.35)';
  c.fillRect(x + 6 * s, y + 8 * s, w, h);
  c.fillStyle = lin(c, x, y, x + w, y + h, [
    [0, shade(col, 0.3)],
    [0.5, col],
    [1, shade(col, -0.35)],
  ]);
  c.fillRect(x, y, w, h);
  c.fillStyle = shade(col, -0.5);
  c.fillRect(x + 8 * s, y + 8 * s, w - 16 * s, h - 16 * s);
}

// ===========================================================================
// GAME ROOM – wood-panelled basement den
// ===========================================================================

const buildGameRoom: Builder = (b, f, L) => {
  const { w, h, u } = L;
  const R = rng(777);
  const ex = new Extras(b, L.q >= 2);
  const floorY = L.narrow ? L.by(0.42) : h * 0.72;
  const railY = L.narrow ? L.by(0.02) : h * 0.5;
  const kT = L.narrow ? clamp(L.bandH / (520 * u), 0.5, 1.05) : L.sideK;
  const kB = L.narrow ? clamp((h - L.fy1) / (380 * u), 0.5, 1.05) : L.sideK;

  // walls
  plankWall(b, 0, 0, w, floorY, 64 * u, '#7a4a26', R, u);
  b.fillStyle = 'rgba(30,12,4,0.35)';
  b.fillRect(0, railY, w, floorY - railY);
  const panW = 180 * u;
  for (let x = 12 * u; x < w; x += panW) {
    b.strokeStyle = 'rgba(0,0,0,0.35)';
    b.lineWidth = 3 * u;
    b.strokeRect(x, railY + 30 * u, panW - 24 * u, floorY - railY - 60 * u);
    b.strokeStyle = 'rgba(255,200,140,0.12)';
    b.lineWidth = 1.5 * u;
    b.strokeRect(x + 3 * u, railY + 33 * u, panW - 24 * u, floorY - railY - 60 * u);
  }
  b.fillStyle = lin(b, 0, railY - 10 * u, 0, railY + 12 * u, [
    [0, '#a8743e'],
    [0.5, '#5a3416'],
    [1, '#2a1406'],
  ]);
  b.fillRect(0, railY - 10 * u, w, 22 * u);
  const ceil = L.narrow ? 26 * u : h * 0.05;
  b.fillStyle = lin(b, 0, 0, 0, ceil, [
    [0, '#1a0c04'],
    [1, '#3a2010'],
  ]);
  b.fillRect(0, 0, w, ceil);
  b.fillStyle = '#20100a';
  b.fillRect(0, ceil, w, 6 * u);
  plankFloor(b, floorY, w, h, '#4a2c16', R, u);
  b.fillStyle = lin(b, 0, floorY - 26 * u, 0, floorY, [
    [0, '#3a1e0c'],
    [1, '#24120a'],
  ]);
  b.fillRect(0, floorY - 26 * u, w, 26 * u);
  b.fillStyle = 'rgba(0,0,0,0.55)';
  b.fillRect(0, floorY, w, 6 * u);
  b.fillStyle = rad(b, w / 2, h * 0.35, h * 0.1, Math.hypot(w, h) * 0.6, [
    [0, 'rgba(255,190,110,0.18)'],
    [1, 'rgba(0,0,0,0.35)'],
  ]);
  b.fillRect(0, 0, w, h);

  // GAME ON neon
  const gx = L.narrow ? w * 0.22 : L.side * 0.42;
  const gy = L.narrow ? L.by(0.12) : h * 0.13;
  const gs = 54 * u * kT;
  rr(b, gx - gs * 2.1, gy - gs * 0.75, gs * 4.2, gs * 1.5, 10 * u);
  b.fillStyle = 'rgba(20,8,4,0.85)';
  b.fill();
  neonText(b, t18('sign.gameOn'), gx, gy, gs, '#ff5a3d');

  // dartboard
  const dx = L.narrow ? w * 0.5 : L.side * 0.38;
  const dy = L.narrow ? L.by(0.2) : h * 0.33;
  const dr = 70 * u * kT;
  b.fillStyle = 'rgba(0,0,0,0.4)';
  circ(b, dx + 6 * u, dy + 8 * u, dr * 1.25);
  b.fill();
  b.fillStyle = '#2a1a10';
  circ(b, dx, dy, dr * 1.25);
  b.fill();
  for (let i = 0; i < 20; i++) {
    const a0 = (i / 20) * TAU - Math.PI / 20 - Math.PI / 2;
    const a1 = a0 + TAU / 20;
    const dark = i % 2 === 0;
    const rings: [number, number, string][] = [
      [1.0, 0.92, dark ? '#d02020' : '#1a8a3a'],
      [0.92, 0.62, dark ? '#151515' : '#f3e5c0'],
      [0.62, 0.55, dark ? '#d02020' : '#1a8a3a'],
      [0.55, 0.14, dark ? '#151515' : '#f3e5c0'],
    ];
    for (const [r0, r1, col] of rings) {
      b.fillStyle = col;
      b.beginPath();
      b.arc(dx, dy, dr * r0, a0, a1);
      b.arc(dx, dy, dr * r1, a1, a0, true);
      b.closePath();
      b.fill();
    }
  }
  b.fillStyle = '#1a8a3a';
  circ(b, dx, dy, dr * 0.14);
  b.fill();
  b.fillStyle = '#d02020';
  circ(b, dx, dy, dr * 0.06);
  b.fill();
  b.strokeStyle = 'rgba(200,200,200,0.5)';
  b.lineWidth = 1 * u;
  for (const r of [1, 0.92, 0.62, 0.55, 0.14]) {
    circ(b, dx, dy, dr * r);
    b.stroke();
  }
  // darts already stuck – mostly *around* the board
  for (const [ox, oy] of [
    [1.35, -0.6],
    [0.3, 0.2],
    [-1.5, 1.1],
    [0.9, 1.45],
  ]) {
    const px = dx + ox * dr;
    const py = dy + oy * dr;
    b.strokeStyle = '#ddd';
    b.lineWidth = 2 * u;
    b.beginPath();
    b.moveTo(px, py);
    b.lineTo(px + 18 * u, py + 6 * u);
    b.stroke();
    b.fillStyle = '#ffcc00';
    poly(b, [px + 18 * u, py + 6 * u, px + 30 * u, py, px + 30 * u, py + 12 * u]);
    b.fill();
  }
  // chalkboard
  if (!L.narrow) {
    const cbx = L.narrow ? w * 0.75 : L.side * 0.8;
    const cby = L.narrow ? L.topY * 0.95 : h * 0.31;
    const cbw = 160 * u * kT;
    const cbh = 120 * u * kT;
    frame(b, cbx - cbw / 2, cby - cbh / 2, cbw, cbh, u * kT, '#8a5a2a');
    b.fillStyle = '#22302a';
    b.fillRect(cbx - cbw / 2 + 8 * u * kT, cby - cbh / 2 + 8 * u * kT, cbw - 16 * u * kT, cbh - 16 * u * kT);
    b.fillStyle = 'rgba(240,240,230,0.85)';
    b.font = `${Math.round(16 * u * kT)}px "Comic Sans MS", "Chalkboard SE", ${FONT}`;
    b.textAlign = 'left';
    b.textBaseline = 'middle';
    [t18('sign.darts.1'), t18('sign.darts.2'), t18('sign.darts.3'), t18('sign.darts.4')].forEach((ln, i) =>
      b.fillText(ln, cbx - cbw / 2 + 16 * u * kT, cby - cbh / 2 + (28 + i * 21) * u * kT, cbw - 30 * u * kT),
    );
  }

  // Employee of the month: Bruno
  if (!L.narrow) {
    const ex1 = w - L.side * 0.2;
    const ey1 = h * 0.4;
    const eW = 120 * u * kT;
    const eH = 150 * u * kT;
    frame(b, ex1 - eW / 2, ey1 - eH / 2, eW, eH, u * kT, '#d8b04a');
    b.fillStyle = '#e8d8b0';
    b.fillRect(ex1 - eW / 2 + 10 * u * kT, ey1 - eH / 2 + 10 * u * kT, eW - 20 * u * kT, eH - 40 * u * kT);
    b.save();
    b.beginPath();
    b.rect(ex1 - eW / 2 + 10 * u * kT, ey1 - eH / 2 + 10 * u * kT, eW - 20 * u * kT, eH - 40 * u * kT);
    b.clip();
    chr(b, 'bruno', ex1, ey1 + eH * 0.62, 0.55 * u * kT, 'victory', 0.4, 1);
    b.restore();
    b.fillStyle = '#d8b04a';
    b.font = `bold ${Math.round(11 * u * kT)}px ${FONT}`;
    b.textAlign = 'center';
    b.textBaseline = 'middle';
    b.fillText(t18('sign.employee'), ex1, ey1 + eH / 2 - 18 * u * kT, eW - 16 * u);
  }

  const sconces: [number, number][] = L.narrow
    ? [
        [w * 0.06, L.by(0.12)],
        [w * 0.94, L.by(0.12)],
      ]
    : [
        [L.side * 0.1, h * 0.42],
        [L.side * 0.9, h * 0.15],
        [w - L.side * 0.9, h * 0.15],
        [w - L.side * 0.1, h * 0.15],
      ];
  for (const [sx, sy] of sconces) sconce(b, sx, sy, u * kT);

  // the singing trophy fish plaque (fish itself animated in mid)
  const fx = L.narrow ? w * 0.78 : w - L.side * 0.55;
  const fy = L.narrow ? L.by(0.18) : h * 0.21;
  const fk = (L.narrow ? 0.9 : 1.15) * u * kT;
  b.fillStyle = 'rgba(0,0,0,0.35)';
  ell(b, fx + 8 * fk, fy + 10 * fk, 120 * fk, 64 * fk);
  b.fill();
  b.fillStyle = lin(b, fx - 120 * fk, fy, fx + 120 * fk, fy, [
    [0, '#5a3010'],
    [0.5, '#9a6030'],
    [1, '#5a3010'],
  ]);
  ell(b, fx, fy, 118 * fk, 62 * fk);
  b.fill();
  b.strokeStyle = '#d8b04a';
  b.lineWidth = 3 * fk;
  ell(b, fx, fy, 108 * fk, 54 * fk);
  b.stroke();
  b.fillStyle = '#d8b04a';
  rr(b, fx - 50 * fk, fy + 34 * fk, 100 * fk, 16 * fk, 3 * fk);
  b.fill();
  b.fillStyle = '#3a2008';
  b.font = `bold ${Math.round(10 * fk)}px ${FONT}`;
  b.textAlign = 'center';
  b.textBaseline = 'middle';
  b.fillText(t18('sign.basso'), fx, fy + 42 * fk, 96 * fk);
  b.fillStyle = '#d02020';
  circ(b, fx + 88 * fk, fy + 30 * fk, 7 * fk);
  b.fill();

  // pool table (centre bottom)
  const ptW = L.narrow ? w * 0.42 : Math.min(w * 0.42, 820 * u);
  const ptX = w / 2;
  const ptY = L.narrow ? L.ground - 50 * u * kB : h * 0.86;
  const ptD = ptW * 0.22;
  b.fillStyle = 'rgba(0,0,0,0.45)';
  ell(b, ptX, ptY + 70 * u * kB, ptW * 0.6, 30 * u * kB);
  b.fill();
  b.fillStyle = '#3a1c08';
  for (const lx of [-0.45, 0.45]) b.fillRect(ptX + lx * ptW - 14 * u, ptY, 28 * u * kB, 70 * u * kB);
  b.fillStyle = lin(b, 0, ptY - ptD, 0, ptY + 30 * u, [
    [0, '#7a3c14'],
    [1, '#3a1606'],
  ]);
  poly(b, [ptX - ptW * 0.46, ptY - ptD, ptX + ptW * 0.46, ptY - ptD, ptX + ptW * 0.52, ptY + 8 * u, ptX - ptW * 0.52, ptY + 8 * u]);
  b.fill();
  b.fillRect(ptX - ptW * 0.52, ptY + 8 * u, ptW * 1.04, 34 * u * kB);
  b.fillStyle = lin(b, 0, ptY - ptD, 0, ptY, [
    [0, '#0f5a32'],
    [1, '#1a7a44'],
  ]);
  poly(b, [ptX - ptW * 0.43, ptY - ptD * 0.88, ptX + ptW * 0.43, ptY - ptD * 0.88, ptX + ptW * 0.48, ptY - 2 * u, ptX - ptW * 0.48, ptY - 2 * u]);
  b.fill();
  for (const col of ['#ffd200', '#1040c0', '#e02020', '#6a2aa0', '#ff7a00', '#108a40', '#8a1010', '#111', '#f8f8f0']) {
    const bx2 = ptX + (R() - 0.5) * ptW * 0.8;
    const by2 = ptY - ptD * (0.15 + R() * 0.65);
    const br = 8 * u * kB;
    b.fillStyle = 'rgba(0,0,0,0.3)';
    ell(b, bx2 + 3 * u, by2 + 3 * u, br, br * 0.6);
    b.fill();
    b.fillStyle = rad(b, bx2 - br * 0.3, by2 - br * 0.3, 0, br, [
      [0, shade(col, 0.5)],
      [1, col],
    ]);
    circ(b, bx2, by2, br);
    b.fill();
  }
  b.fillStyle = '#050505';
  for (const [px, py] of [
    [-0.45, -0.95],
    [0.45, -0.95],
    [-0.5, -0.05],
    [0.5, -0.05],
    [0, -0.97],
    [0, -0.03],
  ]) {
    ell(b, ptX + px * ptW, ptY + py * ptD, 11 * u * kB, 6 * u * kB);
    b.fill();
  }

  // foosball table (left bottom)
  const fbX = L.narrow ? w * 0.15 : L.side * 0.42;
  const fbY = L.narrow ? L.ground - 40 * u * kB : h * 0.86;
  const fbW = 300 * u * kB * (L.narrow ? 0.75 : 1);
  const fbD = fbW * 0.4;
  b.fillStyle = 'rgba(0,0,0,0.45)';
  ell(b, fbX, fbY + 80 * u * kB, fbW * 0.55, 24 * u * kB);
  b.fill();
  b.fillStyle = '#2a2a2a';
  for (const lx of [-0.42, 0.42]) b.fillRect(fbX + lx * fbW - 8 * u, fbY, 16 * u * kB, 80 * u * kB);
  b.fillStyle = '#b03020';
  poly(b, [fbX - fbW * 0.45, fbY - fbD, fbX + fbW * 0.45, fbY - fbD, fbX + fbW * 0.5, fbY, fbX - fbW * 0.5, fbY]);
  b.fill();
  b.fillStyle = '#8a2010';
  b.fillRect(fbX - fbW * 0.5, fbY, fbW, 40 * u * kB);
  b.fillStyle = '#2a8a3a';
  poly(b, [fbX - fbW * 0.41, fbY - fbD * 0.85, fbX + fbW * 0.41, fbY - fbD * 0.85, fbX + fbW * 0.45, fbY - 6 * u, fbX - fbW * 0.45, fbY - 6 * u]);
  b.fill();
  b.strokeStyle = 'rgba(255,255,255,0.6)';
  b.lineWidth = 1.5 * u;
  b.beginPath();
  b.moveTo(fbX, fbY - fbD * 0.85);
  b.lineTo(fbX, fbY - 6 * u);
  b.stroke();
  const rods: number[] = [];
  for (let i = 0; i < 6; i++) rods.push(fbX - fbW * 0.36 + (i * fbW * 0.72) / 5);

  // pinball machine (right bottom)
  const pbX = L.narrow ? w * 0.85 : w - L.side * 0.42;
  const pbY = L.narrow ? L.ground : h * 0.93;
  const pk = u * kB * (L.narrow ? 0.8 : 1.05);
  b.fillStyle = 'rgba(0,0,0,0.5)';
  ell(b, pbX, pbY, 130 * pk, 22 * pk);
  b.fill();
  b.fillStyle = '#c0c0c8';
  for (const lx of [-95, 95]) b.fillRect(pbX + lx * pk - 6 * pk, pbY - 140 * pk, 12 * pk, 140 * pk);
  b.fillStyle = lin(b, pbX - 110 * pk, 0, pbX + 110 * pk, 0, [
    [0, '#1a0a3a'],
    [0.5, '#4a1a8a'],
    [1, '#1a0a3a'],
  ]);
  poly(b, [pbX - 110 * pk, pbY - 140 * pk, pbX + 110 * pk, pbY - 140 * pk, pbX + 100 * pk, pbY - 230 * pk, pbX - 100 * pk, pbY - 230 * pk]);
  b.fill();
  b.fillStyle = lin(b, 0, pbY - 230 * pk, 0, pbY - 150 * pk, [
    [0, '#2a1060'],
    [1, '#3a1a7a'],
  ]);
  poly(b, [pbX - 96 * pk, pbY - 150 * pk, pbX + 96 * pk, pbY - 150 * pk, pbX + 80 * pk, pbY - 225 * pk, pbX - 80 * pk, pbY - 225 * pk]);
  b.fill();
  b.fillStyle = '#12082a';
  b.fillRect(pbX - 92 * pk, pbY - 400 * pk, 184 * pk, 175 * pk);
  b.fillStyle = lin(b, 0, pbY - 392 * pk, 0, pbY - 260 * pk, [
    [0, '#ff4fa8'],
    [0.5, '#7a2ad0'],
    [1, '#2a0a5a'],
  ]);
  b.fillRect(pbX - 84 * pk, pbY - 392 * pk, 168 * pk, 132 * pk);
  neonText(b, t18('sign.pinball.1'), pbX, pbY - 360 * pk, 30 * pk, '#ffe23d');
  neonText(b, t18('sign.pinball.2'), pbX, pbY - 326 * pk, 30 * pk, '#29e6ff');
  b.fillStyle = '#000';
  b.fillRect(pbX - 70 * pk, pbY - 296 * pk, 140 * pk, 26 * pk);
  const pinLights: { x: number; y: number; col: string; i: number }[] = [];
  for (let i = 0; i < 9; i++) {
    const a = i / 8;
    pinLights.push({ x: pbX - 70 * pk + a * 140 * pk, y: pbY - 165 * pk - Math.sin(a * Math.PI) * 45 * pk, col: NEON[i % NEON.length], i });
  }

  const lampX = w / 2;
  const lampY = h * 0.08;

  vignette(f, L, 0.6, '#140600');

  // extras
  const frogX = L.narrow ? w * 0.36 : L.side * 0.86;
  const frogY = L.narrow ? L.ground + 6 * u : h * 0.95;
  const kidS = 2.4 * u * kB;
  ex.add((c, t, e) => {
    const cyc = (t * 0.4) % 1;
    footShadow(c, frogX, frogY, 30 * kB * u);
    chr(c, 'frog', frogX, frogY - 30 * u * kB, kidS, cyc < 0.25 ? 'throw' : hype('idle', e, t, 4), t, -1);
  });
  ex.add((c, t, e) => {
    c.fillStyle = '#9a6a3a';
    c.fillRect(pbX - 40 * pk, pbY - 50 * pk, 80 * pk, 50 * pk);
    c.strokeStyle = '#5a3a1a';
    c.lineWidth = 3 * pk;
    c.strokeRect(pbX - 40 * pk, pbY - 50 * pk, 80 * pk, 50 * pk);
    chr(c, 'squirrel', pbX, pbY - 80 * pk, kidS * 0.95, e > 0.6 ? 'cheer' : 'swing', t * 1.4, -1);
  });
  if (!L.narrow) {
    const dx2 = w - L.side * 0.9;
    const dy2 = h * 0.96;
    ex.add((c, t, e) => {
      footShadow(c, dx2, dy2, 34 * u * kB);
      c.strokeStyle = '#d8b070';
      c.lineWidth = 5 * u;
      c.beginPath();
      c.moveTo(dx2 + 30 * u, dy2);
      c.lineTo(dx2 - 20 * u, dy2 - 210 * u * kB);
      c.stroke();
      c.fillStyle = '#3a7ad0';
      circ(c, dx2 - 20 * u, dy2 - 210 * u * kB, 3 * u);
      c.fill();
      chr(c, 'duck', dx2, dy2 - 30 * u * kB, kidS, hype('idle', e, t, 5), t, -1, { lookX: -0.6 });
    });
  }

  return {
    mid(c, t, e) {
      // singing fish
      const sing = 0.5 + 0.5 * Math.sin(t * 9);
      const turn = Math.max(0, Math.sin(t * 0.7));
      c.save();
      c.translate(fx, fy - 4 * fk);
      c.rotate(-0.08 + turn * 0.25);
      const fl = 150 * fk;
      const tail = Math.sin(t * 6) * 0.25 * (0.4 + e);
      c.fillStyle = '#4a6a20';
      c.save();
      c.translate(fl * 0.5, 0);
      c.rotate(tail);
      poly(c, [0, 0, fl * 0.3, -fl * 0.2, fl * 0.24, 0, fl * 0.3, fl * 0.2]);
      c.fill();
      c.restore();
      c.fillStyle = lin(c, 0, -fl * 0.25, 0, fl * 0.25, [
        [0, '#3a5a18'],
        [0.5, '#7a9a3a'],
        [1, '#d8d8a0'],
      ]);
      ell(c, 0, 0, fl * 0.55, fl * 0.24);
      c.fill();
      c.fillStyle = '#5a7a28';
      poly(c, [-fl * 0.1, -fl * 0.22, fl * 0.2, -fl * 0.36, fl * 0.26, -fl * 0.18]);
      c.fill();
      c.strokeStyle = 'rgba(30,50,10,0.35)';
      c.lineWidth = 1.2 * fk;
      for (let i = 0; i < 6; i++) {
        c.beginPath();
        c.arc(-fl * 0.05 + i * fl * 0.08, 0, fl * 0.1, -1, 1);
        c.stroke();
      }
      const mo = sing * 0.5 * (0.6 + e * 0.5);
      c.fillStyle = '#d8d8a0';
      c.beginPath();
      c.moveTo(-fl * 0.56, 0);
      c.lineTo(-fl * 0.32, -fl * 0.1 - mo * fl * 0.08);
      c.lineTo(-fl * 0.32, fl * 0.1 + mo * fl * 0.08);
      c.closePath();
      c.fill();
      c.fillStyle = '#3a0a0a';
      ell(c, -fl * 0.48, 0, fl * 0.06, fl * (0.02 + mo * 0.13));
      c.fill();
      c.fillStyle = '#fff';
      circ(c, -fl * 0.34, -fl * 0.1, fl * 0.06);
      c.fill();
      c.fillStyle = '#000';
      circ(c, -fl * 0.36, -fl * 0.1, fl * 0.03);
      c.fill();
      c.restore();
      c.fillStyle = '#ffe9a0';
      c.font = `bold ${Math.round(24 * fk)}px ${FONT}`;
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      for (let i = 0; i < 4; i++) {
        const k = (t * 0.5 + i / 4) % 1;
        c.globalAlpha = Math.sin(k * Math.PI) * sing;
        c.fillText(i % 2 ? '♪' : '♫', fx - 70 * fk - k * 60 * fk + Math.sin(k * 9 + i) * 10 * fk, fy - 30 * fk - k * 90 * fk);
      }
      c.globalAlpha = 1;
      // foosball rods
      for (let i = 0; i < rods.length; i++) {
        const rx2 = rods[i];
        const spin = Math.sin(t * (2 + i * 0.3) + i) * (0.5 + e);
        c.strokeStyle = '#c8c8d0';
        c.lineWidth = 3 * u * kB;
        c.beginPath();
        c.moveTo(rx2 - fbD * 0.1, fbY - fbD * 1.05);
        c.lineTo(rx2 + fbD * 0.1, fbY + 10 * u);
        c.stroke();
        for (let k = 0; k < 3; k++) {
          const kk = 0.2 + k * 0.3;
          const py = fbY - fbD * 1.05 + kk * (fbD * 1.05 + 10 * u);
          const px = rx2 - fbD * 0.1 + kk * fbD * 0.2;
          c.fillStyle = i % 2 ? '#2050d0' : '#e03030';
          rr(c, px - 4 * u * kB, py - 10 * u * kB + spin * 4 * u, 8 * u * kB, 16 * u * kB, 3 * u);
          c.fill();
        }
      }
      c.fillStyle = '#fff';
      circ(c, fbX + Math.sin(t * 1.7) * fbW * 0.35, fbY - fbD * 0.45 + Math.sin(t * 2.3) * fbD * 0.25, 5 * u * kB);
      c.fill();
      // pinball lights + score
      c.save();
      c.globalCompositeOperation = 'lighter';
      for (const pl of pinLights) {
        const on = (Math.floor(t * (6 + e * 8)) + pl.i) % 3 === 0;
        c.fillStyle = on ? pl.col : rgba(pl.col, 0.25);
        circ(c, pl.x, pl.y, 5 * pk);
        c.fill();
        if (on) glow(c, pl.x, pl.y, 22 * pk, pl.col, 0.6);
      }
      c.restore();
      c.fillStyle = '#ff9a2a';
      c.font = `bold ${Math.round(18 * pk)}px "Courier New", monospace`;
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillText(String(Math.floor(t * 1337) % 10000000).padStart(7, '0'), pbX, pbY - 283 * pk);
      // flying dart from the frog towards (near) the board
      const cyc = (t * 0.4) % 1;
      if (cyc > 0.22 && cyc < 0.5) {
        const k = (cyc - 0.22) / 0.28;
        const sx = frogX - 40 * u;
        const sy = frogY - 150 * u * kB;
        const tx = dx + dr * 1.6;
        const ty = dy + dr * 0.7;
        const px = sx + (tx - sx) * k;
        const py = sy + (ty - sy) * k - Math.sin(k * Math.PI) * 80 * u;
        c.strokeStyle = '#eee';
        c.lineWidth = 2 * u;
        c.beginPath();
        c.moveTo(px, py);
        c.lineTo(px + 22 * u, py + 4 * u);
        c.stroke();
        c.fillStyle = '#ffcc00';
        poly(c, [px + 22 * u, py + 4 * u, px + 32 * u, py - 2 * u, px + 32 * u, py + 10 * u]);
        c.fill();
      }
      ex.draw(c, t, e);
    },
    top(c, t, e) {
      const sw = Math.sin(t * 0.9) * 0.03;
      const lw = Math.min(w * 0.3, 420 * u);
      if (L.narrow) return;
      c.save();
      c.translate(lampX, 0);
      c.rotate(sw);
      c.strokeStyle = '#222';
      c.lineWidth = 2 * u;
      c.beginPath();
      c.moveTo(-lw * 0.3, 0);
      c.lineTo(-lw * 0.3, lampY);
      c.moveTo(lw * 0.3, 0);
      c.lineTo(lw * 0.3, lampY);
      c.stroke();
      c.globalCompositeOperation = 'lighter';
      const cone = c.createLinearGradient(0, lampY, 0, h);
      cone.addColorStop(0, `rgba(255,230,160,${0.2 + e * 0.1})`);
      cone.addColorStop(1, 'rgba(255,230,160,0)');
      c.fillStyle = cone;
      poly(c, [-lw * 0.48, lampY + 30 * u, lw * 0.48, lampY + 30 * u, lw * 0.9, h, -lw * 0.9, h]);
      c.fill();
      c.globalCompositeOperation = 'source-over';
      c.fillStyle = lin(c, 0, lampY, 0, lampY + 34 * u, [
        [0, '#2a8a4a'],
        [0.6, '#0f5a2a'],
        [1, '#0a3a1a'],
      ]);
      poly(c, [-lw * 0.42, lampY, lw * 0.42, lampY, lw * 0.5, lampY + 34 * u, -lw * 0.5, lampY + 34 * u]);
      c.fill();
      c.fillStyle = '#d8b04a';
      c.fillRect(-lw * 0.5, lampY + 30 * u, lw, 5 * u);
      c.fillRect(-lw * 0.42, lampY - 3 * u, lw * 0.84, 4 * u);
      c.globalCompositeOperation = 'lighter';
      for (const k of [-0.3, 0, 0.3]) glowE(c, k * lw, lampY + 36 * u, 70 * u, 26 * u, '#fff0b0', 0.8);
      c.restore();
      c.save();
      c.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 28; i++) {
        const px = lampX + Math.sin(i * 12.9 + t * 0.1) * lw * 0.6 + Math.sin(t * 0.3 + i) * 20 * u;
        const py = lampY + 60 * u + ((i * 37.7 * u + t * 6 * u) % (h * 0.6));
        glow(c, px, py, 3 * u, '#ffe8b0', 0.35);
      }
      for (const [sx, sy] of sconces) glowE(c, sx, sy - 10 * u, 60 * u * kT, 70 * u * kT, '#ffb060', 0.12 + 0.04 * Math.sin(t * 11 + sx));
      c.restore();
    },
  };
};

// ===========================================================================
// LIVING ROOM – cosy Scandinavian evening
// ===========================================================================

function monstera(c: Ctx, x: number, y: number, s: number, R: () => number): void {
  // pot
  c.fillStyle = lin(c, x - 40 * s, 0, x + 40 * s, 0, [
    [0, '#b8a690'],
    [0.5, '#e8dccb'],
    [1, '#a8957e'],
  ]);
  poly(c, [x - 42 * s, y - 80 * s, x + 42 * s, y - 80 * s, x + 32 * s, y, x - 32 * s, y]);
  c.fill();
  for (let i = 0; i < 9; i++) {
    const a = -Math.PI / 2 + (R() - 0.5) * 2.2;
    const len = (110 + R() * 90) * s;
    const ex = x + Math.cos(a) * len;
    const ey = y - 80 * s + Math.sin(a) * len;
    c.strokeStyle = '#3a6a2a';
    c.lineWidth = 3 * s;
    c.beginPath();
    c.moveTo(x, y - 80 * s);
    c.quadraticCurveTo(x + Math.cos(a) * len * 0.3, ey + 20 * s, ex, ey);
    c.stroke();
    const lr = (38 + R() * 20) * s;
    c.save();
    c.translate(ex, ey);
    c.rotate(a + Math.PI / 2);
    c.fillStyle = i % 3 ? '#2f7a3a' : '#3d9a4a';
    ell(c, 0, 0, lr, lr * 0.8);
    c.fill();
    // monstera slits
    c.strokeStyle = shade('#2f7a3a', -0.35);
    c.lineWidth = 2.4 * s;
    for (let k = -3; k <= 3; k++) {
      if (k === 0) continue;
      c.beginPath();
      c.moveTo(Math.sign(k) * lr * 0.35, k * lr * 0.12);
      c.lineTo(Math.sign(k) * lr * 0.98, k * lr * 0.2);
      c.stroke();
    }
    c.strokeStyle = 'rgba(200,255,180,0.35)';
    c.lineWidth = 1.5 * s;
    c.beginPath();
    c.moveTo(0, -lr * 0.8);
    c.lineTo(0, lr * 0.8);
    c.stroke();
    c.restore();
  }
}

const buildLivingRoom: Builder = (b, f, L) => {
  const { w, h, u } = L;
  const R = rng(9090);
  const ex = new Extras(b, L.q >= 2);
  const floorY = L.narrow ? L.by(0.45) : h * 0.74;
  const kT = L.narrow ? clamp(L.bandH / (560 * u), 0.5, 1.05) : L.sideK;
  const kB = L.narrow ? clamp((h - L.fy1) / (360 * u), 0.5, 1.05) : L.sideK;

  // wall: warm white with a sage accent below the picture rail
  b.fillStyle = lin(b, 0, 0, 0, floorY, [
    [0, '#d9cfbf'],
    [0.5, '#ece3d3'],
    [1, '#e2d6c2'],
  ]);
  b.fillRect(0, 0, w, floorY);
  for (let i = 0; i < (w * floorY) / (900 * u * u); i++) {
    b.fillStyle = `rgba(${R() > 0.5 ? '255,255,255' : '120,100,80'},0.05)`;
    b.fillRect(R() * w, R() * floorY, 2 * u, 2 * u);
  }
  const railY = L.narrow ? L.by(0.3) : h * 0.46;
  b.fillStyle = '#9fb3a0';
  b.fillRect(0, railY, w, floorY - railY);
  for (let x = 0; x < w; x += 22 * u) {
    b.fillStyle = 'rgba(0,0,0,0.05)';
    b.fillRect(x, railY, 2 * u, floorY - railY);
  }
  b.fillStyle = '#f6f1e8';
  b.fillRect(0, railY - 6 * u, w, 10 * u);
  b.fillStyle = 'rgba(0,0,0,0.12)';
  b.fillRect(0, railY + 4 * u, w, 3 * u);
  // floor: pale oak + skirting
  plankFloor(b, floorY, w, h, '#c9a57c', R, u);
  b.fillStyle = '#f7f3ec';
  b.fillRect(0, floorY - 16 * u, w, 16 * u);
  b.fillStyle = 'rgba(0,0,0,0.15)';
  b.fillRect(0, floorY, w, 4 * u);
  // rug
  const rugX = w / 2;
  const rugY = L.narrow ? L.ground - 10 * u : h * 0.9;
  const rugW = L.narrow ? w * 0.42 : Math.min(w * 0.36, 700 * u);
  b.save();
  b.translate(rugX, rugY);
  b.scale(1, 0.22);
  const rugCols = ['#e8dfcf', '#c86a4a', '#e8dfcf', '#2f4a5a', '#e8dfcf', '#d8a84a'];
  for (let i = 0; i < rugCols.length; i++) {
    b.fillStyle = rugCols[i];
    circ(b, 0, 0, rugW * (1 - i * 0.14));
    b.fill();
  }
  b.restore();

  // big window (left)
  const wx = L.narrow ? w * 0.3 : L.side * 0.5;
  const wy = L.narrow ? L.by(0.2) : h * 0.28;
  const ww = L.narrow ? Math.min(w * 0.28, 320 * u) : Math.min(L.side * 0.62, 340 * u * L.sideK);
  const wh = L.narrow ? L.bandH * 0.3 : h * 0.36;
  const win = { x: wx - ww / 2, y: wy - wh / 2, w: ww, h: wh };
  b.save();
  b.beginPath();
  b.rect(win.x, win.y, win.w, win.h);
  b.clip();
  b.fillStyle = lin(b, 0, win.y, 0, win.y + win.h, [
    [0, '#0b1838'],
    [0.6, '#1f3e6a'],
    [1, '#4a6a8a'],
  ]);
  b.fillRect(win.x, win.y, win.w, win.h);
  // aurora
  b.globalCompositeOperation = 'lighter';
  for (let i = 0; i < 3; i++) {
    b.fillStyle = lin(b, 0, win.y, 0, win.y + win.h * 0.5, [
      [0, 'rgba(80,255,170,0)'],
      [0.6, `rgba(80,255,170,${0.18 - i * 0.04})`],
      [1, 'rgba(80,255,170,0)'],
    ]);
    b.beginPath();
    b.moveTo(win.x, win.y + win.h * 0.1);
    for (let x = 0; x <= win.w; x += 6 * u) b.lineTo(win.x + x, win.y + win.h * (0.15 + i * 0.06) + Math.sin(x / (40 * u) + i * 2) * 12 * u);
    b.lineTo(win.x + win.w, win.y + win.h * 0.55);
    b.lineTo(win.x, win.y + win.h * 0.55);
    b.fill();
  }
  b.globalCompositeOperation = 'source-over';
  stars(b, R, win.x, win.y, win.w, win.h * 0.5, Math.round(ww / (6 * u)), u);
  b.fillStyle = '#fffbe8';
  circ(b, win.x + win.w * 0.75, win.y + win.h * 0.18, 16 * u * kT);
  b.fill();
  b.save();
  b.globalCompositeOperation = 'lighter';
  glow(b, win.x + win.w * 0.75, win.y + win.h * 0.18, 60 * u * kT, '#bcd8ff', 0.4);
  b.restore();
  // snowy hills + red cottages + pines
  const gy = win.y + win.h * 0.72;
  b.fillStyle = '#c8d8ec';
  b.beginPath();
  b.moveTo(win.x, gy);
  for (let x = 0; x <= win.w; x += 8 * u) b.lineTo(win.x + x, gy - Math.sin(x / (70 * u)) * 10 * u);
  b.lineTo(win.x + win.w, win.y + win.h);
  b.lineTo(win.x, win.y + win.h);
  b.fill();
  for (let i = 0; i < 4; i++) {
    const hx = win.x + win.w * (0.1 + i * 0.24);
    const hy2 = gy + 4 * u + (i % 2) * 8 * u;
    const hs = (18 + (i % 2) * 6) * u * kT;
    b.fillStyle = '#9a2a20';
    b.fillRect(hx, hy2 - hs, hs * 1.4, hs);
    b.fillStyle = '#f4f8ff';
    poly(b, [hx - 4 * u, hy2 - hs, hx + hs * 0.7, hy2 - hs * 1.7, hx + hs * 1.4 + 4 * u, hy2 - hs]);
    b.fill();
    b.fillStyle = '#ffd86a';
    b.fillRect(hx + hs * 0.25, hy2 - hs * 0.7, hs * 0.3, hs * 0.3);
    b.fillRect(hx + hs * 0.85, hy2 - hs * 0.7, hs * 0.3, hs * 0.3);
    b.save();
    b.globalCompositeOperation = 'lighter';
    glow(b, hx + hs * 0.7, hy2 - hs * 0.55, hs * 1.2, '#ffb040', 0.35);
    b.restore();
  }
  for (let i = 0; i < 7; i++) {
    const px = win.x + R() * win.w;
    const ph = (30 + R() * 30) * u * kT;
    b.fillStyle = '#1d3a3a';
    poly(b, [px, gy - ph, px - ph * 0.3, gy + 6 * u, px + ph * 0.3, gy + 6 * u]);
    b.fill();
    b.fillStyle = 'rgba(240,248,255,0.85)';
    poly(b, [px, gy - ph, px - ph * 0.12, gy - ph * 0.6, px + ph * 0.12, gy - ph * 0.6]);
    b.fill();
  }
  b.restore();
  // frame + mullions + sill
  b.strokeStyle = '#f8f5ef';
  b.lineWidth = 12 * u * kT;
  b.strokeRect(win.x, win.y, win.w, win.h);
  b.lineWidth = 6 * u * kT;
  b.beginPath();
  b.moveTo(win.x + win.w / 2, win.y);
  b.lineTo(win.x + win.w / 2, win.y + win.h);
  b.moveTo(win.x, win.y + win.h * 0.42);
  b.lineTo(win.x + win.w, win.y + win.h * 0.42);
  b.stroke();
  b.fillStyle = '#f8f5ef';
  b.fillRect(win.x - 22 * u, win.y + win.h, win.w + 44 * u, 12 * u);
  b.fillStyle = 'rgba(0,0,0,0.15)';
  b.fillRect(win.x - 22 * u, win.y + win.h + 12 * u, win.w + 44 * u, 5 * u);
  // linen curtains
  for (const sd of [-1, 1]) {
    const cx0 = sd < 0 ? win.x - 40 * u * kT : win.x + win.w + 40 * u * kT;
    b.fillStyle = lin(b, cx0 - 30 * u, 0, cx0 + 30 * u, 0, [
      [0, '#d8cbb4'],
      [0.5, '#f2eadb'],
      [1, '#cbbda4'],
    ]);
    b.beginPath();
    b.moveTo(cx0 - 34 * u * kT, win.y - 30 * u);
    b.lineTo(cx0 + 34 * u * kT, win.y - 30 * u);
    b.quadraticCurveTo(cx0 + sd * -10 * u, win.y + win.h * 0.6, cx0 + 40 * u * kT, win.y + win.h + 60 * u);
    b.lineTo(cx0 - 40 * u * kT, win.y + win.h + 60 * u);
    b.quadraticCurveTo(cx0 + sd * -20 * u, win.y + win.h * 0.6, cx0 - 34 * u * kT, win.y - 30 * u);
    b.fill();
    b.strokeStyle = 'rgba(120,100,70,0.25)';
    b.lineWidth = 2 * u;
    for (let k = -2; k <= 2; k++) {
      b.beginPath();
      b.moveTo(cx0 + k * 12 * u * kT, win.y - 28 * u);
      b.lineTo(cx0 + k * 15 * u * kT, win.y + win.h + 58 * u);
      b.stroke();
    }
  }
  b.fillStyle = '#3a3a3a';
  b.fillRect(win.x - 90 * u * kT, win.y - 34 * u, win.w + 180 * u * kT, 5 * u);
  // window-sill candles + cactus
  for (let i = 0; i < 3; i++) {
    const cxx = win.x + win.w * (0.15 + i * 0.1);
    b.fillStyle = '#fbf6ea';
    b.fillRect(cxx - 4 * u, win.y + win.h - 26 * u, 8 * u, 26 * u);
  }
  b.fillStyle = '#c86a4a';
  b.fillRect(win.x + win.w * 0.78, win.y + win.h - 18 * u, 24 * u, 18 * u);
  b.fillStyle = '#4a8a4a';
  rr(b, win.x + win.w * 0.78 + 6 * u, win.y + win.h - 48 * u, 12 * u, 32 * u, 6 * u);
  b.fill();
  const candles = [0, 1, 2].map((i) => ({ x: win.x + win.w * (0.15 + i * 0.1), y: win.y + win.h - 30 * u }));
  // advent star hanging in the window
  const starX = win.x + win.w * 0.5;
  const starY = win.y + win.h * 0.32;
  const starR = 34 * u * kT;
  b.strokeStyle = '#333';
  b.lineWidth = 1.2 * u;
  b.beginPath();
  b.moveTo(starX, win.y - 30 * u);
  b.lineTo(starX, starY - starR);
  b.stroke();
  b.fillStyle = '#fff1d0';
  b.beginPath();
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * TAU - Math.PI / 2;
    const r = i % 2 ? starR * 0.45 : starR;
    b.lineTo(starX + Math.cos(a) * r, starY + Math.sin(a) * r);
  }
  b.closePath();
  b.fill();

  // Olle portrait ("Grandpa Olle")
  const pX = L.narrow ? w * 0.56 : w - L.side * 0.62;
  const pY = L.narrow ? L.by(0.18) : h * 0.24;
  const pW = 150 * u * kT;
  const pH = 180 * u * kT;
  frame(b, pX - pW / 2, pY - pH / 2, pW, pH, u * kT, '#d8b860');
  b.fillStyle = lin(b, 0, pY - pH / 2, 0, pY + pH / 2, [
    [0, '#5a7a8a'],
    [1, '#2a3a4a'],
  ]);
  b.fillRect(pX - pW / 2 + 12 * u * kT, pY - pH / 2 + 12 * u * kT, pW - 24 * u * kT, pH - 24 * u * kT);
  b.save();
  b.beginPath();
  b.rect(pX - pW / 2 + 12 * u * kT, pY - pH / 2 + 12 * u * kT, pW - 24 * u * kT, pH - 24 * u * kT);
  b.clip();
  try {
    drawPortrait(b, 'olle', pX, pY + 6 * u * kT, pW * 0.85, { pose: 'idle', t: 0.3 });
  } catch {
    /* ignore */
  }
  b.restore();
  b.fillStyle = '#d8b860';
  rr(b, pX - 40 * u * kT, pY + pH / 2 + 8 * u, 80 * u * kT, 16 * u * kT, 3 * u);
  b.fill();
  b.fillStyle = '#3a2a10';
  b.font = `bold ${Math.round(10 * u * kT)}px ${FONT}`;
  b.textAlign = 'center';
  b.textBaseline = 'middle';
  b.fillText('MORFAR OLLE', pX, pY + pH / 2 + 16 * u * kT);

  // clock (hands animated)
  const clX = L.narrow ? w * 0.7 : L.side * 0.9;
  const clY = L.narrow ? L.by(0.12) : h * 0.12;
  const clR = 40 * u * kT;
  b.fillStyle = 'rgba(0,0,0,0.15)';
  circ(b, clX + 4 * u, clY + 6 * u, clR);
  b.fill();
  b.fillStyle = '#fbfaf6';
  circ(b, clX, clY, clR);
  b.fill();
  b.strokeStyle = '#2a2a2a';
  b.lineWidth = 3 * u;
  b.stroke();
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * TAU;
    b.fillStyle = '#2a2a2a';
    circ(b, clX + Math.cos(a) * clR * 0.8, clY + Math.sin(a) * clR * 0.8, (i % 3 ? 1.5 : 3) * u);
    b.fill();
  }

  // bookshelf (right, outer) with a tiny TV on the middle shelf
  const bsX = L.narrow ? w * 0.9 : w - L.side * 0.2;
  const bsW = (L.narrow ? 160 : 210) * u * kB;
  const bsBottom = floorY + 6 * u;
  const bsTop = L.narrow ? L.by(0.06) : h * 0.16;
  const shelves = 5;
  b.fillStyle = 'rgba(0,0,0,0.18)';
  b.fillRect(bsX - bsW / 2 + 10 * u, bsTop + 8 * u, bsW, bsBottom - bsTop);
  b.fillStyle = '#f4efe6';
  b.fillRect(bsX - bsW / 2, bsTop, bsW, bsBottom - bsTop);
  b.fillStyle = '#e0d8ca';
  b.fillRect(bsX - bsW / 2 + 8 * u, bsTop + 8 * u, bsW - 16 * u, bsBottom - bsTop - 16 * u);
  const shH = (bsBottom - bsTop - 16 * u) / shelves;
  let tvRect = { x: 0, y: 0, w: 0, h: 0 };
  const bookCols = ['#c86a4a', '#2f4a5a', '#d8a84a', '#8aa89a', '#e8dfcf', '#5a3a4a', '#a8c0d0', '#3a5a3a', '#e89a7a'];
  for (let s = 0; s < shelves; s++) {
    const sy = bsTop + 8 * u + (s + 1) * shH;
    b.fillStyle = '#f8f4ec';
    b.fillRect(bsX - bsW / 2, sy - 6 * u, bsW, 8 * u);
    b.fillStyle = 'rgba(0,0,0,0.15)';
    b.fillRect(bsX - bsW / 2 + 8 * u, sy - shH + 2 * u, bsW - 16 * u, 6 * u);
    if (s === 2) {
      const tw2 = bsW * 0.62;
      const th2 = shH * 0.62;
      tvRect = { x: bsX - tw2 / 2, y: sy - 6 * u - th2 - 6 * u, w: tw2, h: th2 };
      b.fillStyle = '#1a1a1a';
      rr(b, tvRect.x - 5 * u, tvRect.y - 5 * u, tvRect.w + 10 * u, tvRect.h + 10 * u, 4 * u);
      b.fill();
      b.fillStyle = '#333';
      b.fillRect(bsX - 10 * u, sy - 12 * u, 20 * u, 6 * u);
      continue;
    }
    let x = bsX - bsW / 2 + 12 * u;
    while (x < bsX + bsW / 2 - 24 * u) {
      if (R() < 0.12 && s !== 4) {
        // Dala horse / vase / plant
        const kind = Math.floor(R() * 3);
        if (kind === 0) {
          b.fillStyle = '#c8202a';
          const hx = x + 14 * u;
          const hy2 = sy - 6 * u;
          poly(b, [hx - 10 * u, hy2, hx - 8 * u, hy2 - 14 * u, hx + 6 * u, hy2 - 14 * u, hx + 10 * u, hy2 - 26 * u, hx + 14 * u, hy2 - 22 * u, hx + 10 * u, hy2 - 10 * u, hx + 10 * u, hy2]);
          b.fill();
          b.fillStyle = '#f8d040';
          b.fillRect(hx - 4 * u, hy2 - 12 * u, 8 * u, 2 * u);
        } else if (kind === 1) {
          b.fillStyle = '#7a9aa8';
          rr(b, x + 4 * u, sy - 6 * u - shH * 0.45, 22 * u, shH * 0.45, 8 * u);
          b.fill();
        } else {
          b.fillStyle = '#e8dccb';
          b.fillRect(x + 4 * u, sy - 26 * u, 22 * u, 20 * u);
          b.fillStyle = '#3a8a3a';
          for (let k = 0; k < 5; k++) {
            ell(b, x + 15 * u + (k - 2) * 6 * u, sy - 32 * u - (k % 2) * 6 * u, 6 * u, 11 * u, (k - 2) * 0.4);
            b.fill();
          }
        }
        x += 34 * u;
        continue;
      }
      const bw2 = (9 + R() * 12) * u;
      const bh2 = shH * (0.55 + R() * 0.35);
      const lean = R() < 0.08 ? 0.25 : 0;
      b.save();
      b.translate(x, sy - 6 * u);
      b.rotate(lean);
      b.fillStyle = bookCols[Math.floor(R() * bookCols.length)];
      b.fillRect(0, -bh2, bw2, bh2);
      b.fillStyle = 'rgba(255,255,255,0.35)';
      b.fillRect(bw2 * 0.2, -bh2 * 0.8, bw2 * 0.6, 2 * u);
      b.fillRect(bw2 * 0.2, -bh2 * 0.25, bw2 * 0.6, 2 * u);
      b.fillStyle = 'rgba(0,0,0,0.15)';
      b.fillRect(bw2 - 2 * u, -bh2, 2 * u, bh2);
      b.restore();
      x += bw2 + 1 * u + lean * 20 * u;
    }
  }
  b.fillStyle = '#f8f4ec';
  b.fillRect(bsX - bsW / 2 - 6 * u, bsTop - 6 * u, bsW + 12 * u, 10 * u);
  // trailing pothos on top
  b.strokeStyle = '#3a7a3a';
  b.lineWidth = 2 * u;
  b.fillStyle = '#d8c0a0';
  b.fillRect(bsX - bsW * 0.4, bsTop - 36 * u, 34 * u, 30 * u);
  for (let k = 0; k < 4; k++) {
    const vx = bsX - bsW * 0.4 + 6 * u + k * 8 * u;
    const len = (60 + k * 40) * u;
    b.beginPath();
    b.moveTo(vx, bsTop - 20 * u);
    b.quadraticCurveTo(vx - 30 * u, bsTop + len * 0.5, vx - 10 * u - k * 6 * u, bsTop + len);
    b.stroke();
    for (let j = 0; j < 6; j++) {
      const tt = j / 6;
      b.fillStyle = j % 2 ? '#4a9a4a' : '#3a8a3a';
      ell(b, vx - 18 * u * Math.sin(tt * 3) - k * 6 * u * tt, bsTop + len * tt, 7 * u, 5 * u, tt * 3);
      b.fill();
    }
  }

  // wood stove (right, inner) with a chimney pipe
  const stX = L.narrow ? w * 0.68 : w - L.side * 0.66;
  const stY = L.narrow ? L.ground : h * 0.93;
  const sk = u * kB * (L.narrow ? 0.85 : 1);
  b.fillStyle = 'rgba(0,0,0,0.3)';
  ell(b, stX, stY, 110 * sk, 18 * sk);
  b.fill();
  b.fillStyle = '#7a8088';
  rr(b, stX - 120 * sk, stY - 12 * sk, 240 * sk, 16 * sk, 4 * sk);
  b.fill();
  // flue: straight up, then an elbow into the wall
  const pipeTop = stY - 440 * sk;
  b.fillStyle = '#202224';
  b.fillRect(stX - 18 * sk, pipeTop, 36 * sk, stY - 280 * sk - pipeTop);
  b.fillStyle = 'rgba(255,255,255,0.08)';
  b.fillRect(stX - 12 * sk, pipeTop, 6 * sk, stY - 280 * sk - pipeTop);
  b.fillStyle = '#2a2c2e';
  circ(b, stX, pipeTop, 24 * sk);
  b.fill();
  b.fillStyle = '#9aa0a6';
  circ(b, stX, pipeTop, 30 * sk);
  b.fill();
  b.fillStyle = '#202224';
  circ(b, stX, pipeTop, 21 * sk);
  b.fill();
  b.fillStyle = lin(b, stX - 70 * sk, 0, stX + 70 * sk, 0, [
    [0, '#141516'],
    [0.35, '#3a3d40'],
    [1, '#101112'],
  ]);
  rr(b, stX - 70 * sk, stY - 290 * sk, 140 * sk, 270 * sk, 40 * sk);
  b.fill();
  b.fillStyle = '#0a0a0a';
  b.fillRect(stX - 50 * sk, stY - 24 * sk, 10 * sk, 14 * sk);
  b.fillRect(stX + 40 * sk, stY - 24 * sk, 10 * sk, 14 * sk);
  const fire = { x: stX, y: stY - 140 * sk, r: 48 * sk };
  b.fillStyle = '#0a0a0a';
  circ(b, fire.x, fire.y, fire.r + 10 * sk);
  b.fill();
  b.fillStyle = '#1a0a04';
  circ(b, fire.x, fire.y, fire.r);
  b.fill();
  // kettle on top
  b.fillStyle = '#c84a3a';
  ell(b, stX + 10 * sk, stY - 304 * sk, 34 * sk, 20 * sk);
  b.fill();
  b.fillStyle = '#a83a2a';
  b.fillRect(stX - 20 * sk, stY - 300 * sk, 60 * sk, 12 * sk);
  b.strokeStyle = '#333';
  b.lineWidth = 3 * sk;
  b.beginPath();
  b.arc(stX + 10 * sk, stY - 318 * sk, 18 * sk, Math.PI, 0);
  b.stroke();
  // firewood basket
  b.fillStyle = '#8a6a3a';
  rr(b, stX - 160 * sk, stY - 50 * sk, 70 * sk, 50 * sk, 8 * sk);
  b.fill();
  for (let i = 0; i < 4; i++) {
    b.fillStyle = '#b08050';
    circ(b, stX - 145 * sk + i * 14 * sk, stY - 54 * sk - (i % 2) * 8 * sk, 8 * sk);
    b.fill();
    b.fillStyle = '#d8b080';
    circ(b, stX - 145 * sk + i * 14 * sk, stY - 54 * sk - (i % 2) * 8 * sk, 4 * sk);
    b.fill();
  }

  // sofa (left, below the window)
  const soX = L.narrow ? w * 0.27 : L.side * 0.52;
  const soY = L.narrow ? L.ground : h * 0.94;
  const soW = (L.narrow ? Math.min(w * 0.4, 420 * u) : Math.min(L.side * 0.82, 480 * u)) * (L.narrow ? 1 : 1);
  const so = u * kB;
  b.fillStyle = 'rgba(0,0,0,0.3)';
  ell(b, soX, soY, soW * 0.55, 20 * so);
  b.fill();
  const sofaCol = '#7a8a9a';
  b.fillStyle = '#5a4030';
  for (const lx of [-0.42, 0.42]) b.fillRect(soX + lx * soW - 4 * so, soY - 24 * so, 8 * so, 24 * so);
  b.fillStyle = lin(b, 0, soY - 200 * so, 0, soY - 20 * so, [
    [0, shade(sofaCol, 0.1)],
    [1, shade(sofaCol, -0.25)],
  ]);
  rr(b, soX - soW / 2, soY - 200 * so, soW, 120 * so, 24 * so);
  b.fill();
  b.fillStyle = shade(sofaCol, -0.05);
  rr(b, soX - soW / 2 + 10 * so, soY - 100 * so, soW - 20 * so, 74 * so, 14 * so);
  b.fill();
  b.fillStyle = shade(sofaCol, 0.12);
  rr(b, soX - soW / 2 + 24 * so, soY - 108 * so, soW - 48 * so, 30 * so, 12 * so);
  b.fill();
  for (const sd of [-1, 1]) {
    b.fillStyle = lin(b, 0, soY - 140 * so, 0, soY - 20 * so, [
      [0, shade(sofaCol, 0.05)],
      [1, shade(sofaCol, -0.3)],
    ]);
    rr(b, soX + sd * (soW / 2 - 24 * so) - 28 * so, soY - 140 * so, 56 * so, 118 * so, 20 * so);
    b.fill();
  }
  // cushions + knitted throw
  const cush = ['#d8a84a', '#c86a4a', '#e8dfcf'];
  for (let i = 0; i < 3; i++) {
    const cxx = soX - soW * 0.3 + i * soW * 0.3;
    b.save();
    b.translate(cxx, soY - 140 * so);
    b.rotate((i - 1) * 0.15);
    b.fillStyle = cush[i];
    rr(b, -36 * so, -32 * so, 72 * so, 64 * so, 18 * so);
    b.fill();
    b.strokeStyle = 'rgba(0,0,0,0.12)';
    b.lineWidth = 2 * so;
    b.beginPath();
    b.moveTo(-20 * so, 0);
    b.lineTo(20 * so, 0);
    b.stroke();
    b.restore();
  }
  b.fillStyle = '#c99a5a';
  poly(b, [soX + soW * 0.12, soY - 196 * so, soX + soW * 0.3, soY - 200 * so, soX + soW * 0.34, soY - 40 * so, soX + soW * 0.14, soY - 30 * so]);
  b.fill();
  b.strokeStyle = 'rgba(90,60,20,0.35)';
  b.lineWidth = 3 * so;
  for (let k = 0; k < 8; k++) {
    b.beginPath();
    b.moveTo(soX + soW * 0.12 + k * 3 * so, soY - 190 * so + k * 20 * so);
    b.lineTo(soX + soW * 0.3 + k * 0.5 * so, soY - 194 * so + k * 20 * so);
    b.stroke();
  }
  // monstera by the sofa
  if (!L.narrow) monstera(b, soX - soW * 0.62, soY, so * 0.9, R);

  // arc floor lamp
  const laX = L.narrow ? w * 0.04 : Math.max(20 * u, soX - soW * 0.62);
  const laY = soY;
  const shadeX = soX + soW * 0.15;
  const shadeY = L.narrow ? soY - 330 * so : soY - 420 * so;
  b.fillStyle = '#e8e8e8';
  ell(b, laX, laY - 6 * u, 40 * so, 10 * so);
  b.fill();
  b.strokeStyle = '#c8c8c8';
  b.lineWidth = 5 * so;
  b.beginPath();
  b.moveTo(laX, laY - 8 * u);
  b.quadraticCurveTo(laX - 10 * so, shadeY - 160 * so, shadeX, shadeY - 30 * so);
  b.stroke();
  b.fillStyle = lin(b, shadeX - 50 * so, 0, shadeX + 50 * so, 0, [
    [0, '#c0c0c0'],
    [0.4, '#f8f8f8'],
    [1, '#a0a0a0'],
  ]);
  b.beginPath();
  b.arc(shadeX, shadeY, 50 * so, Math.PI, 0);
  b.closePath();
  b.fill();
  const lampGlow = { x: shadeX, y: shadeY + 4 * so, r: 50 * so };

  // cat tree (left edge) – the cat is at work, a squirrel took over
  const ctX = L.narrow ? w * 0.06 : L.side * 0.08;
  const ctY = L.narrow ? L.ground : h * 0.95;
  const ck = u * kB;
  b.fillStyle = '#c8b090';
  for (const [px, top] of [
    [-20, 300],
    [30, 180],
  ]) {
    b.fillRect(ctX + px * ck - 9 * ck, ctY - top * ck, 18 * ck, top * ck);
    b.strokeStyle = 'rgba(120,90,50,0.6)';
    b.lineWidth = 1.5 * ck;
    for (let y = ctY - top * ck; y < ctY; y += 5 * ck) {
      b.beginPath();
      b.moveTo(ctX + px * ck - 9 * ck, y);
      b.lineTo(ctX + px * ck + 9 * ck, y + 3 * ck);
      b.stroke();
    }
  }
  b.fillStyle = '#8a8a90';
  rr(b, ctX - 60 * ck, ctY - 14 * ck, 120 * ck, 14 * ck, 5 * ck);
  b.fill();
  rr(b, ctX - 10 * ck, ctY - 186 * ck, 80 * ck, 14 * ck, 5 * ck);
  b.fill();
  rr(b, ctX - 62 * ck, ctY - 310 * ck, 84 * ck, 16 * ck, 6 * ck);
  b.fill();
  b.fillStyle = '#6a6a72';
  rr(b, ctX - 50 * ck, ctY - 120 * ck, 60 * ck, 50 * ck, 14 * ck);
  b.fill();
  b.fillStyle = '#2a2a30';
  ell(b, ctX - 20 * ck, ctY - 95 * ck, 16 * ck, 14 * ck);
  b.fill();

  vignette(f, L, 0.42, '#1a0e04');
  // cold window light pooling on the floor
  f.save();
  f.globalCompositeOperation = 'lighter';
  glowE(f, wx + 40 * u, floorY + 50 * u, ww * 0.9, 50 * u, '#6a8aba', 0.12);
  f.restore();

  // extras
  const kid = 2.3 * u * kB;
  ex.add((c, t, e) => {
    // duck on the sofa reading the paper (with eye-holes, obviously)
    const dx = soX - soW * 0.18;
    const dy = soY - 96 * so;
    chr(c, 'duck', dx, dy, kid, e > 0.6 ? 'cheer' : 'idle', t, 1);
    if (e <= 0.6) {
      const nx = dx + 8 * so;
      const ny = dy - 80 * so + Math.sin(t * 0.8) * 2 * so;
      c.save();
      c.translate(nx, ny);
      c.rotate(-0.06);
      c.fillStyle = '#f4f1e6';
      c.fillRect(-62 * so, -46 * so, 124 * so, 86 * so);
      c.fillStyle = '#222';
      c.font = `900 ${Math.round(11 * so)}px ${FONT}`;
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillText(t18('sign.news'), 0, -34 * so, 112 * so);
      c.fillStyle = 'rgba(0,0,0,0.3)';
      for (let i = 0; i < 6; i++) c.fillRect(-54 * so, -18 * so + i * 9 * so, i === 2 ? 40 * so : 108 * so, 3 * so);
      c.fillStyle = '#ccc';
      c.fillRect(10 * so, -16 * so, 44 * so, 30 * so);
      c.strokeStyle = 'rgba(0,0,0,0.2)';
      c.beginPath();
      c.moveTo(0, -46 * so);
      c.lineTo(0, 40 * so);
      c.stroke();
      // eye holes peeking
      const look = Math.sin(t * 0.6) > 0.3 ? 1 : 0;
      c.fillStyle = '#fff';
      circ(c, -26 * so, -4 * so, 7 * so);
      c.fill();
      circ(c, -10 * so, -4 * so, 7 * so);
      c.fill();
      c.fillStyle = '#111';
      circ(c, -26 * so + look * 3 * so, -3 * so, 3 * so);
      c.fill();
      circ(c, -10 * so + look * 3 * so, -3 * so, 3 * so);
      c.fill();
      c.restore();
    }
  });
  ex.add((c, t, e) => chr(c, 'squirrel', ctX - 22 * ck, ctY - 312 * ck, kid * 0.85, e > 0.6 ? 'cheer' : 'idle', t * 0.7, 1));
  const snX = L.narrow ? w * 0.5 : w - L.side * 0.42;
  const snY = L.narrow ? L.ground + 4 * u : h * 0.975;
  ex.add((c, t) => {
    // snail on a pouf with a bowl of popcorn, watching the TV
    c.fillStyle = '#c8a070';
    ell(c, snX, snY - 10 * u * kB, 44 * u * kB, 22 * u * kB);
    c.fill();
    c.fillStyle = '#b08858';
    c.fillRect(snX - 44 * u * kB, snY - 10 * u * kB, 88 * u * kB, 10 * u * kB);
    chr(c, 'snail', snX, snY - 40 * u * kB, kid * 0.8, 'idle', t, 1, { lookX: 1 });
    c.fillStyle = '#d84a3a';
    poly(c, [snX + 30 * u * kB, snY - 46 * u * kB, snX + 60 * u * kB, snY - 46 * u * kB, snX + 55 * u * kB, snY - 26 * u * kB, snX + 35 * u * kB, snY - 26 * u * kB]);
    c.fill();
    c.fillStyle = '#fff8d8';
    for (let i = 0; i < 5; i++) {
      circ(c, snX + 36 * u * kB + i * 5 * u * kB, snY - 49 * u * kB - (i % 2) * 3 * u * kB, 4 * u * kB);
      c.fill();
    }
  });

  return {
    mid(c, t, e) {
      // snow outside
      c.save();
      c.beginPath();
      c.rect(win.x, win.y, win.w, win.h);
      c.clip();
      c.fillStyle = 'rgba(255,255,255,0.9)';
      for (let i = 0; i < 70; i++) {
        const sp = 18 + (i % 7) * 6;
        const x = win.x + ((i * 53.7 + Math.sin(t * 0.7 + i) * 14) % win.w);
        const y = win.y + ((i * 31.3 + t * sp * u) % win.h);
        circ(c, x, y, (0.8 + (i % 3) * 0.6) * u);
        c.fill();
      }
      c.restore();
      // stove fire
      c.save();
      c.beginPath();
      c.arc(fire.x, fire.y, fire.r, 0, TAU);
      c.clip();
      c.fillStyle = '#3a1004';
      c.fillRect(fire.x - fire.r, fire.y - fire.r, fire.r * 2, fire.r * 2);
      c.fillStyle = '#5a3018';
      for (let i = 0; i < 3; i++) {
        c.save();
        c.translate(fire.x, fire.y + fire.r * 0.55);
        c.rotate((i - 1) * 0.35);
        rr(c, -fire.r * 0.7, -fire.r * 0.1, fire.r * 1.4, fire.r * 0.22, fire.r * 0.1);
        c.fill();
        c.restore();
      }
      c.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 7; i++) {
        const fx2 = fire.x + (i - 3) * fire.r * 0.22;
        const fh = fire.r * (0.7 + 0.35 * Math.sin(t * 7 + i * 2.1) + 0.2 * Math.sin(t * 13 + i));
        const col = i % 2 ? '#ff7a1a' : '#ffb03a';
        c.fillStyle = rgba(col, 0.75);
        c.beginPath();
        c.moveTo(fx2 - fire.r * 0.18, fire.y + fire.r * 0.55);
        c.quadraticCurveTo(fx2 - fire.r * 0.2, fire.y + fire.r * 0.55 - fh * 0.6, fx2 + Math.sin(t * 5 + i) * fire.r * 0.1, fire.y + fire.r * 0.55 - fh);
        c.quadraticCurveTo(fx2 + fire.r * 0.2, fire.y + fire.r * 0.55 - fh * 0.6, fx2 + fire.r * 0.18, fire.y + fire.r * 0.55);
        c.fill();
      }
      glow(c, fire.x, fire.y + fire.r * 0.3, fire.r * 0.8, '#ffd070', 0.7);
      c.restore();
      // TV on the shelf shows… this very game
      if (tvRect.w > 0) {
        drawScreen(c, { ...tvRect, kind: 3, hue: '#8ac', seed: 0.3, dim: 1 }, t);
      }
      // clock hands
      const sec = t;
      c.strokeStyle = '#2a2a2a';
      c.lineCap = 'round';
      c.lineWidth = 3.5 * u * kT;
      const ha = (sec / 720) * TAU + 1.2;
      const ma = (sec / 60) * TAU;
      c.beginPath();
      c.moveTo(clX, clY);
      c.lineTo(clX + Math.sin(ha) * clR * 0.45, clY - Math.cos(ha) * clR * 0.45);
      c.moveTo(clX, clY);
      c.lineTo(clX + Math.sin(ma) * clR * 0.7, clY - Math.cos(ma) * clR * 0.7);
      c.stroke();
      c.strokeStyle = '#c8302a';
      c.lineWidth = 1.5 * u;
      const sa = Math.floor(sec) * (TAU / 60);
      c.beginPath();
      c.moveTo(clX, clY);
      c.lineTo(clX + Math.sin(sa) * clR * 0.78, clY - Math.cos(sa) * clR * 0.78);
      c.stroke();
      c.lineCap = 'butt';
      ex.draw(c, t, e);
    },
    top(c, t, e) {
      c.save();
      c.globalCompositeOperation = 'lighter';
      const fl = 0.85 + 0.15 * Math.sin(t * 9) * Math.sin(t * 5.3);
      glowE(c, fire.x, fire.y + fire.r * 2.2, fire.r * 4.5, fire.r * 1.2, '#ff8a30', 0.35 * fl);
      glow(c, fire.x, fire.y, fire.r * 3.5, '#ff7a20', 0.22 * fl + e * 0.1);
      glow(c, lampGlow.x, lampGlow.y + lampGlow.r * 0.2, lampGlow.r * 5, '#ffd8a0', 0.25);
      glowE(c, lampGlow.x, lampGlow.y + lampGlow.r * 0.2, lampGlow.r * 1.2, lampGlow.r * 0.4, '#fff4d8', 0.8);
      glow(c, starX, starY, starR * 3.2, '#ffcf80', 0.45 + 0.05 * Math.sin(t * 2));
      for (const cd of candles) {
        const k = 0.8 + 0.2 * Math.sin(t * 12 + cd.x);
        glowE(c, cd.x, cd.y - 4 * u, 4 * u, 8 * u, '#ffe0a0', 1);
        glow(c, cd.x, cd.y, 30 * u, '#ffa040', 0.35 * k);
      }
      if (tvRect.w > 0) glow(c, tvRect.x + tvRect.w / 2, tvRect.y + tvRect.h / 2, tvRect.w * 1.2, '#8ab8ff', 0.15 + 0.05 * Math.sin(t * 5));
      c.restore();
      // kettle steam
      c.fillStyle = 'rgba(255,255,255,0.25)';
      for (let i = 0; i < 5; i++) {
        const k = (t * 0.35 + i / 5) % 1;
        circ(c, stX + 40 * sk + Math.sin(k * 6 + i) * 8 * sk + k * 20 * sk, stY - 320 * sk - k * 90 * sk, (6 + k * 14) * sk);
        c.globalAlpha = 1 - k;
        c.fill();
      }
      c.globalAlpha = 1;
    },
    lite(c, t) {
      c.save();
      c.globalCompositeOperation = 'lighter';
      glow(c, fire.x, fire.y, fire.r * 1.5, '#ff7a20', 0.15 + 0.08 * Math.sin(t * 8));
      c.restore();
    },
  };
};

// ===========================================================================
// AMUSEMENT PARK – night carnival
// ===========================================================================

function hash(n: number): number {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

/** deterministic fireworks: time is split in slots, each slot may launch one rocket */
function fireworks(c: Ctx, L: Layout, t: number, e: number, region: { x0: number; x1: number; y0: number; y1: number }, rate: number): void {
  const slot = 0.5;
  const k0 = Math.floor(t / slot);
  const { u } = L;
  for (let k = k0 - 5; k <= k0; k++) {
    const hk = hash(k);
    if (hk > rate) continue;
    const age = t - k * slot;
    const x = region.x0 + hash(k + 0.1) * (region.x1 - region.x0);
    const y = region.y0 + hash(k + 0.2) * (region.y1 - region.y0);
    const col = ['#ff4f6d', '#ffd23f', '#5dffb0', '#29c6ff', '#ff7aff', '#ffffff'][Math.floor(hash(k + 0.3) * 6)];
    const rise = 0.55;
    if (age < rise) {
      const k2 = age / rise;
      const yy = L.h * 0.85 + (y - L.h * 0.85) * (1 - (1 - k2) * (1 - k2));
      glow(c, x, yy, 6 * u, '#ffe0a0', 0.9);
      continue;
    }
    const a = age - rise;
    if (a > 2) continue;
    const fade = Math.max(0, 1 - a / 2);
    const n = 28;
    const R0 = (90 + hash(k + 0.4) * 80) * u * (1 + e * 0.3);
    const rr2 = R0 * (1 - Math.exp(-a * 3));
    const drop = a * a * 30 * u;
    if (a < 0.15) glow(c, x, y, R0 * 0.8, col, 0.6 * (1 - a / 0.15));
    for (let i = 0; i < n; i++) {
      const ang = (i / n) * TAU + hash(k) * 3;
      const px = x + Math.cos(ang) * rr2;
      const py = y + Math.sin(ang) * rr2 + drop;
      glow(c, px, py, (8 + 5 * fade) * u, col, fade);
      glow(c, px, py, 2.5 * u, '#ffffff', fade);
      // trail
      glow(c, x + Math.cos(ang) * rr2 * 0.8, y + Math.sin(ang) * rr2 * 0.8 + drop * 0.7, 3 * u, col, fade * 0.5);
    }
  }
}

function stringLights(c: Ctx, x0: number, y0: number, x1: number, y1: number, sag: number, n: number, u: number): { x: number; y: number }[] {
  const pts: { x: number; y: number }[] = [];
  c.strokeStyle = 'rgba(20,10,30,0.9)';
  c.lineWidth = 1.5 * u;
  c.beginPath();
  for (let i = 0; i <= 40; i++) {
    const k = i / 40;
    const x = x0 + (x1 - x0) * k;
    const y = y0 + (y1 - y0) * k + Math.sin(k * Math.PI) * sag;
    if (i === 0) c.moveTo(x, y);
    else c.lineTo(x, y);
  }
  c.stroke();
  for (let i = 0; i < n; i++) {
    const k = (i + 0.5) / n;
    const x = x0 + (x1 - x0) * k;
    const y = y0 + (y1 - y0) * k + Math.sin(k * Math.PI) * sag + 5 * u;
    pts.push({ x, y });
    c.fillStyle = '#2a2030';
    c.fillRect(x - 2 * u, y - 6 * u, 4 * u, 4 * u);
  }
  return pts;
}

const buildPark: Builder = (b, f, L) => {
  const { w, h, u } = L;
  const R = rng(2024);
  const ex = new Extras(b, L.q >= 2);
  const horizon = L.narrow ? L.by(0.5) : h * 0.74;
  const kB = L.narrow ? clamp((h - L.fy1) / (360 * u), 0.5, 1.05) : L.sideK;

  // sky
  b.fillStyle = lin(b, 0, 0, 0, horizon, [
    [0, '#060826'],
    [0.45, '#151a52'],
    [0.75, '#3a1f6b'],
    [0.93, '#a43a7a'],
    [1, '#ff8a6a'],
  ]);
  b.fillRect(0, 0, w, horizon);
  stars(b, R, 0, 0, w, horizon * 0.7, Math.round((w * h) / (3500 * u * u)), u);
  // moon
  const mX = L.narrow ? w * 0.5 : w - L.side * 0.2;
  const mY = L.narrow ? L.by(0.12) : h * 0.1;
  b.save();
  b.globalCompositeOperation = 'lighter';
  glow(b, mX, mY, 140 * u, '#9ab0ff', 0.35);
  b.restore();
  b.fillStyle = '#fff6dc';
  circ(b, mX, mY, 34 * u);
  b.fill();
  b.fillStyle = 'rgba(200,180,150,0.4)';
  for (const [ox, oy, r] of [
    [-10, -8, 7],
    [8, 6, 9],
    [12, -14, 4],
  ]) {
    circ(b, mX + ox * u, mY + oy * u, r * u);
    b.fill();
  }
  // city skyline + hills
  let x = 0;
  while (x < w) {
    const bw2 = (30 + R() * 60) * u;
    const bh2 = (40 + R() * 140) * u * (L.narrow ? 0.6 : 1);
    b.fillStyle = '#1a1040';
    b.fillRect(x, horizon - bh2, bw2, bh2);
    b.fillStyle = 'rgba(255,210,120,0.5)';
    for (let yy = horizon - bh2 + 8 * u; yy < horizon - 6 * u; yy += 12 * u)
      for (let xx = x + 5 * u; xx < x + bw2 - 6 * u; xx += 10 * u) if (R() < 0.25) b.fillRect(xx, yy, 4 * u, 5 * u);
    x += bw2 + R() * 20 * u;
  }
  b.fillStyle = 'rgba(160,60,130,0.25)';
  b.fillRect(0, horizon - 200 * u, w, 200 * u);
  // ground: midway
  b.fillStyle = lin(b, 0, horizon, 0, h, [
    [0, '#2a1850'],
    [1, '#120a26'],
  ]);
  b.fillRect(0, horizon, w, h - horizon);
  for (let i = 0; i < 120; i++) {
    const gx = R() * w;
    const gy = horizon + R() * (h - horizon);
    b.fillStyle = `rgba(255,${Math.round(150 + R() * 100)},120,${0.04 + R() * 0.06})`;
    ell(b, gx, gy, (20 + R() * 40) * u, (3 + R() * 4) * u);
    b.fill();
  }

  // Ferris wheel supports (left)
  const fwR = L.narrow ? Math.min(L.bandH * 0.34, w * 0.2) : Math.min(L.side * 0.44, h * 0.32);
  const fwX = L.narrow ? w * 0.82 : L.side * 0.48;
  const fwY = L.narrow ? L.by(0.04) + fwR : h * 0.42;
  b.strokeStyle = '#c8c8e8';
  b.lineWidth = 7 * u;
  b.lineCap = 'round';
  for (const sd of [-1, 1]) {
    b.beginPath();
    b.moveTo(fwX, fwY);
    b.lineTo(fwX + sd * fwR * 0.62, horizon + 20 * u);
    b.stroke();
  }
  b.lineWidth = 3 * u;
  b.beginPath();
  b.moveTo(fwX - fwR * 0.3, fwY + (horizon - fwY) * 0.5);
  b.lineTo(fwX + fwR * 0.3, fwY + (horizon - fwY) * 0.5);
  b.stroke();
  b.lineCap = 'butt';

  // roller coaster (right): sample a track
  const cx0 = L.narrow ? -40 * u : w - L.side * 0.98;
  const cx1 = L.narrow ? w * 0.62 : w + 60 * u;
  const cyB = L.narrow ? L.by(0.42) : h * 0.6;
  const amp = L.narrow ? L.bandH * 0.3 : h * 0.3;
  const track: { x: number; y: number }[] = [];
  for (let i = 0; i <= 200; i++) {
    const k = i / 200;
    const xx = cx0 + (cx1 - cx0) * k;
    const yy = cyB - amp * (0.15 + 0.85 * Math.pow(Math.max(0, Math.sin(k * Math.PI * 2.2 + 0.3)), 1.4) * (1 - k * 0.45));
    track.push({ x: xx, y: yy });
  }
  const trackLen: number[] = [0];
  for (let i = 1; i < track.length; i++) trackLen.push(trackLen[i - 1] + Math.hypot(track[i].x - track[i - 1].x, track[i].y - track[i - 1].y));
  // lattice supports
  b.strokeStyle = 'rgba(170,150,220,0.55)';
  b.lineWidth = 2 * u;
  for (let i = 0; i < track.length; i += 6) {
    const p = track[i];
    b.beginPath();
    b.moveTo(p.x, p.y);
    b.lineTo(p.x, horizon + 10 * u);
    b.stroke();
    if (i + 6 < track.length) {
      const q = track[i + 6];
      for (let yy = p.y + 30 * u; yy < horizon; yy += 40 * u) {
        b.beginPath();
        b.moveTo(p.x, yy);
        b.lineTo(q.x, yy + 30 * u);
        b.stroke();
      }
    }
  }
  b.strokeStyle = '#e04a8a';
  b.lineWidth = 5 * u;
  for (const off of [0, 8 * u]) {
    b.beginPath();
    track.forEach((p, i) => (i ? b.lineTo(p.x, p.y + off) : b.moveTo(p.x, p.y + off)));
    b.stroke();
  }
  b.strokeStyle = '#5a2a5a';
  b.lineWidth = 2 * u;
  for (let i = 0; i < track.length; i += 2) {
    b.beginPath();
    b.moveTo(track[i].x, track[i].y);
    b.lineTo(track[i].x, track[i].y + 8 * u);
    b.stroke();
  }

  // big top tent (right, lower)
  const tX = L.narrow ? w * 0.8 : w - L.side * 0.42;
  const tY = L.narrow ? L.ground - 10 * u : h * 0.86;
  const tk = u * kB * (L.narrow ? 0.8 : 1.1);
  const tw2 = 300 * tk;
  for (let i = 0; i < 10; i++) {
    const a0 = i / 10;
    const a1 = (i + 1) / 10;
    b.fillStyle = i % 2 ? '#f4ecdc' : '#d02a3a';
    poly(b, [tX - tw2 / 2 + a0 * tw2, tY, tX - tw2 / 2 + a1 * tw2, tY, tX - tw2 / 2 + a1 * tw2, tY - 120 * tk, tX - tw2 / 2 + a0 * tw2, tY - 120 * tk]);
    b.fill();
    b.fillStyle = i % 2 ? '#d02a3a' : '#f4ecdc';
    poly(b, [tX - tw2 / 2 + a0 * tw2, tY - 120 * tk, tX - tw2 / 2 + a1 * tw2, tY - 120 * tk, tX, tY - 270 * tk]);
    b.fill();
  }
  b.fillStyle = '#1a0a1a';
  poly(b, [tX - 40 * tk, tY, tX + 40 * tk, tY, tX, tY - 90 * tk]);
  b.fill();
  b.fillStyle = '#ffd23f';
  b.fillRect(tX - tw2 / 2, tY - 126 * tk, tw2, 12 * tk);
  b.strokeStyle = '#333';
  b.lineWidth = 2 * tk;
  b.beginPath();
  b.moveTo(tX, tY - 270 * tk);
  b.lineTo(tX, tY - 320 * tk);
  b.stroke();
  b.fillStyle = '#ffd23f';
  poly(b, [tX, tY - 320 * tk, tX + 36 * tk, tY - 310 * tk, tX, tY - 298 * tk]);
  b.fill();
  // banner
  b.save();
  b.translate(tX, tY - 160 * tk);
  b.fillStyle = '#2a0a3a';
  rr(b, -130 * tk, -22 * tk, 260 * tk, 44 * tk, 6 * tk);
  b.fill();
  b.strokeStyle = '#ffd23f';
  b.lineWidth = 2 * tk;
  b.stroke();
  b.fillStyle = '#ffd23f';
  b.font = `900 ${Math.round(14 * tk)}px ${FONT}`;
  b.textAlign = 'center';
  b.textBaseline = 'middle';
  b.fillText(t18('sign.tonight.1'), 0, -6 * tk, 240 * tk);
  b.font = `italic ${Math.round(10 * tk)}px ${FONT}`;
  b.fillStyle = '#fff';
  b.fillText(t18('sign.tonight.2'), 0, 10 * tk, 240 * tk);
  b.restore();

  // corn dog stand (narrow: bottom middle, wide: right side inner)
  const sX = L.narrow ? w * 0.57 : w - L.side * 0.86;
  const sY = L.narrow ? L.ground : h * 0.95;
  const sk2 = u * kB * 0.9;
  b.fillStyle = '#7a3a1a';
  b.fillRect(sX - 80 * sk2, sY - 110 * sk2, 160 * sk2, 110 * sk2);
  b.fillStyle = '#ffd88a';
  b.fillRect(sX - 70 * sk2, sY - 100 * sk2, 140 * sk2, 50 * sk2);
  for (let i = 0; i < 6; i++) {
    b.fillStyle = i % 2 ? '#fff' : '#2a9ad0';
    poly(b, [sX - 95 * sk2 + i * 32 * sk2, sY - 150 * sk2, sX - 63 * sk2 + i * 32 * sk2, sY - 150 * sk2, sX - 63 * sk2 + i * 32 * sk2, sY - 120 * sk2, sX - 79 * sk2 + i * 32 * sk2, sY - 110 * sk2, sX - 95 * sk2 + i * 32 * sk2, sY - 120 * sk2]);
    b.fill();
  }
  b.fillStyle = '#3a1a0a';
  b.fillRect(sX - 80 * sk2, sY - 200 * sk2, 160 * sk2, 46 * sk2);
  b.fillStyle = '#ffe23d';
  b.font = `900 ${Math.round(22 * sk2)}px ${FONT}`;
  b.textAlign = 'center';
  b.textBaseline = 'middle';
  b.fillText(t18('sign.cornDogs'), sX, sY - 182 * sk2, 150 * sk2);
  b.font = `${Math.round(8 * sk2)}px ${FONT}`;
  b.fillStyle = '#fff';
  b.fillText(t18('sign.cornDogs.note'), sX, sY - 163 * sk2, 150 * sk2);

  // carousel (left, lower) – static canopy & base, horses animate
  const caX = L.narrow ? w * 0.22 : L.side * 0.5;
  const caY = L.narrow ? L.ground : h * 0.92;
  const ck = u * kB * (L.narrow ? 0.85 : 1.05);
  const caR = 190 * ck;
  const caTop = caY - 250 * ck;
  b.fillStyle = 'rgba(0,0,0,0.45)';
  ell(b, caX, caY + 4 * ck, caR * 1.1, 24 * ck);
  b.fill();
  b.fillStyle = lin(b, 0, caY - 40 * ck, 0, caY, [
    [0, '#c89a3a'],
    [1, '#6a4a1a'],
  ]);
  ell(b, caX, caY - 20 * ck, caR, 30 * ck);
  b.fill();
  b.fillRect(caX - caR, caY - 20 * ck, caR * 2, 18 * ck);
  ell(b, caX, caY - 2 * ck, caR, 30 * ck);
  b.fill();
  b.fillStyle = '#3a1a3a';
  ell(b, caX, caY - 24 * ck, caR * 0.95, 26 * ck);
  b.fill();
  const caLights: { x: number; y: number }[] = [];
  // canopy
  for (let i = 0; i < 12; i++) {
    const a0 = i / 12;
    const a1 = (i + 1) / 12;
    b.fillStyle = i % 2 ? '#ffd23f' : '#3a8ad0';
    poly(b, [caX - caR * 1.05 + a0 * caR * 2.1, caTop, caX - caR * 1.05 + a1 * caR * 2.1, caTop, caX, caTop - 110 * ck]);
    b.fill();
  }
  b.fillStyle = '#e04a8a';
  for (let i = 0; i < 12; i++) {
    const xx = caX - caR * 1.05 + ((i + 0.5) / 12) * caR * 2.1;
    b.beginPath();
    b.arc(xx, caTop, (caR * 2.1) / 24, 0, Math.PI);
    b.fill();
    caLights.push({ x: xx, y: caTop + 6 * ck });
  }
  b.fillStyle = '#ffd23f';
  circ(b, caX, caTop - 112 * ck, 10 * ck);
  b.fill();
  // central mirrored column
  b.fillStyle = lin(b, caX - 30 * ck, 0, caX + 30 * ck, 0, [
    [0, '#8a6a2a'],
    [0.5, '#ffe9a0'],
    [1, '#8a6a2a'],
  ]);
  b.fillRect(caX - 28 * ck, caTop, 56 * ck, caY - 24 * ck - caTop);
  b.fillStyle = 'rgba(180,220,255,0.6)';
  for (let k = 0; k < 4; k++) b.fillRect(caX - 20 * ck, caTop + 20 * ck + k * 40 * ck, 40 * ck, 28 * ck);

  // string lights across the top
  const bulbs: { x: number; y: number }[] = [];
  const sy0 = L.narrow ? L.by(0) : 0;
  for (let s = 0; s < 3; s++) {
    const y0 = sy0 + (s * 22 + 10) * u;
    bulbs.push(...stringLights(b, -20 * u, y0, w * 0.5, y0 + 10 * u, (L.narrow ? 50 : 90) * u, Math.round(w / (2 * 46 * u)), u));
    bulbs.push(...stringLights(b, w * 0.5, y0 + 10 * u, w + 20 * u, y0, (L.narrow ? 50 : 90) * u, Math.round(w / (2 * 46 * u)), u));
  }

  // "you must be this tall" sign
  const mtX = L.narrow ? w * 0.4 : L.side * 0.95;
  const mtY = L.narrow ? L.ground : h * 0.96;
  const mk = u * kB;
  b.fillStyle = '#5a3a1a';
  b.fillRect(mtX - 4 * mk, mtY - 170 * mk, 8 * mk, 170 * mk);
  b.fillStyle = '#ffd23f';
  rr(b, mtX - 4 * mk, mtY - 190 * mk, 100 * mk, 46 * mk, 6 * mk);
  b.fill();
  b.fillStyle = '#2a0a3a';
  b.font = `bold ${Math.round(11 * mk)}px ${FONT}`;
  b.textAlign = 'left';
  b.textBaseline = 'middle';
  b.fillText(t18('sign.tall.1'), mtX + 6 * mk, mtY - 176 * mk, 88 * mk);
  b.fillText(t18('sign.tall.2'), mtX + 6 * mk, mtY - 158 * mk, 88 * mk);

  vignette(f, L, 0.5, '#05021a');

  // extras
  const kid = 2.3 * u * kB;
  ex.add((c, t) => chr(c, 'snail', mtX + 26 * mk, mtY - 16 * mk, kid * 0.7, 'sad', t, -1));
  const vX = L.narrow ? w * 0.69 : L.side * 0.88;
  const vY = L.narrow ? L.ground + 4 * u : h * 0.97;
  const vend = [
    { dx: -40, dy: -260, col: '#ff4f6d' },
    { dx: 10, dy: -290, col: '#ffd23f' },
    { dx: 50, dy: -250, col: '#29c6ff' },
    { dx: -10, dy: -230, col: '#7dff5a' },
    { dx: 30, dy: -215, col: '#ff7aff' },
  ];
  ex.add((c, t, e) => {
    footShadow(c, vX, vY, 30 * mk);
    const hx = vX + 18 * mk;
    const hy2 = vY - 90 * mk;
    for (let i = 0; i < vend.length; i++) {
      const v = vend[i];
      const bx2 = vX + v.dx * mk + Math.sin(t * 1.3 + i) * 6 * mk;
      const by2 = vY + v.dy * mk + Math.cos(t * 1.1 + i) * 4 * mk;
      c.strokeStyle = 'rgba(255,255,255,0.6)';
      c.lineWidth = 1 * u;
      c.beginPath();
      c.moveTo(hx, hy2);
      c.quadraticCurveTo(bx2, by2 + 60 * mk, bx2, by2 + 30 * mk);
      c.stroke();
      c.fillStyle = v.col;
      ell(c, bx2, by2, 22 * mk, 27 * mk);
      c.fill();
      c.fillStyle = 'rgba(255,255,255,0.45)';
      ell(c, bx2 - 7 * mk, by2 - 9 * mk, 5 * mk, 8 * mk, -0.4);
      c.fill();
    }
    chr(c, 'duck', vX, vY, kid, hype('idle', e, t, 7), t, 1);
  });

  // crowd silhouettes along the bottom
  const crowd: { x: number; s: number; kind: number; ph: number; col: string }[] = [];
  const cn = Math.round(w / (46 * u));
  for (let i = 0; i < cn; i++) crowd.push({ x: (i + R() * 0.6) * (w / cn), s: (0.8 + R() * 0.4) * u * (L.narrow ? 0.8 : 1), kind: Math.floor(R() * 4), ph: R() * TAU, col: mix('#140a2a', '#2a1a4a', R()) });

  return {
    mid(c, t, e) {
      // ferris wheel
      const rot = t * 0.12;
      c.save();
      c.strokeStyle = '#d8d8f8';
      c.lineWidth = 3 * u;
      circ(c, fwX, fwY, fwR);
      c.stroke();
      c.lineWidth = 2 * u;
      circ(c, fwX, fwY, fwR * 0.93);
      c.stroke();
      c.lineWidth = 1.5 * u;
      c.beginPath();
      const n = 16;
      for (let i = 0; i < n; i++) {
        const a = rot + (i / n) * TAU;
        c.moveTo(fwX, fwY);
        c.lineTo(fwX + Math.cos(a) * fwR, fwY + Math.sin(a) * fwR);
        const a2 = a + TAU / n;
        c.moveTo(fwX + Math.cos(a) * fwR * 0.55, fwY + Math.sin(a) * fwR * 0.55);
        c.lineTo(fwX + Math.cos(a2) * fwR * 0.93, fwY + Math.sin(a2) * fwR * 0.93);
      }
      c.stroke();
      // gondolas
      const gs = fwR * 0.1;
      for (let i = 0; i < n; i++) {
        const a = rot + (i / n) * TAU;
        const gx = fwX + Math.cos(a) * fwR;
        const gy = fwY + Math.sin(a) * fwR;
        const sw = Math.sin(t * 1.5 + i) * 0.08;
        c.save();
        c.translate(gx, gy);
        c.rotate(sw);
        c.strokeStyle = '#aaa';
        c.lineWidth = 1.5 * u;
        c.beginPath();
        c.moveTo(0, 0);
        c.lineTo(0, gs * 0.6);
        c.stroke();
        c.fillStyle = ['#ff4f6d', '#ffd23f', '#29c6ff', '#7dff5a'][i % 4];
        rr(c, -gs * 0.7, gs * 0.6, gs * 1.4, gs * 1.1, gs * 0.35);
        c.fill();
        c.fillStyle = 'rgba(255,240,200,0.7)';
        c.fillRect(-gs * 0.5, gs * 0.8, gs, gs * 0.35);
        c.restore();
      }
      c.fillStyle = '#ffd23f';
      circ(c, fwX, fwY, 10 * u);
      c.fill();
      // rim bulbs
      c.globalCompositeOperation = 'lighter';
      const nb = 48;
      for (let i = 0; i < nb; i++) {
        const a = rot + (i / nb) * TAU;
        const on = (i + Math.floor(t * 6)) % 4 === 0 || e > 0.7;
        const col = on ? '#ffe9a0' : '#ff6ab0';
        glow(c, fwX + Math.cos(a) * fwR * 0.965, fwY + Math.sin(a) * fwR * 0.965, (on ? 9 : 5) * u, col, on ? 0.95 : 0.6);
      }
      for (let i = 0; i < n; i++) {
        const a = rot + (i / n) * TAU;
        glow(c, fwX + Math.cos(a) * fwR * 0.55, fwY + Math.sin(a) * fwR * 0.55, 5 * u, '#9af', 0.7);
      }
      c.restore();

      // coaster train
      const total = trackLen[trackLen.length - 1];
      const speedK = 0.6 + e * 0.6;
      for (let car = 0; car < 4; car++) {
        let d = (t * 160 * u * speedK - car * 34 * u) % (total * 1.4);
        if (d < 0 || d > total) continue;
        let i = 1;
        while (i < trackLen.length - 1 && trackLen[i] < d) i++;
        const p0 = track[i - 1];
        const p1 = track[i];
        const k = (d - trackLen[i - 1]) / Math.max(0.001, trackLen[i] - trackLen[i - 1]);
        const px = p0.x + (p1.x - p0.x) * k;
        const py = p0.y + (p1.y - p0.y) * k;
        const ang = Math.atan2(p1.y - p0.y, p1.x - p0.x);
        c.save();
        c.translate(px, py);
        c.rotate(ang);
        c.fillStyle = car === 0 ? '#ffd23f' : '#29c6ff';
        rr(c, -15 * u, -16 * u, 30 * u, 14 * u, 4 * u);
        c.fill();
        // riders with hands up
        c.fillStyle = '#2a1a3a';
        circ(c, -4 * u, -20 * u, 5 * u);
        c.fill();
        c.strokeStyle = '#2a1a3a';
        c.lineWidth = 2 * u;
        c.beginPath();
        c.moveTo(-8 * u, -18 * u);
        c.lineTo(-11 * u, -30 * u - Math.sin(t * 8 + car) * 3 * u);
        c.moveTo(0, -18 * u);
        c.lineTo(3 * u, -30 * u - Math.cos(t * 8 + car) * 3 * u);
        c.stroke();
        c.restore();
        d = 0;
      }

      // carousel horses going round
      const hs = 26 * ck;
      const horses: { a: number; z: number }[] = [];
      for (let i = 0; i < 8; i++) {
        const a = t * 0.5 + (i / 8) * TAU;
        horses.push({ a, z: Math.sin(a) });
      }
      horses.sort((p, q) => p.z - q.z);
      for (const ho of horses) {
        const hx = caX + Math.cos(ho.a) * caR * 0.78;
        const depth = 0.75 + 0.25 * (ho.z * 0.5 + 0.5);
        const bob = Math.sin(ho.a * 3) * 16 * ck;
        const hy2 = caY - 110 * ck + bob + ho.z * 10 * ck;
        const dir = Math.sin(ho.a) > 0 ? -1 : 1;
        c.strokeStyle = '#ffe9a0';
        c.lineWidth = 3 * ck * depth;
        c.beginPath();
        c.moveTo(hx, caTop + 4 * ck);
        c.lineTo(hx, caY - 28 * ck + ho.z * 8 * ck);
        c.stroke();
        c.save();
        c.translate(hx, hy2);
        c.scale(dir * depth, depth);
        c.fillStyle = ['#fff4ea', '#ffd0e0', '#d0e8ff', '#fff0b0'][Math.floor((ho.a / TAU) * 8) % 4];
        ell(c, 0, 0, hs * 1.1, hs * 0.55);
        c.fill();
        poly(c, [hs * 0.7, -hs * 0.2, hs * 1.15, -hs * 1.0, hs * 1.55, -hs * 0.8, hs * 1.1, -hs * 0.1]);
        c.fill();
        c.fillStyle = '#e04a8a';
        poly(c, [hs * 0.9, -hs * 0.6, hs * 1.15, -hs * 1.05, hs * 0.75, -hs * 0.3]);
        c.fill();
        c.strokeStyle = c.fillStyle = '#c8a0a0';
        c.lineWidth = hs * 0.15;
        c.beginPath();
        c.moveTo(-hs * 0.6, hs * 0.3);
        c.lineTo(-hs * 0.9, hs * 0.9);
        c.moveTo(hs * 0.6, hs * 0.3);
        c.lineTo(hs * 0.9, hs * 0.7);
        c.stroke();
        c.restore();
      }
      ex.draw(c, t, e);
      // crowd
      for (const p of crowd) {
        const cheer = e > 0.4 ? Math.max(0, Math.sin(t * 6 + p.ph)) * e : 0;
        const by2 = h + 6 * u - Math.abs(Math.sin(t * 2 + p.ph)) * 3 * u * (1 + e * 3);
        c.fillStyle = p.col;
        const s = p.s;
        rr(c, p.x - 22 * s, by2 - 40 * s, 44 * s, 60 * s, 18 * s);
        c.fill();
        circ(c, p.x, by2 - 56 * s, 17 * s);
        c.fill();
        if (p.kind === 0) {
          ell(c, p.x - 8 * s, by2 - 84 * s, 5 * s, 16 * s, -0.2);
          c.fill();
          ell(c, p.x + 8 * s, by2 - 84 * s, 5 * s, 16 * s, 0.2);
          c.fill();
        } else if (p.kind === 1) {
          poly(c, [p.x - 15 * s, by2 - 62 * s, p.x - 12 * s, by2 - 82 * s, p.x - 2 * s, by2 - 70 * s]);
          c.fill();
          poly(c, [p.x + 15 * s, by2 - 62 * s, p.x + 12 * s, by2 - 82 * s, p.x + 2 * s, by2 - 70 * s]);
          c.fill();
        } else if (p.kind === 2) {
          circ(c, p.x - 13 * s, by2 - 70 * s, 7 * s);
          c.fill();
          circ(c, p.x + 13 * s, by2 - 70 * s, 7 * s);
          c.fill();
        }
        if (cheer > 0.2) {
          c.strokeStyle = p.col;
          c.lineWidth = 8 * s;
          c.lineCap = 'round';
          c.beginPath();
          c.moveTo(p.x - 18 * s, by2 - 30 * s);
          c.lineTo(p.x - 26 * s, by2 - 60 * s - cheer * 30 * s);
          c.moveTo(p.x + 18 * s, by2 - 30 * s);
          c.lineTo(p.x + 26 * s, by2 - 60 * s - cheer * 30 * s);
          c.stroke();
          c.lineCap = 'butt';
        }
        // rim light from the rides
        c.fillStyle = 'rgba(255,140,200,0.18)';
        c.fillRect(p.x - 2 * s, by2 - 72 * s, 12 * s, 3 * s);
      }
    },
    top(c, t, e) {
      c.save();
      c.globalCompositeOperation = 'lighter';
      for (let i = 0; i < bulbs.length; i++) {
        const p = bulbs[i];
        const tw = 0.6 + 0.4 * Math.sin(t * (2 + (i % 5)) + i * 1.7);
        const col = ['#ffe9a0', '#ff8ac2', '#8ae0ff', '#b0ff9a'][i % 4];
        glow(c, p.x, p.y, (7 + e * 3) * u, col, tw);
        glow(c, p.x, p.y, 2.5 * u, '#ffffff', 0.9);
      }
      for (let i = 0; i < caLights.length; i++) {
        const on = (i + Math.floor(t * 4)) % 2 === 0;
        glow(c, caLights[i].x, caLights[i].y, (on ? 10 : 6) * ck, on ? '#fff2b0' : '#ff8ac2', on ? 1 : 0.6);
      }
      glowE(c, caX, caY - 120 * ck, caR * 1.2, 140 * ck, '#ffb060', 0.12 + 0.05 * Math.sin(t * 3));
      // escaping balloons
      for (let i = 0; i < 3; i++) {
        const k = (t * 0.05 + i / 3) % 1;
        const bx2 = vX + Math.sin(k * 8 + i) * 40 * u + k * (i - 1) * 200 * u;
        const by2 = vY - 280 * u - k * h;
        c.globalCompositeOperation = 'source-over';
        c.fillStyle = ['#ff4f6d', '#29c6ff', '#ffd23f'][i];
        ell(c, bx2, by2, 16 * u * kB, 20 * u * kB);
        c.fill();
        c.strokeStyle = 'rgba(255,255,255,0.4)';
        c.lineWidth = 1 * u;
        c.beginPath();
        c.moveTo(bx2, by2 + 20 * u * kB);
        c.quadraticCurveTo(bx2 + 8 * u, by2 + 40 * u, bx2, by2 + 60 * u);
        c.stroke();
        c.globalCompositeOperation = 'lighter';
      }
      // fireworks: occasional when calm, a barrage when excited
      const region = L.narrow
        ? { x0: w * 0.1, x1: w * 0.9, y0: L.by(0.03), y1: L.by(0.3) }
        : { x0: 0.06 * w, x1: w * 0.94, y0: h * 0.08, y1: h * 0.35 };
      fireworks(c, L, t, e, region, 0.12 + e * 0.75);
      c.restore();
    },
  };
};

// ===========================================================================
// BEACH – sunny day by the sea
// ===========================================================================

function cloudSprite(R: () => number, wpx: number, hpx: number, tint = '#ffffff'): Canvas {
  const cv = makeCanvas(wpx, hpx);
  const g = cv.getContext('2d')!;
  const puffs = 9;
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < puffs; i++) {
      const k = i / (puffs - 1);
      const x = wpx * (0.15 + k * 0.7);
      const r = hpx * (0.22 + Math.sin(k * Math.PI) * 0.22) * (0.85 + R() * 0.3);
      const y = hpx * 0.72 - r * 0.6 - (pass ? 0 : -r * 0.08);
      g.fillStyle = pass ? rad(g, x - r * 0.3, y - r * 0.4, 0, r * 1.2, [
        [0, tint],
        [1, mix(tint, '#b8c8e0', 0.35)],
      ]) : 'rgba(150,170,200,0.35)';
      circ(g, x, y + (pass ? 0 : r * 0.12), r);
      g.fill();
    }
  }
  return cv;
}

function palmTrunk(c: Ctx, x: number, y: number, hgt: number, lean: number, u: number): { x: number; y: number; ang: number } {
  const tx = x + lean * hgt * 0.45;
  const ty = y - hgt;
  const segs = 22;
  let px = x;
  let py = y;
  for (let i = 0; i < segs; i++) {
    const k = (i + 1) / segs;
    const nx = x + lean * hgt * 0.45 * k * k;
    const ny = y - hgt * k;
    const wd = (26 - 12 * k) * u;
    c.fillStyle = i % 2 ? '#a07a4a' : '#8a6438';
    poly(c, [px - wd, py, px + wd, py, nx + wd * 0.9, ny, nx - wd * 0.9, ny]);
    c.fill();
    c.fillStyle = 'rgba(60,40,20,0.35)';
    poly(c, [nx - wd * 0.9, ny, nx + wd * 0.9, ny, nx + wd * 0.8, ny + 4 * u, nx - wd * 0.8, ny + 4 * u]);
    c.fill();
    px = nx;
    py = ny;
  }
  // coconuts
  for (let i = 0; i < 3; i++) {
    c.fillStyle = '#5a3a1a';
    circ(c, tx + (i - 1) * 12 * u, ty + 12 * u + (i % 2) * 6 * u, 11 * u);
    c.fill();
  }
  return { x: tx, y: ty, ang: Math.atan2(-hgt, lean * hgt * 0.9) };
}

function palmFronds(c: Ctx, top: { x: number; y: number }, len: number, t: number, u: number, seed: number): void {
  const n = 9;
  for (let i = 0; i < n; i++) {
    const base = -Math.PI / 2 + (i / (n - 1) - 0.5) * 3.6;
    const sway = Math.sin(t * 1.1 + i * 0.7 + seed) * 0.06 + Math.sin(t * 2.3 + i) * 0.02;
    const a = base + sway;
    const L2 = len * (0.75 + 0.25 * Math.cos(i * 1.7));
    const droop = Math.cos(a) * 0.5;
    const ex = top.x + Math.cos(a) * L2;
    const ey = top.y + Math.sin(a) * L2 * 0.6 + L2 * 0.35 + Math.abs(droop) * L2 * 0.2;
    const cx = top.x + Math.cos(a) * L2 * 0.55;
    const cy = top.y + Math.sin(a) * L2 * 0.55 - L2 * 0.12;
    // leaflets
    const steps = 16;
    for (let k = 1; k <= steps; k++) {
      const tt = k / steps;
      const qx = (1 - tt) * (1 - tt) * top.x + 2 * (1 - tt) * tt * cx + tt * tt * ex;
      const qy = (1 - tt) * (1 - tt) * top.y + 2 * (1 - tt) * tt * cy + tt * tt * ey;
      const dx = 2 * (1 - tt) * (cx - top.x) + 2 * tt * (ex - cx);
      const dy = 2 * (1 - tt) * (cy - top.y) + 2 * tt * (ey - cy);
      const dl = Math.hypot(dx, dy) || 1;
      const nx = -dy / dl;
      const ny = dx / dl;
      const lw = (1 - tt * 0.7) * len * 0.22 * Math.sin(tt * Math.PI * 0.9 + 0.2);
      c.fillStyle = k % 2 ? '#2f8a3a' : '#3fa048';
      for (const sd of [-1, 1]) {
        poly(c, [qx, qy, qx + nx * lw * sd + dx / dl * lw * 0.4, qy + ny * lw * sd + dy / dl * lw * 0.4 + lw * 0.35, qx + (dx / dl) * len * 0.05, qy + (dy / dl) * len * 0.05]);
        c.fill();
      }
    }
    c.strokeStyle = '#2a6a2a';
    c.lineWidth = 3 * u;
    c.beginPath();
    c.moveTo(top.x, top.y);
    c.quadraticCurveTo(cx, cy, ex, ey);
    c.stroke();
  }
}

function umbrella(c: Ctx, x: number, y: number, s: number, cols: [string, string]): void {
  c.strokeStyle = '#ddd';
  c.lineWidth = 5 * s;
  c.beginPath();
  c.moveTo(x + 10 * s, y);
  c.lineTo(x - 12 * s, y - 230 * s);
  c.stroke();
  const ux = x - 14 * s;
  const uy = y - 236 * s;
  const R2 = 150 * s;
  for (let i = 0; i < 8; i++) {
    const a0 = Math.PI + (i / 8) * Math.PI;
    const a1 = Math.PI + ((i + 1) / 8) * Math.PI;
    c.fillStyle = cols[i % 2];
    c.beginPath();
    c.moveTo(ux, uy - 40 * s);
    c.lineTo(ux + Math.cos(a0) * R2, uy + Math.sin(a0) * R2 * 0.25 + 10 * s);
    c.quadraticCurveTo(ux + Math.cos((a0 + a1) / 2) * R2 * 0.95, uy + 26 * s, ux + Math.cos(a1) * R2, uy + Math.sin(a1) * R2 * 0.25 + 10 * s);
    c.closePath();
    c.fill();
  }
  c.fillStyle = 'rgba(0,0,0,0.12)';
  ell(c, x + 30 * s, y + 4 * s, R2 * 0.9, 18 * s);
  c.fill();
}

const buildBeach: Builder = (b, f, L) => {
  const { w, h, u } = L;
  const R = rng(5150);
  const ex = new Extras(b, L.q >= 2);
  const horizon = L.narrow ? L.by(0.18) : h * 0.47;
  const shore = L.narrow ? L.by(0.42) : h * 0.7;
  const kB = L.narrow ? clamp((h - L.fy1) / (360 * u), 0.5, 1.05) : L.sideK;

  // sky
  b.fillStyle = lin(b, 0, 0, 0, horizon, [
    [0, '#2a9ef0'],
    [0.55, '#7cc8f6'],
    [1, '#fdf0c8'],
  ]);
  b.fillRect(0, 0, w, horizon);
  const sunX = L.narrow ? w * 0.5 : L.side * 0.66;
  const sunY = L.narrow ? L.by(0.08) : h * 0.12;
  const sunR = 52 * u;
  b.save();
  b.globalCompositeOperation = 'lighter';
  glow(b, sunX, sunY, sunR * 6, '#fff2b0', 0.5);
  b.restore();
  b.fillStyle = rad(b, sunX, sunY, 0, sunR, [
    [0, '#fffef0'],
    [0.7, '#fff3a0'],
    [1, '#ffd84a'],
  ]);
  circ(b, sunX, sunY, sunR);
  b.fill();
  // sun face – it is wearing sunglasses too
  b.fillStyle = '#1a1a2a';
  rr(b, sunX - 34 * u, sunY - 12 * u, 30 * u, 18 * u, 7 * u);
  b.fill();
  rr(b, sunX + 4 * u, sunY - 12 * u, 30 * u, 18 * u, 7 * u);
  b.fill();
  b.fillRect(sunX - 6 * u, sunY - 8 * u, 12 * u, 3 * u);
  b.strokeStyle = '#c87a20';
  b.lineWidth = 3 * u;
  b.beginPath();
  b.arc(sunX, sunY + 14 * u, 14 * u, 0.3, Math.PI - 0.3);
  b.stroke();

  // far island with a lighthouse
  const isX = L.narrow ? w * 0.8 : w - L.side * 0.55;
  b.fillStyle = '#6a9a8a';
  b.beginPath();
  b.moveTo(isX - 160 * u, horizon);
  b.quadraticCurveTo(isX - 60 * u, horizon - 44 * u, isX, horizon - 40 * u);
  b.quadraticCurveTo(isX + 90 * u, horizon - 30 * u, isX + 170 * u, horizon);
  b.fill();
  b.fillStyle = '#f4f0e8';
  b.fillRect(isX + 40 * u, horizon - 84 * u, 12 * u, 50 * u);
  b.fillStyle = '#d83a3a';
  b.fillRect(isX + 40 * u, horizon - 70 * u, 12 * u, 8 * u);
  b.fillRect(isX + 40 * u, horizon - 52 * u, 12 * u, 8 * u);
  b.fillStyle = '#333';
  b.fillRect(isX + 38 * u, horizon - 92 * u, 16 * u, 8 * u);
  b.strokeStyle = '#3a6a4a';
  b.lineWidth = 3 * u;
  b.beginPath();
  b.moveTo(isX - 40 * u, horizon - 38 * u);
  b.quadraticCurveTo(isX - 44 * u, horizon - 70 * u, isX - 30 * u, horizon - 90 * u);
  b.stroke();
  b.fillStyle = '#3a7a4a';
  for (let i = 0; i < 5; i++) {
    ell(b, isX - 30 * u + Math.cos(i * 1.3) * 14 * u, horizon - 92 * u + Math.sin(i * 1.3) * 5 * u, 16 * u, 4 * u, i * 1.3);
    b.fill();
  }

  // sea
  b.fillStyle = lin(b, 0, horizon, 0, shore, [
    [0, '#1a7ab8'],
    [0.4, '#1aa0c8'],
    [0.85, '#3fd0d0'],
    [1, '#8ae8d8'],
  ]);
  b.fillRect(0, horizon, w, shore - horizon);
  for (let i = 0; i < 160; i++) {
    const k = R();
    const y = horizon + k * k * (shore - horizon);
    const x = R() * w;
    b.strokeStyle = `rgba(255,255,255,${(0.08 + k * 0.15).toFixed(2)})`;
    b.lineWidth = (0.8 + k * 1.6) * u;
    b.beginPath();
    b.moveTo(x, y);
    b.quadraticCurveTo(x + (10 + k * 30) * u, y - 3 * u * k, x + (20 + k * 60) * u, y);
    b.stroke();
  }
  // sun glint column
  b.save();
  b.globalCompositeOperation = 'lighter';
  glowE(b, sunX, horizon + (shore - horizon) * 0.3, 90 * u, (shore - horizon) * 0.4, '#fff8d0', 0.25);
  b.restore();
  // sand
  b.fillStyle = lin(b, 0, shore, 0, h, [
    [0, '#d8b878'],
    [0.08, '#f0d498'],
    [1, '#f6dca8'],
  ]);
  b.fillRect(0, shore, w, h - shore);
  b.fillStyle = 'rgba(150,110,60,0.35)';
  b.fillRect(0, shore, w, 10 * u);
  for (let i = 0; i < (w * (h - shore)) / (220 * u * u); i++) {
    b.fillStyle = R() > 0.5 ? 'rgba(150,110,60,0.25)' : 'rgba(255,255,240,0.5)';
    b.fillRect(R() * w, shore + R() * (h - shore), 1.6 * u, 1.6 * u);
  }
  // shells & starfish & footprints
  for (let i = 0; i < 14; i++) {
    const sx = R() * w;
    const sy = shore + 20 * u + R() * (h - shore - 30 * u);
    if (R() < 0.4) {
      b.fillStyle = '#ff8a5a';
      b.beginPath();
      for (let k = 0; k < 10; k++) {
        const a = (k / 10) * TAU;
        const r = (k % 2 ? 5 : 13) * u;
        b.lineTo(sx + Math.cos(a) * r, sy + Math.sin(a) * r * 0.6);
      }
      b.fill();
    } else {
      b.fillStyle = '#fff4ec';
      b.beginPath();
      b.arc(sx, sy, 8 * u, Math.PI, 0);
      b.fill();
      b.strokeStyle = '#e0b0a0';
      b.lineWidth = 1 * u;
      for (let k = -2; k <= 2; k++) {
        b.beginPath();
        b.moveTo(sx, sy);
        b.lineTo(sx + k * 3.5 * u, sy - 7 * u);
        b.stroke();
      }
    }
  }
  b.fillStyle = 'rgba(150,110,60,0.25)';
  for (let i = 0; i < 14; i++) {
    const fx = (L.narrow ? w * 0.1 : L.side * 0.2) + i * 34 * u;
    const fy = h - 30 * u - i * ((h - shore) * 0.045) + (i % 2) * 10 * u;
    ell(b, fx, fy, 6 * u, 4 * u, 0.3);
    b.fill();
  }

  // palm trunks
  const pk = L.narrow ? 0.8 : clamp(L.sideK, 0.75, 1.15);
  // (portrait: no trunks across the playfield, just crowns peeking in from the top corners)
  const palmL = palmTrunk(b, L.narrow ? w * 0.03 : L.side * 0.1, h * 0.97, L.narrow ? L.bandH * 0.85 : h * 0.66, 0.55, u * pk);
  const palmR = palmTrunk(b, L.narrow ? w * 0.97 : w - L.side * 0.08, h * 0.97, L.narrow ? L.bandH * 0.8 : h * 0.6, -0.6, u * pk);
  const frondLen = (L.narrow ? 200 : 250) * u * pk;

  // lifeguard tower (right)
  const lgX = L.narrow ? w * 0.82 : w - L.side * 0.5;
  const lgY = L.narrow ? L.ground : h * 0.88;
  const lk = u * kB * (L.narrow ? 0.8 : 1);
  b.strokeStyle = '#f4f0e8';
  b.lineWidth = 8 * lk;
  b.beginPath();
  b.moveTo(lgX - 60 * lk, lgY);
  b.lineTo(lgX - 40 * lk, lgY - 170 * lk);
  b.moveTo(lgX + 60 * lk, lgY);
  b.lineTo(lgX + 40 * lk, lgY - 170 * lk);
  b.moveTo(lgX - 52 * lk, lgY - 60 * lk);
  b.lineTo(lgX + 52 * lk, lgY - 60 * lk);
  b.stroke();
  b.fillStyle = '#e8403a';
  b.fillRect(lgX - 70 * lk, lgY - 260 * lk, 140 * lk, 95 * lk);
  b.fillStyle = '#fff';
  b.fillRect(lgX - 60 * lk, lgY - 250 * lk, 120 * lk, 40 * lk);
  b.fillStyle = '#d0302a';
  poly(b, [lgX - 84 * lk, lgY - 260 * lk, lgX + 84 * lk, lgY - 260 * lk, lgX + 60 * lk, lgY - 300 * lk, lgX - 60 * lk, lgY - 300 * lk]);
  b.fill();
  b.fillStyle = '#c0302a';
  b.font = `900 ${Math.round(16 * lk)}px ${FONT}`;
  b.textAlign = 'center';
  b.textBaseline = 'middle';
  b.fillText(t18('sign.lifeguard'), lgX, lgY - 236 * lk, 114 * lk);
  b.fillStyle = '#333';
  b.font = `italic ${Math.round(9 * lk)}px ${FONT}`;
  b.fillText(t18('sign.lifeguard.note'), lgX, lgY - 219 * lk, 114 * lk);

  // sandcastle (right inner)
  const scX = L.narrow ? w * 0.6 : w - L.side * 0.92;
  const scY = L.narrow ? L.ground : h * 0.94;
  const sk = u * kB;
  b.fillStyle = '#d8b070';
  for (const [dx, tw2, th] of [
    [-50, 40, 60],
    [0, 56, 90],
    [50, 40, 60],
  ]) {
    b.fillRect(scX + dx * sk - (tw2 / 2) * sk, scY - th * sk, tw2 * sk, th * sk);
    for (let k = 0; k < 3; k++) b.fillRect(scX + dx * sk - (tw2 / 2) * sk + k * (tw2 / 2.5) * sk, scY - th * sk - 8 * sk, (tw2 / 5) * sk, 8 * sk);
  }
  b.fillStyle = '#b89050';
  b.fillRect(scX - 70 * sk, scY - 30 * sk, 140 * sk, 30 * sk);
  b.fillStyle = '#7a5a30';
  b.beginPath();
  b.arc(scX, scY, 12 * sk, Math.PI, 0);
  b.fill();
  b.strokeStyle = '#666';
  b.lineWidth = 2 * sk;
  b.beginPath();
  b.moveTo(scX, scY - 98 * sk);
  b.lineTo(scX, scY - 140 * sk);
  b.stroke();
  const flag = { x: scX, y: scY - 140 * sk, s: sk };
  // bucket & spade
  b.fillStyle = '#2a8ad0';
  poly(b, [scX + 80 * sk, scY, scX + 110 * sk, scY, scX + 116 * sk, scY - 34 * sk, scX + 74 * sk, scY - 34 * sk]);
  b.fill();

  // umbrella, towel & deck chair (left)
  const umX = L.narrow ? w * 0.3 : L.side * 0.55;
  const umY = L.narrow ? L.ground : h * 0.92;
  const uk = u * kB * (L.narrow ? 0.8 : 1);
  b.fillStyle = '#ff6a8a';
  b.save();
  b.translate(umX + 40 * uk, umY - 6 * uk);
  b.transform(1, 0, -0.5, 0.35, 0, 0);
  b.fillRect(-80 * uk, -60 * uk, 170 * uk, 120 * uk);
  b.fillStyle = '#fff';
  for (let k = 0; k < 4; k++) b.fillRect(-80 * uk, -50 * uk + k * 30 * uk, 170 * uk, 8 * uk);
  b.restore();
  umbrella(b, umX, umY, uk, ['#ffffff', '#e8403a']);
  // deck chair
  const dcX = umX - 110 * uk;
  b.strokeStyle = '#a07040';
  b.lineWidth = 5 * uk;
  b.beginPath();
  b.moveTo(dcX - 50 * uk, umY);
  b.lineTo(dcX + 40 * uk, umY - 90 * uk);
  b.moveTo(dcX + 30 * uk, umY);
  b.lineTo(dcX - 30 * uk, umY - 50 * uk);
  b.stroke();
  b.fillStyle = '#2a9ad0';
  poly(b, [dcX - 44 * uk, umY - 6 * uk, dcX + 36 * uk, umY - 86 * uk, dcX + 46 * uk, umY - 78 * uk, dcX - 30 * uk, umY - 2 * uk]);
  b.fill();

  // pre-rendered clouds
  const clouds = [0, 1, 2, 3].map((i) => ({
    spr: cloudSprite(R, 360 * u, 140 * u),
    y: (L.narrow ? L.fy0 * 0.1 : h * 0.06) + i * (L.narrow ? L.fy0 * 0.25 : h * 0.07),
    sp: (8 + i * 3) * u,
    off: R() * w,
    s: 0.6 + R() * 0.6,
  }));

  vignette(f, L, 0.25, '#3a2a10');

  // extras
  const kid = 2.3 * u * kB;
  ex.add((c, t, e) => chr(c, 'duck', dcX, umY - 40 * uk, kid, e > 0.6 ? 'cheer' : 'idle', t * 0.5, 1));
  const crX = L.narrow ? w * 0.47 : w - L.side * 0.72;
  const crY = L.narrow ? L.ground - 10 * u : h * 0.95;
  ex.add((c, t, e) => {
    chr(c, 'crab', crX, crY - 20 * sk, kid * 0.9, e > 0.5 ? 'dance' : 'idle', t, -1);
    // shades + tiny drink
    const gx = crX;
    const gy = crY - 20 * sk - 18 * kid;
    c.fillStyle = '#111';
    rr(c, gx - 15 * sk * 1.4, gy - 5 * sk * 1.4, 13 * sk * 1.4, 9 * sk * 1.4, 3 * sk);
    c.fill();
    rr(c, gx + 2 * sk * 1.4, gy - 5 * sk * 1.4, 13 * sk * 1.4, 9 * sk * 1.4, 3 * sk);
    c.fill();
    c.fillRect(gx - 3 * sk * 1.4, gy - 3 * sk * 1.4, 6 * sk * 1.4, 2 * sk * 1.4);
    c.fillStyle = 'rgba(255,255,255,0.5)';
    c.fillRect(gx - 12 * sk * 1.4, gy - 3 * sk * 1.4, 4 * sk, 2 * sk);
  });
  ex.add((c, t) => {
    // lifeguard snail, binoculars aimed at the wrong direction
    chr(c, 'snail', lgX, lgY - 166 * lk, kid * 0.75, 'idle', t * 0.4, -1, { lookX: -1 });
  });
  const frX = L.narrow ? w * 0.14 : L.side * 0.88;
  const paX = L.narrow ? w * 0.42 : L.side * 0.25;
  const bbY = L.narrow ? L.ground : h * 0.985;
  ex.add((c, t, e) => {
    const cyc = (t * 0.45) % 2;
    const k = cyc < 1 ? cyc : 2 - cyc;
    const bx2 = frX + (paX - frX) * k;
    const by2 = bbY - 120 * u * kB - Math.sin(k * Math.PI) * 220 * u * kB;
    chr(c, 'frog', frX, bbY, kid, k < 0.1 ? 'swing' : hype('idle', e, t, 9), t, -1);
    chr(c, 'parrot', paX, bbY - 20 * u * kB, kid * 0.9, k > 0.9 ? 'swing' : hype('idle', e, t, 10), t, 1);
    footShadow(c, bx2, bbY, 26 * u * kB * (0.6 + 0.4 * (1 - Math.sin(k * Math.PI))), 0.2);
    const br = 22 * u * kB;
    c.save();
    c.translate(bx2, by2);
    c.rotate(t * 4);
    const cols = ['#ff4f6d', '#ffffff', '#ffd23f', '#ffffff', '#2a9ad0', '#ffffff'];
    for (let i = 0; i < 6; i++) {
      c.fillStyle = cols[i];
      c.beginPath();
      c.moveTo(0, 0);
      c.arc(0, 0, br, (i / 6) * TAU, ((i + 1) / 6) * TAU);
      c.fill();
    }
    c.restore();
    c.fillStyle = 'rgba(255,255,255,0.4)';
    circ(c, bx2 - br * 0.35, by2 - br * 0.35, br * 0.3);
    c.fill();
  });

  const gulls = [0, 1, 2, 3, 4].map((i) => ({ y: (L.narrow ? L.by(0.02) : h * 0.12) + R() * (L.narrow ? L.bandH * 0.15 : h * 0.25), sp: (40 + R() * 40) * u, ph: R() * 10, s: 0.7 + R() * 0.6, fry: i === 2 }));
  const boat = { x0: L.narrow ? w * 0.35 : L.side * 0.6, y: horizon + (shore - horizon) * 0.12 };

  return {
    mid(c, t, e) {
      // clouds drift
      for (const cl of clouds) {
        const span = w + cl.spr.width;
        const x = ((cl.off + t * cl.sp) % span) - cl.spr.width * 0.8;
        c.drawImage(cl.spr, x, cl.y, cl.spr.width * cl.s, cl.spr.height * cl.s);
      }
      // sailboat bobbing
      const bx = boat.x0 + Math.sin(t * 0.05) * 80 * u;
      const by = boat.y + Math.sin(t * 1.3) * 2 * u;
      c.save();
      c.translate(bx, by);
      c.rotate(Math.sin(t * 1.1) * 0.05);
      c.fillStyle = '#8a3a2a';
      poly(c, [-30 * u, 0, 30 * u, 0, 22 * u, 10 * u, -22 * u, 10 * u]);
      c.fill();
      c.fillStyle = '#fffaf0';
      poly(c, [2 * u, -4 * u, 2 * u, -70 * u, 34 * u, -4 * u]);
      c.fill();
      c.fillStyle = '#ffd0a0';
      poly(c, [-2 * u, -8 * u, -2 * u, -56 * u, -26 * u, -8 * u]);
      c.fill();
      c.restore();
      // rolling wave lines
      c.strokeStyle = 'rgba(255,255,255,0.35)';
      c.lineWidth = 2 * u;
      for (let i = 0; i < 6; i++) {
        const k = ((t * 0.08 + i / 6) % 1);
        const y = horizon + (0.25 + k * 0.7) * (shore - horizon);
        c.globalAlpha = Math.sin(k * Math.PI) * 0.8;
        c.beginPath();
        for (let x = 0; x <= w; x += 24 * u) c.lineTo(x, y + Math.sin(x / (60 * u) + t * 1.5 + i) * 3 * u * (0.5 + k));
        c.stroke();
      }
      c.globalAlpha = 1;
      // shore foam surging in and out
      const surge = Math.sin(t * 0.7) * 12 * u;
      c.fillStyle = 'rgba(160,230,220,0.6)';
      c.beginPath();
      c.moveTo(0, shore - 14 * u);
      for (let x = 0; x <= w; x += 20 * u) c.lineTo(x, shore + surge + Math.sin(x / (50 * u) + t) * 5 * u);
      c.lineTo(w, shore - 14 * u);
      c.fill();
      c.strokeStyle = 'rgba(255,255,255,0.9)';
      c.lineWidth = 3 * u;
      c.beginPath();
      for (let x = 0; x <= w; x += 20 * u) c.lineTo(x, shore + surge + Math.sin(x / (50 * u) + t) * 5 * u);
      c.stroke();
      // palms
      palmFronds(c, palmL, frondLen, t, u * pk, 0);
      palmFronds(c, palmR, frondLen * 0.9, t, u * pk, 2);
      // sandcastle flag
      c.fillStyle = '#ff4f6d';
      const fw2 = Math.sin(t * 5) * 4 * flag.s;
      poly(c, [flag.x, flag.y, flag.x + 30 * flag.s, flag.y + 7 * flag.s + fw2, flag.x, flag.y + 16 * flag.s]);
      c.fill();
      ex.draw(c, t, e);
      // gulls
      c.strokeStyle = '#3a3a4a';
      c.lineCap = 'round';
      for (const g of gulls) {
        const span = w + 200 * u;
        const gx = ((g.ph * 100 * u + t * g.sp) % span) - 100 * u;
        const gy = g.y + Math.sin(t * 0.8 + g.ph) * 20 * u;
        const flap = Math.sin(t * 7 + g.ph) * 8 * u * g.s;
        c.lineWidth = 3 * u * g.s;
        c.beginPath();
        c.moveTo(gx - 18 * u * g.s, gy - flap);
        c.quadraticCurveTo(gx - 8 * u * g.s, gy - 10 * u * g.s, gx, gy);
        c.quadraticCurveTo(gx + 8 * u * g.s, gy - 10 * u * g.s, gx + 18 * u * g.s, gy - flap);
        c.stroke();
        if (g.fry) {
          c.fillStyle = '#ffd23f';
          c.save();
          c.translate(gx + 4 * u, gy + 8 * u);
          c.rotate(0.6);
          c.fillRect(-2 * u, -8 * u, 4 * u, 16 * u);
          c.restore();
        }
      }
      c.lineCap = 'butt';
    },
    top(c, t, e) {
      c.save();
      c.globalCompositeOperation = 'lighter';
      // rotating sun rays
      c.translate(sunX, sunY);
      c.rotate(t * 0.05);
      c.fillStyle = rad(c, 0, 0, sunR, sunR * 6, [
        [0, `rgba(255,240,180,${0.14 + e * 0.08})`],
        [1, 'rgba(255,240,180,0)'],
      ]);
      for (let i = 0; i < 12; i++) {
        c.rotate(TAU / 12);
        poly(c, [0, 0, sunR * 6, -sunR * 0.5, sunR * 6, sunR * 0.5]);
        c.fill();
      }
      c.restore();
      c.save();
      c.globalCompositeOperation = 'lighter';
      // glitter on the water
      for (let i = 0; i < 40; i++) {
        const k = hash(i * 3.3);
        const x = sunX + (hash(i * 1.7) - 0.5) * 300 * u * (0.4 + k);
        const y = horizon + k * k * (shore - horizon) * 0.9 + 4 * u;
        const tw = Math.max(0, Math.sin(t * 3 + i * 2.1));
        glowE(c, x, y, 10 * u * (0.5 + k), 2.5 * u, '#ffffff', tw * 0.9);
      }
      c.restore();
    },
  };
};

// ===========================================================================
// WOODS – Nordic forest at dusk
// ===========================================================================

function pine(c: Ctx, x: number, base: number, ht: number, col: string, R: () => number, detail: number, rim?: string): void {
  const tiers = detail > 1 ? 8 : 5;
  const wd = ht * 0.36;
  // trunk
  c.fillStyle = shade(col, -0.3);
  c.fillRect(x - ht * 0.018, base - ht * 0.12, ht * 0.036, ht * 0.14);
  for (let i = 0; i < tiers; i++) {
    const k = i / tiers;
    const ty = base - ht * 0.1 - k * ht * 0.88;
    const tw = wd * (1 - k * 0.85);
    const th = ht * 0.22;
    c.fillStyle = col;
    c.beginPath();
    c.moveTo(x, ty - th);
    const n = detail > 1 ? 5 : 2;
    for (let j = 0; j <= n; j++) {
      const jj = j / n;
      c.lineTo(x + tw * jj, ty - th + th * jj + (j % 2 ? -th * 0.08 : th * 0.06) + (detail > 1 ? (R() - 0.5) * th * 0.08 : 0));
    }
    c.lineTo(x + tw * 0.9, ty + th * 0.05);
    c.lineTo(x - tw * 0.9, ty + th * 0.05);
    for (let j = n; j >= 0; j--) {
      const jj = j / n;
      c.lineTo(x - tw * jj, ty - th + th * jj + (j % 2 ? -th * 0.08 : th * 0.06));
    }
    c.closePath();
    c.fill();
    if (rim) {
      c.fillStyle = rim;
      poly(c, [x, ty - th, x + tw * 0.95, ty, x + tw * 0.6, ty - th * 0.05, x + tw * 0.1, ty - th * 0.75]);
      c.fill();
    }
  }
}

function mushroom(c: Ctx, x: number, y: number, s: number): void {
  c.fillStyle = '#f4ecd8';
  rr(c, x - 4 * s, y - 22 * s, 8 * s, 22 * s, 3 * s);
  c.fill();
  c.fillStyle = rad(c, x - 5 * s, y - 28 * s, 0, 18 * s, [
    [0, '#ff5a4a'],
    [1, '#b8201a'],
  ]);
  c.beginPath();
  c.ellipse(x, y - 22 * s, 16 * s, 12 * s, 0, Math.PI, 0);
  c.fill();
  c.fillStyle = '#fff';
  for (const [dx, dy, r] of [
    [-8, -28, 2.6],
    [3, -31, 2.2],
    [9, -25, 2],
    [-2, -25, 1.6],
  ])
    circ(c, x + dx * s, y + dy * s, r * s), c.fill();
}

function fern(c: Ctx, x: number, y: number, s: number, col: string): void {
  c.strokeStyle = col;
  c.fillStyle = col;
  c.lineWidth = 2 * s;
  for (let i = 0; i < 6; i++) {
    const a = -Math.PI / 2 + (i - 2.5) * 0.4;
    const L2 = (40 + (i % 3) * 12) * s;
    const ex = x + Math.cos(a) * L2;
    const ey = y + Math.sin(a) * L2 * 0.9;
    c.beginPath();
    c.moveTo(x, y);
    c.quadraticCurveTo(x + Math.cos(a) * L2 * 0.6, y + Math.sin(a) * L2 - 6 * s, ex, ey + 8 * s);
    c.stroke();
    for (let k = 1; k < 7; k++) {
      const tt = k / 7;
      const px = x + (ex - x) * tt;
      const py = y + (ey - y) * tt - Math.sin(tt * Math.PI) * 6 * s;
      ell(c, px, py, 7 * s * (1 - tt * 0.6), 2.2 * s, a + 1.2);
      c.fill();
      ell(c, px, py, 7 * s * (1 - tt * 0.6), 2.2 * s, a - 1.2);
      c.fill();
    }
  }
}

/** Nordic birch trunk (deterministic, so it can be re-drawn as an overlay). */
function birch(c: Ctx, x: number, y0: number, y1: number, wd: number): void {
  const R = rng(Math.round(x) + 99);
  c.fillStyle = lin(c, x - wd / 2, 0, x + wd / 2, 0, [
    [0, '#9a9a94'],
    [0.3, '#f0eee6'],
    [0.7, '#e0ded6'],
    [1, '#7a7a74'],
  ]);
  c.fillRect(x - wd / 2, y0, wd, y1 - y0);
  for (let y = y0; y < y1; y += wd * (0.3 + R() * 0.5)) {
    c.fillStyle = 'rgba(20,20,20,0.8)';
    const side = R() > 0.5 ? 1 : -1;
    const len = wd * (0.2 + R() * 0.5);
    const xx = side > 0 ? x + wd / 2 - len : x - wd / 2;
    rr(c, xx, y, len, wd * (0.05 + R() * 0.07), wd * 0.03);
    c.fill();
  }
}

function fogSprite(wpx: number, hpx: number, R: () => number, col: string): Canvas {
  const cv = makeCanvas(wpx, hpx);
  const g = cv.getContext('2d')!;
  for (let i = 0; i < 22; i++) {
    const r = hpx * (0.3 + R() * 0.2);
    const sx = 3;
    const x = r * sx + R() * (wpx - 2 * r * sx);
    g.save();
    g.translate(x, hpx / 2);
    g.scale(sx, 1);
    g.fillStyle = rad(g, 0, 0, 0, r, [
      [0, rgba(col, 0.1)],
      [1, rgba(col, 0)],
    ]);
    g.fillRect(-r, -r, r * 2, r * 2);
    g.restore();
  }
  return cv;
}

const buildWoods: Builder = (b, f, L) => {
  const { w, h, u } = L;
  const R = rng(1337);
  const ex = new Extras(b, L.q >= 2);
  const kB = L.narrow ? clamp((h - L.fy1) / (360 * u), 0.5, 1.05) : L.sideK;
  const rTop = L.narrow ? L.fy1 - L.bandH * 0.25 : h * 0.44;
  const rBot = L.narrow ? L.by(0.6) : h * 0.8;
  const groundY = rBot;

  // dusk sky
  b.fillStyle = lin(b, 0, 0, 0, rBot, [
    [0, '#0c1630'],
    [0.35, '#213a62'],
    [0.62, '#5a6a8a'],
    [0.82, '#e09a6a'],
    [1, '#f4c28a'],
  ]);
  b.fillRect(0, 0, w, rBot);
  stars(b, R, 0, 0, w, rTop * 0.9, Math.round((w * rTop) / (2500 * u * u)), u);
  // aurora curtains
  b.save();
  b.globalCompositeOperation = 'lighter';
  for (let i = 0; i < 4; i++) {
    const y0 = (L.narrow ? 20 * u : h * 0.06) + i * 16 * u;
    const hh = (L.narrow ? L.fy0 * 0.5 : h * 0.22) * (1 - i * 0.12);
    const col = i % 2 ? '#5affb0' : '#3ae0ff';
    for (let x = 0; x < w; x += 4 * u) {
      const yy = y0 + Math.sin(x / (180 * u) + i * 1.7) * 40 * u + Math.sin(x / (63 * u) + i) * 12 * u;
      const a = 0.05 * (0.5 + 0.5 * Math.sin(x / (90 * u) + i * 2)) * (1 - i * 0.15);
      b.fillStyle = lin(b, 0, yy, 0, yy + hh, [
        [0, rgba(col, 0)],
        [0.7, rgba(col, a)],
        [1, rgba(col, 0)],
      ]);
      b.fillRect(x, yy, 4 * u, hh);
    }
  }
  b.restore();
  // moon
  const mX = L.narrow ? w * 0.82 : w - L.side * 0.35;
  const mY = L.narrow ? L.by(0.1) : h * 0.13;
  b.save();
  b.globalCompositeOperation = 'lighter';
  glow(b, mX, mY, 160 * u, '#cfe0ff', 0.4);
  b.restore();
  b.fillStyle = '#fbf6e4';
  circ(b, mX, mY, 30 * u);
  b.fill();

  // layered ridges of pines with haze in between
  const layers = 5;
  const far = '#7a8aa8';
  const near = '#0f1f1a';
  for (let li = 0; li < layers; li++) {
    const k = li / (layers - 1);
    const base = rTop + (rBot - rTop) * (0.15 + k * 0.85);
    const col = mix(far, near, Math.pow(k, 0.8));
    const ht = (60 + k * 160) * u * (L.narrow ? 0.8 : 1);
    // hill silhouette
    b.fillStyle = col;
    b.beginPath();
    b.moveTo(0, h);
    for (let x = 0; x <= w + 20 * u; x += 20 * u) b.lineTo(x, base - Math.sin(x / (300 * u) + li * 2) * 18 * u - Math.sin(x / (97 * u) + li) * 6 * u);
    b.lineTo(w, h);
    b.fill();
    let x = -R() * 30 * u;
    while (x < w + 40 * u) {
      const th = ht * (0.6 + R() * 0.7);
      const by = base - Math.sin(x / (300 * u) + li * 2) * 18 * u - Math.sin(x / (97 * u) + li) * 6 * u + 8 * u;
      pine(b, x, by, th, col, R, li >= 3 ? 2 : 1, li >= 2 ? rgba('#9ab8d8', 0.06 + k * 0.05) : undefined);
      x += th * (0.22 + R() * 0.25);
    }
    // haze band in front of this layer
    if (li < layers - 1) {
      b.fillStyle = lin(b, 0, base - ht * 0.6, 0, base + 30 * u, [
        [0, 'rgba(200,190,210,0)'],
        [0.75, `rgba(200,190,210,${0.3 - k * 0.12})`],
        [1, 'rgba(200,190,210,0)'],
      ]);
      b.fillRect(0, base - ht * 0.6, w, ht * 0.6 + 30 * u);
    }
  }
  // forest floor
  b.fillStyle = lin(b, 0, groundY - 10 * u, 0, h, [
    [0, '#16241a'],
    [1, '#0a120c'],
  ]);
  b.fillRect(0, groundY - 10 * u, w, h - groundY + 10 * u);
  for (let i = 0; i < (w * (h - groundY)) / (1400 * u * u); i++) {
    b.fillStyle = R() > 0.5 ? 'rgba(80,120,60,0.25)' : 'rgba(40,30,20,0.35)';
    ell(b, R() * w, groundY + R() * (h - groundY), (6 + R() * 20) * u, (2 + R() * 4) * u);
    b.fill();
  }

  // big near pines framing the sides
  const nearPines: number[] = L.narrow ? [w * 0.02, w * 0.98] : [L.side * 0.05, L.side * 0.32, w - L.side * 0.08, w - L.side * 0.38];
  for (const px of nearPines) {
    const th = (L.narrow ? h - L.fy1 + 260 * u : h * 0.95) * (0.9 + R() * 0.15);
    pine(b, px, h + 10 * u, th, '#0a1610', R, 2, 'rgba(150,180,220,0.07)');
    // trunk detail
    b.fillStyle = '#2a1c12';
    b.fillRect(px - th * 0.022, h - th * 0.14, th * 0.044, th * 0.15);
  }

  // rocks, ferns, mushrooms along the ground
  const gy = L.narrow ? L.ground : h * 0.95;
  for (let i = 0; i < 10; i++) {
    const x = R() * w;
    b.fillStyle = mix('#3a4048', '#5a6068', R());
    ell(b, x, gy + R() * 20 * u, (20 + R() * 30) * u, (12 + R() * 10) * u);
    b.fill();
    b.fillStyle = 'rgba(120,170,80,0.5)';
    ell(b, x - 5 * u, gy - 6 * u, 16 * u, 6 * u);
    b.fill();
  }
  for (let i = 0; i < 14; i++) fern(b, R() * w, gy + R() * 30 * u, u * (0.8 + R() * 0.6) * kB, mix('#2a5a2a', '#4a7a3a', R()));
  const shroomSpots = L.spots(4);
  for (const sx of shroomSpots) {
    mushroom(b, sx, gy + 14 * u, u * 1.4 * kB);
    mushroom(b, sx + 22 * u, gy + 20 * u, u * 0.9 * kB);
    mushroom(b, sx - 18 * u, gy + 22 * u, u * 0.7 * kB);
  }

  // tent + campfire (left)
  const cfX = L.narrow ? w * 0.3 : L.side * 0.6;
  const cfY = L.narrow ? L.ground + 10 * u : h * 0.93;
  const ck = u * kB;
  const tX = L.narrow ? w * 0.1 : L.side * 0.24;
  b.fillStyle = '#d8702a';
  poly(b, [tX - 110 * ck, cfY, tX + 110 * ck, cfY, tX + 20 * ck, cfY - 170 * ck, tX - 20 * ck, cfY - 170 * ck]);
  b.fill();
  b.fillStyle = '#a84a1a';
  poly(b, [tX - 110 * ck, cfY, tX - 20 * ck, cfY - 170 * ck, tX - 40 * ck, cfY - 165 * ck, tX - 125 * ck, cfY - 4 * ck]);
  b.fill();
  b.fillStyle = '#2a1408';
  poly(b, [tX - 40 * ck, cfY, tX + 40 * ck, cfY, tX, cfY - 120 * ck]);
  b.fill();
  // a pair of feet sticking out of the tent (someone is "camping")
  b.fillStyle = '#f0a030';
  ell(b, tX - 12 * ck, cfY - 6 * ck, 10 * ck, 6 * ck);
  b.fill();
  ell(b, tX + 12 * ck, cfY - 6 * ck, 10 * ck, 6 * ck);
  b.fill();
  // lantern on a stick
  b.strokeStyle = '#3a2a1a';
  b.lineWidth = 3 * ck;
  b.beginPath();
  b.moveTo(tX + 130 * ck, cfY);
  b.lineTo(tX + 130 * ck, cfY - 150 * ck);
  b.lineTo(tX + 110 * ck, cfY - 150 * ck);
  b.stroke();
  b.fillStyle = '#ffd88a';
  rr(b, tX + 100 * ck, cfY - 145 * ck, 20 * ck, 26 * ck, 4 * ck);
  b.fill();
  const lantern = { x: tX + 110 * ck, y: cfY - 132 * ck };
  // fire pit
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * TAU;
    b.fillStyle = mix('#4a4a50', '#7a7a80', (i % 3) / 3);
    ell(b, cfX + Math.cos(a) * 44 * ck, cfY + Math.sin(a) * 12 * ck, 14 * ck, 9 * ck);
    b.fill();
  }
  b.fillStyle = '#5a3a1a';
  b.save();
  b.translate(cfX, cfY - 6 * ck);
  b.rotate(0.3);
  b.fillRect(-36 * ck, -5 * ck, 72 * ck, 10 * ck);
  b.rotate(-0.6);
  b.fillRect(-36 * ck, -5 * ck, 72 * ck, 10 * ck);
  b.restore();
  // log bench
  const lbX = cfX + 110 * ck;
  b.fillStyle = '#6a4424';
  rr(b, lbX - 60 * ck, cfY - 24 * ck, 120 * ck, 26 * ck, 13 * ck);
  b.fill();
  b.fillStyle = '#c89a6a';
  ell(b, lbX + 58 * ck, cfY - 11 * ck, 8 * ck, 13 * ck);
  b.fill();

  // Hootsworth lecture sign nailed to a tree (right)
  const sgX = L.narrow ? w * 0.72 : w - L.side * 0.62;
  const sgY = L.narrow ? L.ground - 250 * u * kB : h * 0.6;
  const sk = u * (L.narrow ? kB : L.sideK);
  const birchW = 46 * sk;
  const birchBot = (L.narrow ? L.ground : h) + 10 * u;
  const birchTop = L.narrow ? L.fy1 - 40 * u : 0;
  birch(b, sgX, birchTop, birchBot, birchW);
  b.save();
  b.translate(sgX, sgY);
  b.rotate(-0.04);
  b.fillStyle = '#b8884a';
  rr(b, -110 * sk, -40 * sk, 220 * sk, 80 * sk, 6 * sk);
  b.fill();
  b.strokeStyle = '#6a4a20';
  b.lineWidth = 3 * sk;
  b.stroke();
  b.fillStyle = '#2a1a08';
  b.textAlign = 'center';
  b.textBaseline = 'middle';
  b.font = `900 ${Math.round(13 * sk)}px ${FONT}`;
  b.fillText(t18('sign.lecture.1'), 0, -20 * sk, 200 * sk);
  b.font = `${Math.round(12 * sk)}px ${FONT}`;
  b.fillText(t18('sign.lecture.2'), 0, 0, 200 * sk);
  b.font = `italic ${Math.round(10 * sk)}px ${FONT}`;
  b.fillText(t18('sign.lecture.3'), 0, 18 * sk, 200 * sk);
  b.fillStyle = '#888';
  circ(b, -100 * sk, -30 * sk, 3 * sk);
  b.fill();
  circ(b, 100 * sk, -30 * sk, 3 * sk);
  b.fill();
  b.restore();

  // the deer peeks from behind this trunk
  const deer = { x: sgX + 4 * sk, y: Math.max(sgY + 115 * sk, Math.min(sgY + 150 * sk, birchBot - 90 * sk)), s: sk };
  // a copy of the trunk section the deer hides behind, drawn over the deer
  const tsY0 = Math.max(deer.y - 100 * sk, sgY + 45 * sk);
  const tsY1 = deer.y + 50 * sk;
  const trunkSpr = makeCanvas(birchW * 1.2, tsY1 - tsY0);
  {
    const g = trunkSpr.getContext('2d')!;
    g.translate(-sgX + birchW * 0.6, -tsY0);
    birch(g, sgX, birchTop, birchBot, birchW);
  }

  // moon shafts
  f.save();
  f.globalCompositeOperation = 'lighter';
  for (let i = 0; i < 4; i++) {
    const x0 = mX - 200 * u + i * 90 * u;
    f.fillStyle = lin(f, x0, 0, x0 - 300 * u, h, [
      [0, 'rgba(180,200,255,0.06)'],
      [1, 'rgba(180,200,255,0)'],
    ]);
    poly(f, [x0, 0, x0 + 40 * u, 0, x0 - 260 * u, h, x0 - 360 * u, h]);
    f.fill();
  }
  f.restore();
  vignette(f, L, 0.55, '#02060a');

  const fogs = [0, 1, 2].map((i) => ({
    spr: fogSprite(900 * u, 160 * u, R, i === 2 ? '#c8c0d8' : '#d8d0e0'),
    y: rTop + (rBot - rTop) * (0.3 + i * 0.32) - 80 * u,
    sp: (6 + i * 5) * u,
  }));

  const kid = 2.3 * u * kB;
  ex.add((c, t, e) => {
    // squirrel roasting a marshmallow
    const sx = cfX - 90 * ck;
    chr(c, 'squirrel', sx, cfY, kid, hype('idle', e, t, 11), t, 1);
    c.strokeStyle = '#8a6a3a';
    c.lineWidth = 3 * ck;
    c.beginPath();
    c.moveTo(sx + 20 * ck, cfY - 70 * ck);
    c.lineTo(cfX - 10 * ck, cfY - 70 * ck + Math.sin(t * 2) * 4 * ck);
    c.stroke();
    const burnt = (t * 0.1) % 1;
    c.fillStyle = mix('#fff8ec', '#2a1a0a', burnt * burnt);
    rr(c, cfX - 18 * ck, cfY - 78 * ck + Math.sin(t * 2) * 4 * ck, 16 * ck, 14 * ck, 4 * ck);
    c.fill();
  });
  ex.add((c, t, e) => chr(c, 'frog', lbX, cfY - 20 * ck, kid, e > 0.6 ? 'cheer' : 'talk', t, -1));
  const hX = L.narrow ? w * 0.55 : w - L.side * 0.9;
  ex.add((c, t) => {
    // the snail on a very long hike, with a tiny backpack
    const x = hX + Math.sin(t * 0.03) * 30 * u;
    chr(c, 'snail', x, gy + 10 * u, kid * 0.6, 'walk', t, -1);
  });

  return {
    mid(c, t) {
      // deer peeking out from behind the sign tree
      const cyc = (t * 0.12) % 1;
      const peek = cyc < 0.6 ? Math.min(1, Math.max(0, (cyc - 0.15) * 8)) * Math.min(1, Math.max(0, (0.6 - cyc) * 8)) : 0;
      if (peek > 0) {
        const s = deer.s;
        const dx = deer.x - 10 * s + peek * 50 * s;
        const dy = deer.y;
        c.save();
        // antlers
        c.strokeStyle = '#c8a070';
        c.lineWidth = 4 * s;
        c.lineCap = 'round';
        c.beginPath();
        c.moveTo(dx - 8 * s, dy - 30 * s);
        c.lineTo(dx - 20 * s, dy - 62 * s);
        c.moveTo(dx - 14 * s, dy - 46 * s);
        c.lineTo(dx - 30 * s, dy - 52 * s);
        c.moveTo(dx + 6 * s, dy - 30 * s);
        c.lineTo(dx + 16 * s, dy - 62 * s);
        c.moveTo(dx + 12 * s, dy - 48 * s);
        c.lineTo(dx + 26 * s, dy - 56 * s);
        c.stroke();
        // ears
        const tw = Math.sin(t * 9) > 0.92 ? 0.4 : 0;
        c.fillStyle = '#a86a3a';
        ell(c, dx - 22 * s, dy - 26 * s, 14 * s, 6 * s, -0.4 - tw);
        c.fill();
        ell(c, dx + 22 * s, dy - 26 * s, 14 * s, 6 * s, 0.4);
        c.fill();
        // head
        c.fillStyle = '#b8783a';
        ell(c, dx, dy - 10 * s, 20 * s, 24 * s);
        c.fill();
        c.fillStyle = '#e8c8a0';
        ell(c, dx, dy + 6 * s, 12 * s, 10 * s);
        c.fill();
        c.fillStyle = '#1a1010';
        ell(c, dx, dy + 2 * s, 5 * s, 3.5 * s);
        c.fill();
        // big curious eyes
        c.fillStyle = '#fff';
        circ(c, dx - 8 * s, dy - 14 * s, 6 * s);
        c.fill();
        circ(c, dx + 8 * s, dy - 14 * s, 6 * s);
        c.fill();
        c.fillStyle = '#111';
        circ(c, dx - 10 * s, dy - 13 * s, 3.4 * s);
        c.fill();
        circ(c, dx + 6 * s, dy - 13 * s, 3.4 * s);
        c.fill();
        c.restore();
        // the trunk is in front of the deer
        c.drawImage(trunkSpr, sgX - birchW * 0.6, tsY0);
      }
    },
    top(c, t, e) {
      // drifting fog
      for (const fg of fogs) {
        const span = fg.spr.width;
        const off = (t * fg.sp) % span;
        for (let x = -off; x < w; x += span) c.drawImage(fg.spr, x, fg.y);
      }
      c.save();
      c.globalCompositeOperation = 'lighter';
      // campfire flames
      for (let i = 0; i < 9; i++) {
        const fx = cfX + (i - 4) * 7 * ck;
        const fh = (50 + 30 * Math.sin(t * 8 + i * 1.9) + 14 * Math.sin(t * 15 + i)) * ck * (1 - Math.abs(i - 4) * 0.12) * (1 + e * 0.4);
        c.fillStyle = rgba(i % 2 ? '#ff6a1a' : '#ffa020', 0.7);
        c.beginPath();
        c.moveTo(fx - 12 * ck, cfY - 6 * ck);
        c.quadraticCurveTo(fx - 14 * ck, cfY - fh * 0.6, fx + Math.sin(t * 6 + i) * 8 * ck, cfY - fh);
        c.quadraticCurveTo(fx + 14 * ck, cfY - fh * 0.6, fx + 12 * ck, cfY - 6 * ck);
        c.fill();
      }
      glowE(c, cfX, cfY - 30 * ck, 40 * ck, 50 * ck, '#fff0a0', 0.8);
      const fl = 0.85 + 0.15 * Math.sin(t * 11) * Math.sin(t * 7.3);
      glow(c, cfX, cfY - 40 * ck, 320 * ck, '#ff7a20', 0.35 * fl + e * 0.1);
      glow(c, lantern.x, lantern.y, 90 * ck, '#ffc060', 0.45);
      // sparks
      for (let i = 0; i < 14; i++) {
        const k = (t * 0.5 + i / 14) % 1;
        const sx = cfX + Math.sin(i * 7.7 + k * 5) * 30 * ck * (0.3 + k);
        const sy = cfY - 40 * ck - k * 240 * ck;
        glow(c, sx, sy, 4 * ck, '#ffb040', 1 - k);
      }
      // fireflies
      const nff = L.q >= 2 ? 46 : 26;
      for (let i = 0; i < nff; i++) {
        const hx = hash(i * 1.31);
        const hy = hash(i * 2.17);
        const zone = L.narrow ? [L.fy1, h] : [h * 0.35, h * 0.95];
        const x = L.narrow ? hx * w : (i % 2 ? hx * L.side : w - hx * L.side);
        const y = zone[0] + hy * (zone[1] - zone[0]);
        const fx = x + Math.sin(t * 0.6 + i * 3) * 30 * u + Math.sin(t * 1.7 + i) * 8 * u;
        const fy = y + Math.cos(t * 0.5 + i * 2) * 20 * u;
        const blink = Math.max(0, Math.sin(t * (1.5 + hash(i) * 2) + i * 5));
        glow(c, fx, fy, 14 * u, '#c8ff6a', blink * 0.7);
        glow(c, fx, fy, 3 * u, '#ffffd0', blink);
      }
      c.restore();
    },
    lite(c, t) {
      c.save();
      c.globalCompositeOperation = 'lighter';
      glow(c, cfX, cfY - 40 * ck, 200 * ck, '#ff7a20', 0.15 + 0.06 * Math.sin(t * 9));
      c.restore();
    },
  };
};

// ===========================================================================
// JUNGLE – lush layered rainforest with a banana temple and a waterfall
// ===========================================================================

function leaf(c: Ctx, x: number, y: number, len: number, ang: number, col: string, wid = 0.32, split = true): void {
  c.save();
  c.translate(x, y);
  c.rotate(ang);
  c.fillStyle = col;
  c.beginPath();
  c.moveTo(0, 0);
  c.quadraticCurveTo(len * 0.5, -len * wid, len, 0);
  c.quadraticCurveTo(len * 0.5, len * wid, 0, 0);
  c.fill();
  c.strokeStyle = shade(col, 0.25);
  c.lineWidth = Math.max(1, len * 0.015);
  c.beginPath();
  c.moveTo(0, 0);
  c.lineTo(len * 0.97, 0);
  c.stroke();
  if (split) {
    c.strokeStyle = shade(col, -0.35);
    c.lineWidth = Math.max(1, len * 0.012);
    for (let i = 1; i < 9; i++) {
      const k = i / 9;
      const half = Math.sin(k * Math.PI) * len * wid * 0.95;
      c.beginPath();
      c.moveTo(len * k, 0);
      c.lineTo(len * k + len * 0.06, -half);
      c.moveTo(len * k, 0);
      c.lineTo(len * k + len * 0.06, half);
      c.stroke();
    }
  }
  c.restore();
}

function canopyBlobs(c: Ctx, R: () => number, y: number, w: number, col: string, size: number, jitter: number): void {
  c.fillStyle = col;
  c.beginPath();
  c.moveTo(0, y + size * 3);
  let x = -size;
  while (x < w + size) {
    const r = size * (0.6 + R() * 0.7);
    c.arc(x, y - R() * jitter, r, Math.PI, 0);
    x += r * 1.3;
  }
  c.lineTo(w + size, y + size * 3);
  c.lineTo(w + size, 10000);
  c.lineTo(-size, 10000);
  c.closePath();
  c.fill();
}

const buildJungle: Builder = (b, f, L) => {
  const { w, h, u } = L;
  const R = rng(8080);
  const ex = new Extras(b, L.q >= 2);
  const kB = L.narrow ? clamp((h - L.fy1) / (380 * u), 0.5, 1.05) : L.sideK;
  const gy = L.narrow ? L.by(0.62) : h * 0.78; // jungle floor line

  // hazy green-gold light
  b.fillStyle = lin(b, 0, 0, 0, h, [
    [0, '#d8f0b0'],
    [0.3, '#8ac890'],
    [0.6, '#3a8a60'],
    [1, '#123a26'],
  ]);
  b.fillRect(0, 0, w, h);
  // far canopy layers with mist between
  const layerCols = ['#7ab8a0', '#5a9a80', '#3a7a5a', '#245a3e'];
  for (let i = 0; i < layerCols.length; i++) {
    const y = (L.narrow ? L.by(0.05) : h * 0.18) + i * (L.narrow ? L.bandH * 0.12 : h * 0.13);
    canopyBlobs(b, R, y, w, layerCols[i], (50 + i * 22) * u, 30 * u);
    // tree trunks under the canopy
    b.fillStyle = shade(layerCols[i], -0.15);
    for (let k = 0; k < w / (180 * u); k++) {
      const tx = R() * w;
      b.fillRect(tx, y, (6 + i * 4) * u, h);
    }
    b.fillStyle = lin(b, 0, y - 40 * u, 0, y + 120 * u, [
      [0, 'rgba(220,255,230,0)'],
      [0.6, `rgba(220,255,230,${0.3 - i * 0.05})`],
      [1, 'rgba(220,255,230,0)'],
    ]);
    b.fillRect(0, y - 40 * u, w, 160 * u);
  }
  // jungle floor
  b.fillStyle = lin(b, 0, gy, 0, h, [
    [0, '#2a5a30'],
    [1, '#0e2a16'],
  ]);
  b.fillRect(0, gy, w, h - gy);
  for (let i = 0; i < (w * (h - gy)) / (900 * u * u); i++) {
    b.fillStyle = R() > 0.5 ? 'rgba(120,180,80,0.25)' : 'rgba(0,30,10,0.3)';
    ell(b, R() * w, gy + R() * (h - gy), (8 + R() * 24) * u, (3 + R() * 5) * u);
    b.fill();
  }

  // waterfall cliff (right)
  const wfX = L.narrow ? w * 0.8 : w - L.side * 0.45;
  const wfW = (L.narrow ? 70 : 100) * u * (L.narrow ? 1 : clamp(L.sideK, 0.7, 1.2));
  const wfTop = L.narrow ? L.by(0.02) : h * 0.12;
  const wfBot = gy + 10 * u;
  b.fillStyle = '#4a5a52';
  b.beginPath();
  b.moveTo(wfX - wfW * 2.4, wfBot + 20 * u);
  b.lineTo(wfX - wfW * 1.9, wfTop + 60 * u);
  b.lineTo(wfX - wfW * 1.2, wfTop - 10 * u);
  b.lineTo(wfX + wfW * 1.3, wfTop - 20 * u);
  b.lineTo(wfX + wfW * 2.2, wfTop + 80 * u);
  b.lineTo(wfX + wfW * 2.6, wfBot + 20 * u);
  b.closePath();
  b.fill();
  for (let i = 0; i < 30; i++) {
    const rx = wfX + (R() - 0.5) * wfW * 4;
    const ry = wfTop + R() * (wfBot - wfTop);
    b.fillStyle = R() > 0.5 ? 'rgba(30,40,35,0.4)' : 'rgba(140,160,140,0.25)';
    poly(b, [rx, ry, rx + 30 * u, ry + 10 * u, rx + 10 * u, ry + 40 * u]);
    b.fill();
  }
  // moss & ferns on the cliff
  for (let i = 0; i < 20; i++) {
    b.fillStyle = mix('#3a7a3a', '#6aa84a', R());
    ell(b, wfX + (R() - 0.5) * wfW * 4.4, wfTop + R() * (wfBot - wfTop), (10 + R() * 20) * u, (5 + R() * 8) * u);
    b.fill();
  }
  // water channel
  b.fillStyle = lin(b, wfX - wfW / 2, 0, wfX + wfW / 2, 0, [
    [0, '#7ac8d8'],
    [0.5, '#d8f4f8'],
    [1, '#6ab8c8'],
  ]);
  b.fillRect(wfX - wfW / 2, wfTop, wfW, wfBot - wfTop);
  // pool
  b.fillStyle = lin(b, 0, wfBot - 10 * u, 0, wfBot + 50 * u, [
    [0, '#5ab8c0'],
    [1, '#2a7a8a'],
  ]);
  ell(b, wfX, wfBot + 14 * u, wfW * 2.6, 34 * u);
  b.fill();

  // the banana temple (left)
  const tX = L.narrow ? w * 0.26 : L.side * 0.5;
  const tBase = L.narrow ? L.by(0.66) : h * 0.8;
  const tW = L.narrow ? w * 0.38 : Math.min(L.side * 0.86, 520 * u);
  const tiers = 5;
  const tierH = (L.narrow ? L.bandH * 0.08 : h * 0.065);
  for (let i = 0; i < tiers; i++) {
    const tw = tW * (1 - i * 0.16);
    const y1 = tBase - i * tierH;
    b.fillStyle = mix('#7a8a72', '#9aa88a', i / tiers);
    b.fillRect(tX - tw / 2, y1 - tierH, tw, tierH);
    b.fillStyle = 'rgba(0,0,0,0.25)';
    b.fillRect(tX - tw / 2, y1 - 4 * u, tw, 4 * u);
    // block lines
    b.strokeStyle = 'rgba(40,50,40,0.35)';
    b.lineWidth = 1.5 * u;
    for (let x = tX - tw / 2; x < tX + tw / 2; x += 34 * u) {
      b.beginPath();
      b.moveTo(x + (i % 2) * 17 * u, y1 - tierH);
      b.lineTo(x + (i % 2) * 17 * u, y1);
      b.stroke();
    }
    // moss drips
    for (let k = 0; k < tw / (40 * u); k++) {
      b.fillStyle = 'rgba(80,150,60,0.7)';
      const mx = tX - tw / 2 + R() * tw;
      ell(b, mx, y1 - tierH, (8 + R() * 16) * u, (4 + R() * 6) * u);
      b.fill();
    }
  }
  // stairs
  const stW = tW * 0.16;
  b.fillStyle = '#8a9a80';
  poly(b, [tX - stW, tBase, tX + stW, tBase, tX + stW * 0.6, tBase - tiers * tierH, tX - stW * 0.6, tBase - tiers * tierH]);
  b.fill();
  b.strokeStyle = 'rgba(40,50,40,0.4)';
  for (let k = 0; k < tiers * 4; k++) {
    const yy = tBase - (k / (tiers * 4)) * tiers * tierH;
    const ww2 = stW * (1 - (k / (tiers * 4)) * 0.4);
    b.beginPath();
    b.moveTo(tX - ww2, yy);
    b.lineTo(tX + ww2, yy);
    b.stroke();
  }
  // giant stone banana on top
  const topY2 = tBase - tiers * tierH;
  const bs = tW * 0.32;
  b.save();
  b.translate(tX + bs * 0.05, topY2 + bs * 0.12);
  b.fillStyle = lin(b, -bs, -bs, bs, 0, [
    [0, '#d8c060'],
    [0.5, '#e8d878'],
    [1, '#a89040'],
  ]);
  b.beginPath();
  b.moveTo(-bs * 0.9, -bs * 0.9);
  b.quadraticCurveTo(-bs * 0.7, bs * 0.15, bs * 0.85, -bs * 0.2);
  b.quadraticCurveTo(bs * 0.2, -bs * 0.2, -bs * 0.65, -bs * 1.0);
  b.closePath();
  b.fill();
  b.fillStyle = '#5a4a20';
  rr(b, -bs * 0.98, -bs * 1.1, bs * 0.16, bs * 0.2, bs * 0.04);
  b.fill();
  b.strokeStyle = 'rgba(90,70,20,0.5)';
  b.lineWidth = 2 * u;
  b.beginPath();
  b.moveTo(-bs * 0.75, -bs * 0.8);
  b.quadraticCurveTo(-bs * 0.5, -bs * 0.1, bs * 0.6, -bs * 0.2);
  b.stroke();
  // carved face
  b.fillStyle = '#3a3010';
  rr(b, -bs * 0.42, -bs * 0.46, bs * 0.14, bs * 0.08, bs * 0.03);
  b.fill();
  rr(b, -bs * 0.18, -bs * 0.36, bs * 0.14, bs * 0.08, bs * 0.03);
  b.fill();
  b.lineWidth = 3 * u;
  b.strokeStyle = '#3a3010';
  b.beginPath();
  b.arc(-bs * 0.22, -bs * 0.3, bs * 0.18, 0.4, 1.8);
  b.stroke();
  b.restore();
  const eyes = [
    { x: tX - bs * 0.3, y: topY2 + bs * 0.12 - bs * 0.42 },
    { x: tX - bs * 0.06, y: topY2 + bs * 0.12 - bs * 0.32 },
  ];
  // Kongo Corp sign
  const kx = L.narrow ? w * 0.56 : L.side * 0.86;
  const ky = L.narrow ? L.by(0.62) : h * 0.86;
  const kk = u * kB * 0.9;
  b.fillStyle = '#5a3a1a';
  b.fillRect(kx - 4 * kk, ky - 120 * kk, 8 * kk, 120 * kk);
  b.save();
  b.translate(kx, ky - 120 * kk);
  b.rotate(0.06);
  b.fillStyle = '#c89a4a';
  rr(b, -90 * kk, -34 * kk, 180 * kk, 68 * kk, 6 * kk);
  b.fill();
  b.strokeStyle = '#6a4a1a';
  b.lineWidth = 3 * kk;
  b.stroke();
  b.fillStyle = '#2a1a08';
  b.textAlign = 'center';
  b.textBaseline = 'middle';
  b.font = `900 ${Math.round(14 * kk)}px ${FONT}`;
  b.fillText(t18('sign.kongo.1'), 0, -16 * kk, 170 * kk);
  b.font = `${Math.round(10 * kk)}px ${FONT}`;
  b.fillText(t18('sign.kongo.2'), 0, 2 * kk, 170 * kk);
  b.font = `italic ${Math.round(9 * kk)}px ${FONT}`;
  b.fillText(t18('sign.kongo.3'), 0, 18 * kk, 170 * kk);
  b.restore();

  // hammock between two trunks (bottom)
  const hmX = L.narrow ? w * 0.5 : w - L.side * 0.85;
  const hmY = L.narrow ? L.by(0.78) : h * 0.86;
  const hk = u * kB;
  b.fillStyle = '#4a3a22';
  b.fillRect(hmX - 130 * hk, hmY - 150 * hk, 18 * hk, (L.narrow ? h - hmY : h - hmY) + 150 * hk);
  b.fillRect(hmX + 112 * hk, hmY - 150 * hk, 18 * hk, h - hmY + 150 * hk);

  // ground plants
  for (let i = 0; i < 16; i++) {
    const px = R() * w;
    const py = (L.narrow ? L.ground : h * 0.97) + R() * 20 * u;
    for (let k = 0; k < 5; k++) leaf(b, px, py, (50 + R() * 40) * u * kB, -Math.PI / 2 + (k - 2) * 0.45, mix('#2a6a2a', '#4a9a3a', R()), 0.28, false);
  }

  // foreground framing leaves (front layer)
  const fl = (x: number, y: number, len: number, ang: number) => leaf(f, x, y, len, ang, mix('#0f3a1a', '#1d5a28', R()), 0.3);
  for (let i = 0; i < 6; i++) {
    fl(-20 * u, h + 10 * u, (260 + R() * 160) * u * kB, -0.3 - i * 0.22);
    fl(w + 20 * u, h + 10 * u, (260 + R() * 160) * u * kB, Math.PI + 0.3 + i * 0.22);
  }
  if (!L.narrow) {
    for (let i = 0; i < 5; i++) {
      fl(-20 * u, -10 * u, (240 + R() * 140) * u, 0.25 + i * 0.25);
      fl(w + 20 * u, -10 * u, (240 + R() * 140) * u, Math.PI - 0.25 - i * 0.25);
    }
  }
  vignette(f, L, 0.45, '#021208');

  // vines: hang from the top (sides) or from the field bottom (portrait)
  const vines: { x: number; y0: number; len: number; ph: number }[] = [];
  const nv = L.narrow ? 7 : 10;
  for (let i = 0; i < nv; i++) {
    const x = L.narrow ? ((i + 0.5) / nv) * w : i % 2 ? (i / nv) * L.side : w - (i / nv) * L.side;
    vines.push({ x, y0: L.narrow ? L.fy1 - 10 * u : -10 * u, len: (L.narrow ? L.bandH * (0.2 + R() * 0.25) : h * (0.25 + R() * 0.4)), ph: R() * TAU });
  }
  const mists = [0].map((i) => ({ spr: fogSprite(1000 * u, 160 * u, R, '#e8fff0'), y: gy - 60 * u, sp: (10 + i * 6) * u }));

  const kid = 2.3 * u * kB;
  ex.add((c, t, e) => {
    // frog napping in the hammock
    const sw = Math.sin(t * 0.9) * 8 * hk;
    c.strokeStyle = '#d8c090';
    c.lineWidth = 3 * hk;
    c.beginPath();
    c.moveTo(hmX - 112 * hk, hmY - 120 * hk);
    c.quadraticCurveTo(hmX + sw, hmY + 10 * hk, hmX + 112 * hk, hmY - 120 * hk);
    c.stroke();
    chr(c, 'frog', hmX + sw * 0.6, hmY - 40 * hk, kid, e > 0.7 ? 'cheer' : 'idle', t * 0.4, 1);
    c.fillStyle = '#e8c070';
    c.beginPath();
    c.moveTo(hmX - 112 * hk, hmY - 120 * hk);
    c.quadraticCurveTo(hmX + sw, hmY + 40 * hk, hmX + 112 * hk, hmY - 120 * hk);
    c.quadraticCurveTo(hmX + sw, hmY - 10 * hk, hmX - 112 * hk, hmY - 120 * hk);
    c.fill();
    c.strokeStyle = '#c84a3a';
    c.lineWidth = 2 * hk;
    for (let k = 1; k < 6; k++) {
      const xx = hmX - 112 * hk + k * 37 * hk;
      c.beginPath();
      c.moveTo(xx, hmY - 60 * hk);
      c.lineTo(xx + sw * 0.5, hmY - 20 * hk);
      c.stroke();
    }
    // Zzz
    if (e <= 0.7) {
      c.fillStyle = 'rgba(255,255,255,0.8)';
      c.font = `bold ${Math.round(18 * hk)}px ${FONT}`;
      for (let k = 0; k < 3; k++) {
        const kk2 = (t * 0.3 + k / 3) % 1;
        c.globalAlpha = Math.sin(kk2 * Math.PI);
        c.fillText('z', hmX + 30 * hk + kk2 * 40 * hk, hmY - 110 * hk - kk2 * 60 * hk);
      }
      c.globalAlpha = 1;
    }
  });
  ex.add((c, t, e) => chr(c, 'parrot', tX + tW * 0.36, tBase - tierH * 2, kid * 0.9, hype('talk', e, t, 12), t, -1));
  ex.add((c, t, e) => chr(c, 'parrot', wfX - wfW * 1.6, wfTop + 30 * u, kid * 0.8, hype('idle', e, t, 13), t * 1.1, 1));
  ex.add((c, t) => {
    const k = (t * 0.02) % 1;
    chr(c, 'snail', tX + stW * 0.8 * (1 - k), tBase - k * tiers * tierH, kid * 0.55, 'walk', t, -1);
  });

  return {
    mid(c, t, e) {
      // waterfall streaks
      c.save();
      c.beginPath();
      c.rect(wfX - wfW / 2, wfTop, wfW, wfBot - wfTop);
      c.clip();
      c.strokeStyle = 'rgba(255,255,255,0.7)';
      c.lineWidth = 3 * u;
      c.setLineDash([40 * u, 30 * u]);
      for (let i = 0; i < 7; i++) {
        c.lineDashOffset = -t * (300 + i * 37) * u;
        const x = wfX - wfW / 2 + ((i + 0.5) / 7) * wfW;
        c.beginPath();
        c.moveTo(x, wfTop);
        c.lineTo(x + Math.sin(i) * 3 * u, wfBot);
        c.stroke();
      }
      c.setLineDash([]);
      c.restore();
      // ripples in the pool
      c.strokeStyle = 'rgba(255,255,255,0.45)';
      c.lineWidth = 1.5 * u;
      for (let i = 0; i < 3; i++) {
        const k = (t * 0.6 + i / 3) % 1;
        ell(c, wfX, wfBot + 14 * u, wfW * (0.6 + k * 2), 8 * u + k * 22 * u);
        c.globalAlpha = 1 - k;
        c.stroke();
      }
      c.globalAlpha = 1;
      ex.draw(c, t, e);
      // swaying vines
      c.lineCap = 'round';
      for (const v of vines) {
        const sway = Math.sin(t * 0.8 + v.ph) * 18 * u;
        c.strokeStyle = '#2a5a2a';
        c.lineWidth = 4 * u;
        c.beginPath();
        c.moveTo(v.x, v.y0);
        c.quadraticCurveTo(v.x + sway * 0.4, v.y0 + v.len * 0.5, v.x + sway, v.y0 + v.len);
        c.stroke();
        for (let k = 1; k < 8; k++) {
          const tt = k / 8;
          const px = v.x + sway * (0.4 * 2 * tt * (1 - tt) + tt * tt);
          const py = v.y0 + v.len * tt;
          c.fillStyle = k % 2 ? '#3a8a3a' : '#4aa04a';
          ell(c, px + (k % 2 ? 8 : -8) * u, py, 9 * u, 4.5 * u, k % 2 ? 0.5 : -0.5);
          c.fill();
        }
      }
      c.lineCap = 'butt';
      // butterflies
      for (let i = 0; i < 6; i++) {
        const bx = (L.narrow ? hash(i) * w : i % 2 ? hash(i) * L.side : w - hash(i) * L.side) + Math.sin(t * 0.5 + i) * 60 * u;
        const by = (L.narrow ? L.by(0.3 + hash(i + 3) * 0.5) : h * (0.4 + hash(i + 3) * 0.45)) + Math.sin(t * 1.3 + i * 2) * 30 * u;
        const fl2 = Math.abs(Math.sin(t * 12 + i)) * 0.8 + 0.2;
        c.fillStyle = ['#ff9a3a', '#3ac8ff', '#ff5ab0', '#ffe03a'][i % 4];
        ell(c, bx - 6 * u * fl2, by, 7 * u * fl2, 9 * u, -0.3);
        c.fill();
        ell(c, bx + 6 * u * fl2, by, 7 * u * fl2, 9 * u, 0.3);
        c.fill();
      }
    },
    top(c, t, e) {
      for (const m of mists) {
        const span = m.spr.width;
        const off = (t * m.sp) % span;
        for (let x = -off; x < w; x += span) c.drawImage(m.spr, x, m.y);
      }
      c.save();
      c.globalCompositeOperation = 'lighter';
      // light shafts through the canopy
      for (let i = 0; i < 5; i++) {
        const x0 = (L.narrow ? w * (0.1 + i * 0.2) : i % 2 ? L.side * (0.2 + i * 0.15) : w - L.side * (0.2 + i * 0.15));
        const y0 = L.narrow ? L.fy1 : 0;
        const a = 0.05 + 0.025 * Math.sin(t * 0.4 + i * 1.3);
        c.fillStyle = lin(c, x0, y0, x0 + 120 * u, h, [
          [0, `rgba(255,250,200,${a})`],
          [1, 'rgba(255,250,200,0)'],
        ]);
        poly(c, [x0, y0, x0 + 50 * u, y0, x0 + 260 * u, h, x0 + 120 * u, h]);
        c.fill();
      }
      // waterfall mist + glowing temple eyes
      glowE(c, wfX, wfBot, wfW * 2.6, 70 * u, '#ffffff', 0.35 + 0.08 * Math.sin(t * 3));
      const eg = 0.4 + 0.3 * Math.sin(t * 1.4) + e * 0.4;
      for (const ey of eyes) glow(c, ey.x, ey.y, 22 * u * kB, '#ffe040', eg);
      c.restore();
    },
  };
};

// ===========================================================================
// Cache + entry point (kept at the end; scene builders are looked up lazily)
// ===========================================================================

function builderFor(scene: SceneId): Builder {
  switch (scene) {
    case 'arcade':
      return buildArcade;
    case 'jungle':
      return buildJungle;
    case 'woods':
      return buildWoods;
    case 'beach':
      return buildBeach;
    case 'amusementPark':
      return buildPark;
    case 'livingRoom':
      return buildLivingRoom;
    case 'gameRoom':
      return buildGameRoom;
    default:
      return buildArcade;
  }
}

interface Entry {
  key: string;
  back: Canvas;
  front: Canvas | null;
  anim: Anim;
  baked: boolean;
}

const QI: Record<RenderOptions['quality'], number> = { low: 0, medium: 1, high: 2, ultra: 3 };
const RES_CAP = [1, 1.5, 2, 3];
const MAX_PIXELS = [2.2e6, 4.2e6, 8.4e6, 8.4e6];
const entries: Entry[] = [];
const MAX_ENTRIES = 4;

function buildEntry(scene: SceneId, w: number, h: number, res: number, q: number, baked: boolean, key: string): Entry {
  const L = makeLayout(w, h, q);
  const back = makeCanvas(w * res, h * res);
  const bctx = back.getContext('2d')!;
  bctx.scale(back.width / w, back.height / h);
  let front: Canvas | null = makeCanvas(w * res, h * res);
  const fctx = front.getContext('2d')!;
  fctx.scale(front.width / w, front.height / h);
  const anim = builderFor(scene)(bctx, fctx, L);
  if (baked) {
    // compose everything once: back + mid(t) + front + top(t)
    const t0 = 2.2;
    anim.mid?.(bctx, t0, 0);
    bctx.save();
    bctx.setTransform(1, 0, 0, 1, 0, 0);
    bctx.drawImage(front, 0, 0);
    bctx.restore();
    anim.top?.(bctx, t0, 0);
    front.width = front.height = 1;
    front = null;
  }
  return { key, back, front, anim, baked };
}

/** Drop cached layers (e.g. when the game leaves a scene for good). */
export function clearBackgroundCache(): void {
  entries.length = 0;
}

/**
 * Paint the full-screen backdrop for a scene into a w x h area (css px; the
 * caller may have scaled the context by the device pixel ratio – the cached
 * layers are rendered at that resolution, capped by quality).
 */
export function drawBackground(ctx: CanvasRenderingContext2D, scene: SceneId, w: number, h: number, t: number, opts: SceneDrawOpts): void {
  w = Math.max(1, Math.round(w));
  h = Math.max(1, Math.round(h));
  const q = QI[opts.quality] ?? 2;
  const tr = ctx.getTransform();
  const dev = Math.hypot(tr.a, tr.b) || 1;
  let res = Math.min(dev, RES_CAP[q]);
  res = Math.min(res, Math.sqrt(MAX_PIXELS[q] / (w * h)));
  res = Math.max(0.25, Math.round(res * 8) / 8);
  const baked = q === 0 || opts.reduceMotion;
  const key = `${getLang()}|${scene}|${w}|${h}|${res}|${q}|${baked ? 1 : 0}`;
  let e = entries.find((x) => x.key === key);
  if (!e) {
    e = buildEntry(scene, w, h, res, q, baked, key);
    entries.unshift(e);
    while (entries.length > MAX_ENTRIES) entries.pop();
  } else if (entries[0] !== e) {
    entries.splice(entries.indexOf(e), 1);
    entries.unshift(e);
  }
  const energy = clamp(opts.energy ?? 0, 0, 1);
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(e.back, 0, 0, w, h);
  if (e.baked) {
    if (!opts.reduceMotion) e.anim.lite?.(ctx, t, energy);
  } else {
    e.anim.mid?.(ctx, t, energy);
    if (e.front) ctx.drawImage(e.front, 0, 0, w, h);
    e.anim.top?.(ctx, t, energy);
  }
  ctx.restore();
}
