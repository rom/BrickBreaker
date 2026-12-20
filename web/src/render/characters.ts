// Character art for BrickBreaker.
//
// Every character is drawn procedurally with Canvas 2D vector paths: layered
// bezier shapes, gradient volume shading, rim light, specular highlights, fur
// strokes and a consistent dark outline. All animation is a pure function of
// opts.t (seconds) so any frame can be drawn at any time (pause, scrub,
// cutscenes). Works with CanvasRenderingContext2D and
// OffscreenCanvasRenderingContext2D (both expose the same drawing API).
//
// Local character space: +x is "forward" (the facing direction; mirrored with
// ctx.scale(-1, 1) for facing = -1), y points down, y = 0 is the ground line.

import type { CharacterDrawOpts, CharacterId, CritterId, HeroId, Pose } from '../game/types';

type C = CanvasRenderingContext2D;
type AnyCtx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

const TAU = Math.PI * 2;
const PI = Math.PI;
const sin = Math.sin;
const cos = Math.cos;
const abs = Math.abs;
const max = Math.max;
const min = Math.min;

interface Pt {
  x: number;
  y: number;
}

const clamp = (v: number, a: number, b: number): number => (v < a ? a : v > b ? b : v);
const lerp = (a: number, b: number, k: number): number => a + (b - a) * k;
const smooth = (k: number): number => {
  const x = clamp(k, 0, 1);
  return x * x * (3 - 2 * x);
};
const easeOut = (k: number): number => 1 - Math.pow(1 - clamp(k, 0, 1), 3);
const easeInOut = (k: number): number => {
  const x = clamp(k, 0, 1);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
};
const frac = (v: number): number => v - Math.floor(v);
/** deterministic pseudo random 0..1 from a number */
const rnd = (n: number): number => frac(sin(n * 127.1 + 311.7) * 43758.5453);
const P = (x: number, y: number): Pt => ({ x, y });
const add = (a: Pt, b: Pt, k = 1): Pt => ({ x: a.x + b.x * k, y: a.y + b.y * k });
/** unit vector for an angle measured from straight down, positive = forward (+x) */
const dir = (a: number): Pt => ({ x: sin(a), y: cos(a) });
const sign = (v: number): number => (v < 0 ? -1 : 1);

function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 10000) / 10000;
}

// ---------------------------------------------------------------------------
// Colour
// ---------------------------------------------------------------------------

const rgbCache = new Map<string, [number, number, number]>();
function rgb(c: string): [number, number, number] {
  let v = rgbCache.get(c);
  if (v) return v;
  let h = c.replace('#', '');
  if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  const n = parseInt(h.slice(0, 6), 16);
  v = Number.isNaN(n) ? [128, 128, 128] : [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  rgbCache.set(c, v);
  return v;
}
const hx2 = (n: number): string => {
  const s = Math.round(clamp(n, 0, 255)).toString(16);
  return s.length < 2 ? '0' + s : s;
};
const mixCache = new Map<string, string>();
function mix(a: string, b: string, k: number): string {
  const key = a + b + k.toFixed(3);
  let v = mixCache.get(key);
  if (v) return v;
  const A = rgb(a);
  const B = rgb(b);
  v = '#' + hx2(lerp(A[0], B[0], k)) + hx2(lerp(A[1], B[1], k)) + hx2(lerp(A[2], B[2], k));
  if (mixCache.size > 20000) mixCache.clear();
  mixCache.set(key, v);
  return v;
}
/** darken toward a cool deep violet (nicer than black) */
const dk = (c: string, k = 0.3): string => mix(c, '#1a1030', k);
/** lighten toward a warm white */
const lt = (c: string, k = 0.3): string => mix(c, '#fff8ec', k);
function rgba(c: string, a: number): string {
  const v = rgb(F(c));
  return `rgba(${v[0]},${v[1]},${v[2]},${a.toFixed(3)})`;
}

// Per-draw global render state (set by drawCharacter; drawing is synchronous).
let FLASH = 0;
let LOD = 2; // 0 = tiny (no detail), 1 = medium, 2 = full
let INK = '#2a1b24';
const LW = 2.6;

/** apply the hurt flash to a colour */
function F(c: string): string {
  if (FLASH <= 0.02) return c;
  const q = Math.round(FLASH * 20) / 20;
  let v = mix(c, '#ff2b2b', min(1, q) * 0.62);
  if (q > 0.75) v = mix(v, '#ffffff', (q - 0.75) * 2.2);
  return v;
}

// ---------------------------------------------------------------------------
// Path builders
// ---------------------------------------------------------------------------

/** smooth closed (or open) Catmull-Rom spline through points [x0,y0,x1,y1,...] */
function spline(pts: number[], closed = true, tension = 1, path = new Path2D()): Path2D {
  const n = pts.length / 2;
  const X = (i: number): number => pts[(((i % n) + n) % n) * 2];
  const Y = (i: number): number => pts[(((i % n) + n) % n) * 2 + 1];
  const k = tension / 6;
  path.moveTo(X(0), Y(0));
  const last = closed ? n : n - 1;
  for (let i = 0; i < last; i++) {
    const i0 = closed ? i - 1 : max(0, i - 1);
    const i3 = closed ? i + 2 : min(n - 1, i + 2);
    const x1 = X(i) + (X(i + 1) - X(i0)) * k;
    const y1 = Y(i) + (Y(i + 1) - Y(i0)) * k;
    const x2 = X(i + 1) - (X(i3) - X(i)) * k;
    const y2 = Y(i + 1) - (Y(i3) - Y(i)) * k;
    path.bezierCurveTo(x1, y1, x2, y2, X(i + 1), Y(i + 1));
  }
  if (closed) path.closePath();
  return path;
}

function ell(cx: number, cy: number, rx: number, ry: number, rot = 0, path = new Path2D()): Path2D {
  path.moveTo(cx + rx * cos(rot), cy + rx * sin(rot));
  path.ellipse(cx, cy, rx, ry, rot, 0, TAU);
  return path;
}

function rrect(x: number, y: number, w: number, h: number, r: number, path = new Path2D()): Path2D {
  const rr = min(r, w / 2, h / 2);
  path.moveTo(x + rr, y);
  path.arcTo(x + w, y, x + w, y + h, rr);
  path.arcTo(x + w, y + h, x, y + h, rr);
  path.arcTo(x, y + h, x, y, rr);
  path.arcTo(x, y, x + w, y, rr);
  path.closePath();
  return path;
}

/** tapered capsule between two points */
function capsule(a: Pt, b: Pt, ra: number, rb: number, path = new Path2D()): Path2D {
  const an = Math.atan2(b.y - a.y, b.x - a.x);
  path.moveTo(a.x + cos(an + PI / 2) * ra, a.y + sin(an + PI / 2) * ra);
  path.arc(a.x, a.y, ra, an + PI / 2, an - PI / 2);
  path.arc(b.x, b.y, rb, an - PI / 2, an + PI / 2);
  path.closePath();
  return path;
}

/** fluffy / spiky ellipse outline. depth > 0 bulges outwards; pointy makes spikes */
function tufts(cx: number, cy: number, rx: number, ry: number, n: number, depth: number, seed = 0, pointy = false, a0 = -PI / 2, span = TAU): Path2D {
  const path = new Path2D();
  const pt = (a: number, k: number): Pt => P(cx + cos(a) * rx * k, cy + sin(a) * ry * k);
  const full = span >= TAU - 1e-3;
  const p0 = pt(a0, 1);
  if (full) path.moveTo(p0.x, p0.y);
  else {
    path.moveTo(cx, cy);
    path.lineTo(p0.x, p0.y);
  }
  for (let i = 0; i < n; i++) {
    const aa = a0 + (span * i) / n;
    const ab = a0 + (span * (i + 1)) / n;
    const am = (aa + ab) / 2 + (rnd(seed + i) - 0.5) * (span / n) * 0.35;
    const d = 1 + depth * (0.7 + rnd(seed + i * 3.1) * 0.6);
    const tip = pt(am + (span / n) * 0.18, d);
    const end = pt(ab, 1);
    if (pointy) {
      const c1 = pt(aa + (am - aa) * 0.6, 1 + depth * 0.25);
      path.quadraticCurveTo(c1.x, c1.y, tip.x, tip.y);
      const c2 = pt(am + (ab - am) * 0.5, 1 + depth * 0.1);
      path.quadraticCurveTo(c2.x, c2.y, end.x, end.y);
    } else {
      const c1 = pt(aa, d * 0.98);
      path.quadraticCurveTo(c1.x, c1.y, tip.x, tip.y);
      const c2 = pt(ab - (ab - am) * 0.2, 1 + depth * 0.25);
      path.quadraticCurveTo(c2.x, c2.y, end.x, end.y);
    }
  }
  path.closePath();
  return path;
}

function polyline(pts: number[], closed = false): Path2D {
  const p = new Path2D();
  p.moveTo(pts[0], pts[1]);
  for (let i = 2; i < pts.length; i += 2) p.lineTo(pts[i], pts[i + 1]);
  if (closed) p.closePath();
  return p;
}

// ---------------------------------------------------------------------------
// Painting
// ---------------------------------------------------------------------------

interface PaintOpts {
  /** highlight strength 0..1 (default .9) */
  hl?: number;
  /** core shadow strength (default 1) */
  sh?: number;
  /** outline width multiplier (0 = none) */
  lw?: number;
  ink?: string;
  /** flat fill only (still outlined) */
  flat?: boolean;
  /** light direction offset multiplier for the core shadow */
  off?: number;
  /** gloss: stronger, smaller specular (plastic, leather, metal, eyes) */
  gloss?: number;
}

/**
 * Fill a shape with volume: core shadow crescent, light gradient, reflected
 * rim light, soft specular, then the outline. (cx, cy, r) is the shape's
 * approximate bounding circle, used to place the gradients.
 */
function vol(c: C, p: Path2D, base: string, cx: number, cy: number, r: number, o: PaintOpts = {}): void {
  const b = F(base);
  if (LOD === 0 || o.flat) {
    c.fillStyle = b;
    c.fill(p);
  } else {
    c.save();
    c.clip(p);
    c.fillStyle = F(dk(base, 0.3 * (o.sh ?? 1)));
    c.fillRect(cx - r * 1.8, cy - r * 1.8, r * 3.6, r * 3.6);
    const g = c.createLinearGradient(cx - r * 0.7, cy - r * 0.9, cx + r * 0.6, cy + r * 0.9);
    g.addColorStop(0, F(lt(base, 0.2)));
    g.addColorStop(0.55, b);
    g.addColorStop(1, F(dk(base, 0.1)));
    c.fillStyle = g;
    const off = o.off ?? 1;
    c.translate(-r * 0.1 * off, -r * 0.13 * off);
    c.fill(p);
    c.restore();
    if (LOD > 1) {
      c.save();
      c.clip(p);
      c.translate(-r * 0.045 - 0.8, -r * 0.05 - 0.8);
      c.strokeStyle = rgba(lt(base, 0.55), 0.26);
      c.lineWidth = 2.2 + r * 0.03;
      c.stroke(p);
      c.restore();
      const hl = o.hl ?? 0.9;
      if (hl > 0) {
        c.save();
        c.clip(p);
        const gl = o.gloss ?? 0;
        const hx = cx - r * (0.32 + gl * 0.05);
        const hy = cy - r * (0.42 + gl * 0.05);
        const rr = r * (0.75 - gl * 0.35);
        const g2 = c.createRadialGradient(hx, hy, 0, hx, hy, rr);
        g2.addColorStop(0, `rgba(255,252,240,${(0.3 * hl + gl * 0.35).toFixed(3)})`);
        g2.addColorStop(gl > 0 ? 0.35 : 0.5, `rgba(255,252,240,${(0.1 * hl + gl * 0.1).toFixed(3)})`);
        g2.addColorStop(1, 'rgba(255,252,240,0)');
        c.fillStyle = g2;
        c.fillRect(hx - rr, hy - rr, rr * 2, rr * 2);
        c.restore();
      }
    }
  }
  const lw = o.lw ?? 1;
  if (lw > 0) {
    c.lineWidth = LW * lw;
    c.strokeStyle = F(o.ink ?? INK);
    c.stroke(p);
  }
}

function fillP(c: C, p: Path2D, col: string): void {
  c.fillStyle = col.startsWith('rgba') ? col : F(col);
  c.fill(p);
}
function strokeP(c: C, p: Path2D, col: string, w: number, cap: CanvasLineCap = 'round'): void {
  c.strokeStyle = col.startsWith('rgba') ? col : F(col);
  c.lineWidth = w;
  c.lineCap = cap;
  c.stroke(p);
}

/** short fur strokes scattered inside a clip path */
function furStrokes(c: C, clipP: Path2D, cx: number, cy: number, rx: number, ry: number, col: string, n: number, seed: number, len = 5, alpha = 0.35, angle = PI / 2): void {
  if (LOD < 2) return;
  c.save();
  c.clip(clipP);
  c.strokeStyle = rgba(col, alpha);
  c.lineWidth = 1.2;
  c.lineCap = 'round';
  c.beginPath();
  for (let i = 0; i < n; i++) {
    const a = rnd(seed + i * 1.7) * TAU;
    const d = Math.sqrt(rnd(seed + i * 2.9));
    const x = cx + cos(a) * rx * d;
    const y = cy + sin(a) * ry * d;
    const an = angle + (rnd(seed + i * 5.3) - 0.5) * 0.9;
    const l = len * (0.6 + rnd(seed + i * 7.7) * 0.8);
    c.moveTo(x, y);
    c.quadraticCurveTo(x + cos(an) * l * 0.5 + 1.2, y + sin(an) * l * 0.5, x + cos(an) * l, y + sin(an) * l);
  }
  c.stroke();
  c.restore();
}

/** soft glossy dot */
function glint(c: C, x: number, y: number, r: number, a = 0.9): void {
  c.fillStyle = `rgba(255,255,255,${a})`;
  c.beginPath();
  c.ellipse(x, y, r, r * 0.8, -0.5, 0, TAU);
  c.fill();
}

/**
 * A limb drawn as a stroked polyline with a clean merged outline and simple
 * cylindrical shading.
 */
function tube(c: C, pts: number[], w: number, col: string, o: { ink?: string; cap?: CanvasLineCap; shade?: boolean; lw?: number } = {}): void {
  const p = pts.length > 4 ? spline(pts, false, 0.7) : polyline(pts);
  c.lineJoin = 'round';
  c.lineCap = o.cap ?? 'round';
  const lw = (o.lw ?? 1) * LW;
  if (lw > 0) {
    c.strokeStyle = F(o.ink ?? INK);
    c.lineWidth = w + lw * 2;
    c.stroke(p);
  }
  c.strokeStyle = F(col);
  c.lineWidth = w;
  c.stroke(p);
  if (LOD > 0 && o.shade !== false) {
    c.save();
    c.translate(w * 0.13, w * 0.16);
    c.strokeStyle = rgba(dk(col, 0.45), 0.45);
    c.lineWidth = w * 0.42;
    c.stroke(p);
    c.restore();
    c.save();
    c.translate(-w * 0.17, -w * 0.12);
    c.strokeStyle = rgba(lt(col, 0.5), 0.45);
    c.lineWidth = w * 0.2;
    c.stroke(p);
    c.restore();
  }
  c.lineCap = 'round';
}

// ---------------------------------------------------------------------------
// Faces
// ---------------------------------------------------------------------------

type EyeMode = 'open' | 'happy' | 'closed' | 'x' | 'spiral' | 'squeeze' | 'star' | 'heart';

interface Expr {
  eye: EyeMode;
  /** upper lid 0 = wide open .. 1 = closed (blink adds to this) */
  lid: number;
  /** -1 worried (inner ends up) .. +1 angry (inner ends down) */
  brow: number;
  /** raise -1..1 (positive up) */
  browY: number;
  /** extra raise of the near brow (skeptical) */
  browAsym: number;
  /** -1 frown .. 1 smile */
  smile: number;
  /** 0..1 */
  open: number;
  teeth: boolean;
  tongue: boolean;
  blush: number;
  lx: number;
  ly: number;
  /** asymmetric smirk -1..1 (raise the forward corner) */
  smirk: number;
  /** grit teeth */
  grit: boolean;
}

const defaultExpr = (): Expr => ({
  eye: 'open',
  lid: 0.08,
  brow: 0,
  browY: 0,
  browAsym: 0,
  smile: 0.35,
  open: 0,
  teeth: false,
  tongue: false,
  blush: 0,
  lx: 0,
  ly: 0,
  smirk: 0,
  grit: false,
});

interface EyeStyle {
  iris: string;
  /** lid colour (fur/skin around eye) */
  lid: string;
  pupil?: number;
  lash?: number;
  sclera?: string;
  /** stroke colour for closed / happy / x eyes (defaults to ink) */
  line?: string;
}

/** Draw one eye. side: +1 for the eye nearer to the facing direction. */
function drawEye(c: C, x: number, y: number, rx: number, ry: number, e: Expr, st: EyeStyle, side: number, blinkK: number, t: number): void {
  const ink = st.line ?? INK;
  const mode: EyeMode = e.eye;
  if (mode === 'happy') {
    const p = new Path2D();
    p.moveTo(x - rx * 0.95, y + ry * 0.25);
    p.quadraticCurveTo(x, y - ry * 1.05, x + rx * 0.95, y + ry * 0.25);
    strokeP(c, p, ink, max(2.4, rx * 0.36));
    return;
  }
  if (mode === 'squeeze') {
    const p = new Path2D();
    const s = -side;
    p.moveTo(x - s * rx * 0.9, y - ry * 0.55);
    p.lineTo(x + s * rx * 0.6, y);
    p.lineTo(x - s * rx * 0.9, y + ry * 0.55);
    strokeP(c, p, ink, max(2.4, rx * 0.32));
    return;
  }
  if (mode === 'x') {
    const p = new Path2D();
    const k = 0.7;
    p.moveTo(x - rx * k, y - ry * k);
    p.lineTo(x + rx * k, y + ry * k);
    p.moveTo(x + rx * k, y - ry * k);
    p.lineTo(x - rx * k, y + ry * k);
    strokeP(c, p, ink, max(2.4, rx * 0.3));
    return;
  }
  const lidK = clamp(max(e.lid, blinkK), 0, 1);
  if (mode === 'closed' || (mode === 'open' && lidK > 0.94)) {
    const p = new Path2D();
    p.moveTo(x - rx * 0.95, y + ry * 0.05);
    p.quadraticCurveTo(x, y + ry * 0.55, x + rx * 0.95, y + ry * 0.05);
    strokeP(c, p, ink, max(2.2, rx * 0.26));
    if (LOD > 1) {
      const q = new Path2D();
      q.moveTo(x + side * rx * 0.9, y + ry * 0.1);
      q.lineTo(x + side * rx * 1.2, y - ry * 0.12);
      strokeP(c, q, ink, max(1.5, rx * 0.16));
    }
    return;
  }
  const sp = ell(x, y, rx, ry);
  if (LOD > 0) {
    const sg = c.createRadialGradient(x - rx * 0.2, y - ry * 0.3, rx * 0.1, x, y, max(rx, ry) * 1.1);
    sg.addColorStop(0, F(st.sclera ?? '#ffffff'));
    sg.addColorStop(0.7, F(st.sclera ? dk(st.sclera, 0.05) : '#f6f2ee'));
    sg.addColorStop(1, F('#c9c0cf'));
    c.fillStyle = sg;
  } else c.fillStyle = F(st.sclera ?? '#ffffff');
  c.fill(sp);
  c.save();
  c.clip(sp);
  if (mode === 'spiral') {
    const p = new Path2D();
    const rot = t * 9 * side;
    for (let i = 0; i <= 40; i++) {
      const k = i / 40;
      const a = rot + k * TAU * 3;
      const px = x + cos(a) * rx * 0.85 * k;
      const py = y + sin(a) * ry * 0.85 * k;
      if (i === 0) p.moveTo(px, py);
      else p.lineTo(px, py);
    }
    strokeP(c, p, INK, max(1.4, rx * 0.16));
  } else if (mode === 'star' || mode === 'heart') {
    const r = min(rx, ry) * 0.85 * (1 + sin(t * 10) * 0.08);
    const p = new Path2D();
    if (mode === 'star') {
      for (let i = 0; i < 10; i++) {
        const a = -PI / 2 + (i * PI) / 5;
        const rr = i % 2 ? r * 0.45 : r;
        if (i === 0) p.moveTo(x + cos(a) * rr, y + sin(a) * rr);
        else p.lineTo(x + cos(a) * rr, y + sin(a) * rr);
      }
      p.closePath();
      fillP(c, p, '#ffcf2e');
    } else {
      p.moveTo(x, y + r * 0.8);
      p.bezierCurveTo(x - r * 1.4, y - r * 0.2, x - r * 0.5, y - r * 1.1, x, y - r * 0.35);
      p.bezierCurveTo(x + r * 0.5, y - r * 1.1, x + r * 1.4, y - r * 0.2, x, y + r * 0.8);
      fillP(c, p, '#ff3d6e');
    }
    c.lineWidth = 1.2;
    c.strokeStyle = F(INK);
    c.stroke(p);
    glint(c, x - r * 0.25, y - r * 0.3, r * 0.22);
  } else {
    const ir = min(rx, ry) * 0.72;
    const ix = x + clamp(e.lx, -1, 1) * (rx - ir * 0.85) + side * rx * 0.08;
    const iy = y + clamp(e.ly, -1, 1) * (ry - ir * 0.85) + ry * 0.05;
    if (LOD > 0) {
      const ig = c.createRadialGradient(ix, iy + ir * 0.35, ir * 0.1, ix, iy, ir);
      ig.addColorStop(0, F(lt(st.iris, 0.45)));
      ig.addColorStop(0.65, F(st.iris));
      ig.addColorStop(1, F(dk(st.iris, 0.45)));
      c.fillStyle = ig;
    } else c.fillStyle = F(st.iris);
    c.beginPath();
    c.ellipse(ix, iy, ir * 0.92, ir, 0, 0, TAU);
    c.fill();
    if (LOD > 0) {
      c.lineWidth = max(0.8, ir * 0.1);
      c.strokeStyle = F(dk(st.iris, 0.6));
      c.stroke();
    }
    c.fillStyle = F('#120a14');
    c.beginPath();
    const pr = ir * (st.pupil ?? 0.52);
    c.ellipse(ix, iy, pr * 0.9, pr, 0, 0, TAU);
    c.fill();
    glint(c, ix - ir * 0.34, iy - ir * 0.38, ir * 0.3, 0.95);
    if (LOD > 0) glint(c, ix + ir * 0.33, iy + ir * 0.35, ir * 0.13, 0.75);
  }
  const angry = clamp(e.brow, -1, 1);
  const lid = clamp(lidK, 0, 1);
  if (lid > 0.02 || angry > 0.15) {
    const top = y - ry * 1.05;
    const lidY = lerp(top, y + ry * 1.05, lid);
    const inner = -side;
    const slant = angry > 0 ? angry * ry * 0.7 : angry * ry * 0.35;
    const yi = lidY + slant;
    const yo = lidY - slant * 0.3;
    const xr = x + rx * 1.3;
    const xl = x - rx * 1.3;
    const yR = inner > 0 ? yi : yo;
    const yL = inner > 0 ? yo : yi;
    const p = new Path2D();
    p.moveTo(xl, top - ry);
    p.lineTo(xr, top - ry);
    p.lineTo(xr, yR);
    p.quadraticCurveTo(x, (yR + yL) / 2 + ry * 0.25 * (1 - lid), xl, yL);
    p.closePath();
    fillP(c, p, st.lid);
    const q = new Path2D();
    q.moveTo(xr, yR);
    q.quadraticCurveTo(x, (yR + yL) / 2 + ry * 0.25 * (1 - lid), xl, yL);
    strokeP(c, q, INK, max(1.6, rx * 0.2));
  }
  c.restore();
  c.lineWidth = max(1.4, rx * 0.15);
  c.strokeStyle = F(INK);
  c.stroke(sp);
  if (LOD > 0) {
    const q = new Path2D();
    q.ellipse(x, y, rx, ry, 0, PI * 1.08, PI * 1.92);
    strokeP(c, q, INK, max(2, rx * 0.3));
    const n = st.lash ?? 0;
    for (let i = 0; i < n; i++) {
      const a = -PI / 2 + side * (0.5 + i * 0.32);
      const bx = x + cos(a) * rx;
      const by = y + sin(a) * ry;
      const l = new Path2D();
      l.moveTo(bx, by);
      l.quadraticCurveTo(bx + cos(a) * rx * 0.3, by + sin(a) * ry * 0.4, bx + cos(a + side * 0.4) * rx * 0.55, by + sin(a + side * 0.4) * ry * 0.5);
      strokeP(c, l, INK, max(1.2, rx * 0.12));
    }
  }
}

function drawBrow(c: C, x: number, y: number, w: number, e: Expr, side: number, col: string, thick: number, near: boolean): void {
  const inner = -side;
  const ang = clamp(e.brow, -1, 1);
  const raise = (e.browY + (near ? e.browAsym : 0)) * w * 0.35;
  const yi = y - raise + ang * w * 0.3;
  const yo = y - raise - ang * w * 0.12;
  const xi = x + inner * w * 0.5;
  const xo = x - inner * w * 0.5;
  const mx = (xi + xo) / 2;
  const my = (yi + yo) / 2 - w * 0.16 * (1 - max(0, ang) * 0.8);
  const p = new Path2D();
  p.moveTo(xi, yi - thick * 0.5);
  p.quadraticCurveTo(mx, my - thick * 0.7, xo, yo);
  p.quadraticCurveTo(mx, my + thick * 0.35, xi, yi + thick * 0.5);
  p.closePath();
  c.fillStyle = F(col);
  c.fill(p);
  if (LOD > 0) {
    c.lineWidth = 1.2;
    c.strokeStyle = F(INK);
    c.stroke(p);
  }
}

interface MouthStyle {
  inside?: string;
  goldTooth?: boolean;
  fangs?: boolean;
  /** cat: split "w" upper lip */
  kind?: 'human' | 'cat';
}

function drawMouth(c: C, x: number, y: number, w: number, e: Expr, ms: MouthStyle = {}): void {
  const open = clamp(e.open, 0, 1);
  const sm = clamp(e.smile, -1, 1);
  const hw = w / 2;
  const cyL = y - sm * w * 0.2 + e.smirk * w * 0.05;
  const cyR = y - sm * w * 0.2 - e.smirk * w * 0.2;
  const ink = INK;
  if (open < 0.06 && !e.grit) {
    const p = new Path2D();
    if (ms.kind === 'cat') {
      p.moveTo(x - hw, cyL);
      p.quadraticCurveTo(x - hw * 0.5, y + sm * w * 0.25 + 2, x, y);
      p.quadraticCurveTo(x + hw * 0.5, y + sm * w * 0.25 + 2, x + hw, cyR);
    } else {
      p.moveTo(x - hw, cyL);
      p.quadraticCurveTo(x, y + sm * w * 0.38, x + hw, cyR);
    }
    strokeP(c, p, ink, max(2, w * 0.09));
    if (LOD > 1 && abs(sm) > 0.2) {
      const q = new Path2D();
      q.moveTo(x + hw - 1, cyR - 2.5 * sign(sm));
      q.quadraticCurveTo(x + hw + 2, cyR, x + hw - 0.5, cyR + 2.5 * sign(sm));
      q.moveTo(x - hw + 1, cyL - 2.5 * sign(sm));
      q.quadraticCurveTo(x - hw - 2, cyL, x - hw + 0.5, cyL + 2.5 * sign(sm));
      strokeP(c, q, ink, 1.3);
    }
    if (e.tongue) {
      const t = new Path2D();
      t.moveTo(x - w * 0.12, y + sm * w * 0.15);
      t.quadraticCurveTo(x - w * 0.14, y + w * 0.42, x + w * 0.02, y + w * 0.42);
      t.quadraticCurveTo(x + w * 0.18, y + w * 0.42, x + w * 0.14, y + sm * w * 0.15);
      vol(c, t, '#ff6f8a', x, y + w * 0.25, w * 0.18, { lw: 0.6, hl: 0.6 });
    }
    return;
  }
  const o2 = max(open, e.grit ? 0.35 : 0);
  const topMid = y - o2 * w * 0.06 + sm * w * 0.06;
  const botMid = y + o2 * w * 0.75 + sm * w * 0.18;
  const p = new Path2D();
  p.moveTo(x - hw, cyL);
  if (ms.kind === 'cat') {
    p.quadraticCurveTo(x - hw * 0.5, topMid + w * 0.08, x, topMid);
    p.quadraticCurveTo(x + hw * 0.5, topMid + w * 0.08, x + hw, cyR);
  } else p.quadraticCurveTo(x, topMid - w * 0.05, x + hw, cyR);
  p.bezierCurveTo(x + hw * 0.75, botMid, x - hw * 0.75, botMid, x - hw, cyL);
  p.closePath();
  fillP(c, p, ms.inside ?? '#5a1424');
  c.save();
  c.clip(p);
  if (e.tongue || o2 > 0.35) {
    const tp = ell(x + w * 0.06, botMid - w * 0.02, w * 0.3, w * 0.2 + o2 * w * 0.06);
    fillP(c, tp, '#ff6f86');
    if (LOD > 0) strokeP(c, polyline([x + w * 0.06, botMid - w * 0.16, x + w * 0.06, botMid - w * 0.06]), '#d84a66', 1.2);
  }
  if (e.teeth || e.grit) {
    const tp = new Path2D();
    const th = e.grit ? botMid - topMid : w * 0.16;
    tp.moveTo(x - hw, cyL - 4);
    tp.lineTo(x + hw, cyR - 4);
    tp.lineTo(x + hw, topMid + th);
    tp.quadraticCurveTo(x, topMid + th + w * 0.04, x - hw, topMid + th);
    tp.closePath();
    fillP(c, tp, '#fbf7ee');
    if (LOD > 0) {
      c.lineWidth = 1;
      c.strokeStyle = F('#b9a99a');
      c.beginPath();
      for (let i = -2; i <= 2; i++) {
        c.moveTo(x + i * w * 0.16, topMid);
        c.lineTo(x + i * w * 0.16, topMid + th);
      }
      if (e.grit) {
        c.moveTo(x - hw, topMid + th * 0.5);
        c.lineTo(x + hw, topMid + th * 0.5);
      }
      c.stroke();
    }
    if (ms.goldTooth) {
      const gt = rrect(x + w * 0.17, topMid - 1, w * 0.15, (e.grit ? th * 0.5 : th) + 1, 2);
      vol(c, gt, '#ffc933', x + w * 0.24, topMid + th * 0.4, w * 0.1, { lw: 0.4, gloss: 1 });
    }
  }
  if (ms.fangs) {
    const f = new Path2D();
    f.moveTo(x - hw * 0.65, topMid - 1);
    f.lineTo(x - hw * 0.5, topMid + w * 0.2);
    f.lineTo(x - hw * 0.35, topMid);
    f.moveTo(x + hw * 0.35, topMid - 1);
    f.lineTo(x + hw * 0.5, topMid + w * 0.2);
    f.lineTo(x + hw * 0.65, topMid);
    fillP(c, f, '#fffaf2');
  }
  c.restore();
  c.lineJoin = 'round';
  c.lineWidth = max(2, w * 0.08);
  c.strokeStyle = F(ink);
  c.stroke(p);
}

function blush(c: C, x: number, y: number, r: number, k: number): void {
  if (k <= 0.02 || LOD === 0) return;
  const g = c.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, `rgba(255,90,120,${(0.45 * k).toFixed(3)})`);
  g.addColorStop(1, 'rgba(255,90,120,0)');
  c.fillStyle = g;
  c.beginPath();
  c.ellipse(x, y, r, r * 0.7, 0, 0, TAU);
  c.fill();
  if (LOD > 1 && k > 0.5) {
    c.strokeStyle = `rgba(220,60,90,${(0.5 * k).toFixed(3)})`;
    c.lineWidth = 1.1;
    c.beginPath();
    for (let i = -1; i <= 1; i++) {
      c.moveTo(x + i * r * 0.35 + r * 0.1, y - r * 0.2);
      c.lineTo(x + i * r * 0.35 - r * 0.1, y + r * 0.2);
    }
    c.stroke();
  }
}

/** automatic blink: returns lid closure 0..1 */
function blinkAt(t: number, seed: number): number {
  const per = 3.1 + seed * 1.3;
  const lt0 = t + seed * 17.3;
  const k = Math.floor(lt0 / per);
  const ph = lt0 - k * per;
  const o = 0.4 + rnd(k + seed * 91) * (per - 1.0);
  const b = (dt: number): number => (dt >= 0 && dt < 0.17 ? sin((dt / 0.17) * PI) : 0);
  let v = b(ph - o);
  if (rnd(k * 7.3 + seed * 13) > 0.72) v = max(v, b(ph - o - 0.26));
  return clamp(v * 1.15, 0, 1);
}

// ---------------------------------------------------------------------------
// Hands and feet
// ---------------------------------------------------------------------------

type HandKind = 'open' | 'fist' | 'point' | 'relaxed' | 'thumb' | 'hip' | 'none';

interface HandStyle {
  col: string;
  r: number;
  /** pad colour (palm beans) */
  pad?: string;
  claws?: string;
  fingers?: number;
}

/** Hand at wrist (x,y) pointing along angle `a` (from down, + forward). */
function drawHand(c: C, x: number, y: number, a: number, kind: HandKind, hs: HandStyle): void {
  if (kind === 'none') return;
  const r = hs.r;
  c.save();
  c.translate(x, y);
  c.rotate(-a);
  const col = hs.col;
  const nf = hs.fingers ?? 4;
  if (kind === 'fist' || kind === 'hip' || kind === 'thumb' || kind === 'point') {
    const p = new Path2D();
    p.moveTo(-r * 0.85, r * 0.1);
    p.bezierCurveTo(-r * 1.05, r * 1.1, -r * 0.5, r * 1.75, r * 0.15, r * 1.7);
    p.bezierCurveTo(r * 0.95, r * 1.65, r * 1.05, r * 0.8, r * 0.85, r * 0.15);
    p.quadraticCurveTo(0, -r * 0.35, -r * 0.85, r * 0.1);
    if (kind === 'point') {
      const f = capsule(P(r * 0.5, r * 1.2), P(r * 0.6, r * 2.9), r * 0.36, r * 0.3);
      vol(c, f, col, r * 0.6, r * 2, r * 0.8, { hl: 0.6 });
    }
    if (kind === 'thumb') {
      const f = capsule(P(r * 0.7, r * 0.7), P(r * 1.7, r * 0.2), r * 0.38, r * 0.34);
      vol(c, f, col, r * 1.2, r * 0.5, r * 0.8, { hl: 0.6 });
    }
    vol(c, p, col, 0, r * 0.9, r * 1.1, { hl: 0.8 });
    if (LOD > 0) {
      const k = new Path2D();
      const n = kind === 'point' ? 2 : 3;
      for (let i = 0; i < n; i++) {
        const fx = -r * 0.6 + i * r * 0.45;
        k.moveTo(fx, r * 1.2);
        k.quadraticCurveTo(fx + r * 0.1, r * 1.5, fx + r * 0.22, r * 1.6);
      }
      strokeP(c, k, INK, 1.2);
      if (kind !== 'thumb') {
        const th = new Path2D();
        th.moveTo(r * 0.8, r * 0.45);
        th.quadraticCurveTo(r * 0.15, r * 0.7, -r * 0.15, r * 1.0);
        strokeP(c, th, INK, 1.3);
      }
    }
  } else {
    const spread = kind === 'open' ? 1 : 0.4;
    for (let i = 0; i < nf - 1; i++) {
      const k = (i - (nf - 2) / 2) / max(1, nf - 2);
      const fa = k * 0.95 * spread;
      const base = P(k * r * 0.55, r * 1.0);
      const tip = P(base.x + sin(fa) * r * 1.15, base.y + cos(fa) * r * 1.1);
      const f = capsule(base, tip, r * 0.36, r * 0.32);
      vol(c, f, col, (base.x + tip.x) / 2, (base.y + tip.y) / 2, r * 0.8, { hl: 0.4 });
      if (hs.claws && LOD > 0) {
        const cl = polyline([tip.x - r * 0.12, tip.y + r * 0.2, tip.x + sin(fa) * r * 0.45, tip.y + cos(fa) * r * 0.5, tip.x + r * 0.14, tip.y + r * 0.18], true);
        fillP(c, cl, hs.claws);
      }
    }
    const palm = ell(0, r * 0.75, r * 0.95, r * 0.85);
    vol(c, palm, col, 0, r * 0.7, r, { hl: 0.7 });
    const ta = 0.9 * spread + 0.5;
    const tb = P(r * 0.7, r * 0.5);
    const th = capsule(tb, P(tb.x + sin(ta) * r * 0.95, tb.y + cos(ta) * r * 0.75), r * 0.36, r * 0.3);
    vol(c, th, col, tb.x + r * 0.4, tb.y + r * 0.3, r * 0.7, { hl: 0.4 });
    if (hs.pad && LOD > 1 && kind === 'open') fillP(c, ell(0, r * 0.85, r * 0.42, r * 0.3), hs.pad);
  }
  c.restore();
}

// ---------------------------------------------------------------------------
// Rig
// ---------------------------------------------------------------------------

interface Body {
  hipH: number;
  thigh: number;
  shin: number;
  torso: number;
  shW: number;
  hipW: number;
  upper: number;
  fore: number;
  neck: number;
  headR: number;
  /** shoulder joint placement as a fraction of shW (default .62) */
  shK?: number;
}

interface ArmPose {
  a: number;
  b: number;
  h: HandKind;
}
interface FootPose {
  x: number;
  y: number;
  r: number;
}

interface Fx {
  stars: boolean;
  tears: boolean;
  sweat: boolean;
  sparkle: boolean;
  swoosh: number;
  speed: boolean;
  smoke: boolean;
  anger: boolean;
  notes: boolean;
}

interface PoseOut {
  hx: number;
  hy: number;
  lean: number;
  sq: number;
  tilt: number;
  hdx: number;
  hdy: number;
  aF: ArmPose;
  aB: ArmPose;
  fF: FootPose;
  fB: FootPose;
  ex: Expr;
  rot: number;
  fx: Fx;
  /** 0 calm .. 1 frantic (secondary motion amplitude) */
  energy: number;
  /** tail swing -1..1 */
  tail: number;
  /** 0..1 airborne (contact shadow) */
  air: number;
  /** carry pose: wrists are solved with IK to reach this fixed y (0 = off) */
  reach: number;
}

interface Rig extends PoseOut {
  hip: Pt;
  u: Pt;
  r: Pt;
  sh: Pt;
  head: Pt;
  headRot: number;
  shF: Pt;
  shB: Pt;
  elF: Pt;
  elB: Pt;
  wrF: Pt;
  wrB: Pt;
  hipF: Pt;
  hipB: Pt;
  knF: Pt;
  knB: Pt;
  anF: Pt;
  anB: Pt;
  /** head-velocity based lag for ears/hair/tails (px) */
  lag: Pt;
}

const noFx = (): Fx => ({ stars: false, tears: false, sweat: false, sparkle: false, swoosh: 0, speed: false, smoke: false, anger: false, notes: false });

function ik(a: Pt, b: Pt, l1: number, l2: number, bend = 1): { k: Pt; f: Pt } {
  let dx = b.x - a.x;
  let dy = b.y - a.y;
  let d = Math.hypot(dx, dy) || 0.001;
  const maxD = (l1 + l2) * 0.999;
  let f = b;
  if (d > maxD) {
    dx = (dx / d) * maxD;
    dy = (dy / d) * maxD;
    d = maxD;
    f = P(a.x + dx, a.y + dy);
  }
  d = max(d, abs(l1 - l2) + 0.01);
  const base = Math.atan2(dy, dx);
  const ca = clamp((l1 * l1 + d * d - l2 * l2) / (2 * l1 * d), -1, 1);
  const A = Math.acos(ca);
  const an = base - bend * A;
  return { k: P(a.x + cos(an) * l1, a.y + sin(an) * l1), f };
}

interface PoseCtx {
  B: Body;
  seed: number;
  kind: 'hero' | 'boss';
  speed: number;
  /** y of the wrists in the carry pose */
  reach: number;
}

/** Compute the pose for a humanoid at time t. */
function poseOf(pose: Pose, t: number, pc: PoseCtx): PoseOut {
  const { B, seed } = pc;
  const leg = B.thigh + B.shin;
  const hw = B.hipW;
  const ex = defaultExpr();
  const fx = noFx();
  const br = sin(t * 2.1 + seed * 5);
  const o: PoseOut = {
    hx: 0,
    hy: br * 0.6,
    lean: 0.02 + sin(t * 0.7 + seed) * 0.015,
    sq: 1 + br * 0.014,
    tilt: sin(t * 0.9 + seed * 3) * 0.03,
    hdx: 0,
    hdy: 0,
    aF: { a: 0.22 + br * 0.03, b: 0.3, h: 'relaxed' },
    aB: { a: -0.18 - br * 0.03, b: 0.35, h: 'relaxed' },
    fF: { x: hw * 1.4 + 3, y: 0, r: 0 },
    fB: { x: -hw * 1.3, y: 0, r: 0 },
    ex,
    rot: 0,
    fx,
    energy: 0.2,
    tail: sin(t * 1.3 + seed) * 0.3,
    air: 0,
    reach: 0,
  };
  const glance = sin(t * 0.43 + seed * 7);
  ex.lx = glance > 0.55 ? 0.7 : glance < -0.7 ? -0.5 : 0.15;
  ex.ly = 0.05;
  const boss = pc.kind === 'boss';
  switch (pose) {
    case 'idle':
      o.hy += 2;
      if (boss) {
        ex.smile = 0.15;
        ex.brow = 0.35;
        ex.smirk = 0.4;
      }
      break;
    case 'walk': {
      const p = t * TAU * 1.6;
      const stride = leg * 0.38;
      const lift = leg * 0.2;
      o.hy = 3 - abs(cos(p)) * 4;
      o.lean = 0.07;
      o.fF = { x: hw * 0.7 + stride * sin(p), y: -max(0, cos(p)) * lift, r: -max(0, cos(p)) * 0.3 };
      o.fB = { x: -hw * 0.5 + stride * sin(p + PI), y: -max(0, cos(p + PI)) * lift, r: -max(0, cos(p + PI)) * 0.3 };
      o.aF = { a: -sin(p) * 0.55 + 0.1, b: 0.4 + max(0, -sin(p)) * 0.3, h: 'relaxed' };
      o.aB = { a: sin(p) * 0.55 + 0.05, b: 0.4, h: 'relaxed' };
      o.tilt = sin(p * 2) * 0.025;
      o.hdy = abs(cos(p)) * 1.2;
      o.tail = sin(p) * 0.6;
      o.energy = 0.45;
      ex.smile = boss ? 0.1 : 0.45;
      ex.lx = 0.5;
      break;
    }
    case 'run': {
      const p = t * TAU * 2.5;
      const stride = leg * 0.55;
      o.hy = 6 - abs(sin(p)) * 9;
      o.lean = 0.24;
      const foot = (ph: number): FootPose => {
        const s = sin(ph);
        const cph = cos(ph);
        const swing = cph > 0;
        return {
          x: stride * s + 4,
          y: -(swing ? cph * leg * 0.42 : 0) - max(0, -s) * leg * 0.18 * (swing ? 1 : 0.3),
          r: swing ? -0.35 * cph : 0.15 * s,
        };
      };
      o.fF = foot(p);
      o.fB = foot(p + PI);
      o.fB.x -= 4;
      o.aF = { a: -sin(p) * 1.0 + 0.3, b: 1.5, h: 'fist' };
      o.aB = { a: sin(p) * 1.0 + 0.2, b: 1.5, h: 'fist' };
      o.tilt = -0.12 + sin(p * 2) * 0.04;
      o.tail = sin(p) * 0.9;
      o.energy = 0.9;
      o.air = abs(sin(p)) * 0.4;
      ex.smile = 0.5;
      ex.brow = 0.4;
      ex.open = 0.25;
      ex.teeth = true;
      ex.lx = 0.8;
      fx.speed = true;
      break;
    }
    case 'carry': {
      // waiter-style: paddle held overhead, legs cycle with speed
      const sp = clamp(pc.speed, 0, 1);
      const p = t * TAU * 2.3;
      const stride = leg * (0.12 + 0.42 * sp) * smooth(sp * 6);
      const lift = leg * (0.12 + 0.28 * sp) * smooth(sp * 6);
      const s = sin(p);
      const cph = cos(p);
      o.hy = 2 + br * 0.4 - abs(s) * 5 * sp + (1 - sp) * 0;
      o.lean = 0.02 + sp * 0.2;
      o.hx = -sp * 4;
      o.tilt = -0.22 - o.lean * 0.6;
      const foot = (q: number, base: number): FootPose => ({
        x: base + stride * sin(q),
        y: -max(0, cos(q)) * lift,
        r: -max(0, cos(q)) * 0.35,
      });
      o.fF = foot(p, hw * 1.2 + 2 - sp * 4);
      o.fB = foot(p + PI, -hw * 1.1 - sp * 2);
      if (sp < 0.02) {
        o.fF = { x: hw * 1.5 + 3, y: 0, r: 0 };
        o.fB = { x: -hw * 1.4, y: 0, r: 0 };
      }
      o.aF = { a: PI, b: 0, h: 'open' };
      o.aB = { a: PI, b: 0, h: 'open' };
      o.reach = pc.reach;
      o.tail = sin(p) * (0.3 + sp * 0.6);
      o.energy = 0.3 + sp * 0.6;
      o.air = sp > 0.6 ? abs(s) * 0.25 : 0;
      ex.ly = -0.85;
      ex.lx = 0.2 + sp * 0.4;
      ex.smile = 0.55;
      ex.browY = 0.25;
      if (sp > 0.65) {
        ex.brow = 0.35;
        ex.open = 0.25 + abs(cph) * 0.1;
        ex.teeth = true;
        fx.speed = sp > 0.85;
      }
      break;
    }
    case 'cheer': {
      const per = 0.72;
      const ph = frac(t / per);
      const jump = 4 * ph * (1 - ph);
      const land = ph < 0.12 ? 1 - ph / 0.12 : ph > 0.9 ? (ph - 0.9) / 0.1 : 0;
      o.hy = -jump * 26 + land * 5;
      o.sq = 1 - land * 0.09 + jump * 0.05;
      o.air = jump;
      o.lean = -0.05;
      const w = sin(t * 11);
      o.aF = { a: 2.45 + w * 0.15, b: 0.45, h: 'open' };
      o.aB = { a: 2.55 - w * 0.18, b: 0.3, h: 'open' };
      o.fF = { x: hw * 1.3 + 2, y: -jump * 18, r: -jump * 0.3 };
      o.fB = { x: -hw * 1.2, y: -jump * 18, r: jump * 0.3 };
      o.tilt = -0.1;
      o.tail = sin(t * 10) * 0.8;
      o.energy = 1;
      ex.eye = 'happy';
      ex.open = 0.8;
      ex.smile = 1;
      ex.blush = 0.8;
      fx.sparkle = true;
      break;
    }
    case 'sad': {
      const s = sin(t * 1.2);
      o.hy = 5 + s * 0.8;
      o.lean = 0.16;
      o.sq = 0.97 + s * 0.01;
      o.tilt = 0.3 + s * 0.03;
      o.hdy = 4;
      o.hdx = 2;
      o.aF = { a: 0.08, b: 0.15, h: 'relaxed' };
      o.aB = { a: -0.04, b: 0.15, h: 'relaxed' };
      o.fF = { x: hw * 0.9 + 2, y: 0, r: 0 };
      o.fB = { x: -hw * 0.9, y: 0, r: 0 };
      o.tail = -0.6;
      o.energy = 0.1;
      ex.brow = -1;
      ex.browY = 0.4;
      ex.smile = -0.75;
      ex.lid = 0.38;
      ex.ly = 0.7;
      ex.lx = -0.2;
      fx.tears = true;
      break;
    }
    case 'hit': {
      const k = frac(t * 1.6);
      const rec = Math.exp(-k * 6);
      const shk = sin(t * 70) * rec * 1.8;
      o.hx = -9 * rec + shk;
      o.hy = 3 * rec;
      o.lean = -0.32 * rec - 0.08;
      o.sq = 1 - rec * 0.08;
      o.tilt = -0.25 * rec - 0.05;
      o.rot = -0.08 * rec;
      o.aF = { a: 2.0 + rec * 0.3, b: 0.7, h: 'open' };
      o.aB = { a: 2.3 + rec * 0.2, b: 0.5, h: 'open' };
      o.fF = { x: hw * 1.6 + 5, y: -rec * 6, r: -0.3 * rec };
      o.fB = { x: -hw * 1.5 - 4, y: 0, r: 0 };
      o.tail = 1;
      o.energy = 1;
      ex.eye = 'squeeze';
      ex.open = 0.6;
      ex.smile = -0.7;
      ex.teeth = true;
      ex.brow = -0.5;
      fx.stars = rec > 0.3;
      fx.sweat = true;
      break;
    }
    case 'throw': {
      const per = 1.15;
      const ph = frac(t / per);
      let a: number;
      let lean: number;
      let ab: number;
      if (ph < 0.45) {
        const k = easeInOut(ph / 0.45);
        a = lerp(0.3, -2.4, k);
        lean = lerp(0.03, -0.18, k);
        ab = lerp(0.2, 1.3, k);
      } else if (ph < 0.58) {
        const k = easeOut((ph - 0.45) / 0.13);
        a = lerp(-2.4, 1.9, k);
        lean = lerp(-0.18, 0.26, k);
        ab = lerp(1.3, -0.6, k);
      } else {
        const k = smooth((ph - 0.58) / 0.42);
        a = lerp(1.9, 0.3, k);
        lean = lerp(0.26, 0.03, k);
        ab = lerp(-0.6, 0.2, k);
      }
      const release = ph > 0.45 && ph < 0.75;
      o.lean = lean;
      o.hx = lean * 14;
      o.hy = 3;
      o.aF = { a, b: ph < 0.45 ? 1.1 : 0.25, h: ph < 0.5 ? 'fist' : 'open' };
      o.aB = { a: ab, b: 0.6, h: 'open' };
      o.fF = { x: hw * 1.6 + 8 + (ph > 0.45 ? 6 : 0), y: ph > 0.4 && ph < 0.5 ? -6 : 0, r: 0 };
      o.fB = { x: -hw * 1.8 - 2, y: 0, r: 0 };
      o.tilt = -lean * 0.6;
      o.tail = -lean * 3;
      o.energy = 0.9;
      ex.brow = 0.8;
      ex.smile = release ? 0.5 : 0.1;
      ex.open = release ? 0.55 : 0;
      ex.grit = !release;
      ex.teeth = true;
      ex.lx = 0.8;
      ex.ly = -0.2;
      fx.swoosh = release ? (ph - 0.45) / 0.3 : 0;
      break;
    }
    case 'taunt': {
      const b = sin(t * 7);
      o.hy = 1 - abs(b) * 2;
      o.lean = -0.1;
      o.tilt = -0.12 + sin(t * 3.5) * 0.05;
      o.aF = { a: 1.25, b: 1.35 + sin(t * 14) * 0.35, h: 'point' };
      o.aB = { a: -0.75, b: 2.1, h: 'hip' };
      o.fF = { x: hw * 1.6 + 4, y: 0, r: -0.15 - abs(b) * 0.15 };
      o.fB = { x: -hw * 1.4, y: 0, r: 0 };
      o.tail = sin(t * 7) * 0.8;
      o.energy = 0.6;
      ex.browAsym = 0.9;
      ex.brow = boss ? 0.55 : 0.2;
      ex.smirk = 0.9;
      ex.smile = 0.55;
      ex.lid = 0.3;
      ex.lx = 0.9;
      if (frac(t / 2) > 0.55) {
        ex.open = 0.3;
        ex.tongue = true;
      }
      break;
    }
    case 'talk': {
      const g = sin(t * 2.3);
      o.aF = { a: 0.85 + g * 0.3, b: 1.05 + sin(t * 3.1) * 0.35, h: g > 0.2 ? 'open' : 'relaxed' };
      o.aB = { a: -0.1 + sin(t * 1.7) * 0.15, b: 0.5, h: 'relaxed' };
      o.tilt = sin(t * 4.7) * 0.05 + sin(t * 1.3) * 0.04;
      o.hy = 2;
      ex.browY = sin(t * 3.7) * 0.4;
      ex.smile = boss ? 0.15 : 0.4;
      ex.brow = boss ? 0.3 : 0;
      ex.open = 0.15 + 0.6 * abs(sin(t * 9.3) * sin(t * 3.1 + 0.7));
      ex.teeth = boss;
      ex.lx = 0.3;
      o.energy = 0.35;
      break;
    }
    case 'dance': {
      const p = t * TAU * 1.05;
      const sp = sin(p);
      o.hx = sp * 6;
      o.hy = 4 - abs(sin(p * 2)) * 6;
      o.lean = sp * 0.12;
      o.tilt = sin(p * 2) * 0.1 - sp * 0.08;
      o.aF = { a: 1.55 + 1.15 * sp, b: 0.35, h: 'point' };
      o.aB = { a: 1.4 - 1.15 * sp, b: 0.45, h: 'point' };
      o.fF = { x: hw * 1.6 + 4 + sp * 4, y: -max(0, sp) * 10, r: -max(0, sp) * 0.4 };
      o.fB = { x: -hw * 1.4 + sp * 4, y: -max(0, -sp) * 10, r: max(0, -sp) * 0.2 };
      o.tail = sp;
      o.energy = 0.9;
      ex.eye = sin(p * 0.5) > 0.2 ? 'happy' : 'open';
      ex.smile = 0.9;
      ex.open = 0.35;
      ex.blush = 0.5;
      fx.notes = true;
      break;
    }
    case 'dizzy': {
      const w = t * 3.3;
      o.hx = sin(w) * 6;
      o.hy = 3 + sin(w * 2) * 1.5;
      o.lean = sin(w) * 0.16;
      o.tilt = cos(w * 1.3) * 0.22;
      o.aF = { a: 0.7 + sin(w * 1.7) * 0.45, b: 0.6, h: 'relaxed' };
      o.aB = { a: -0.5 + sin(w * 1.3 + 1) * 0.4, b: 0.6, h: 'relaxed' };
      o.fF = { x: hw * 1.9 + 4 + sin(w) * 3, y: 0, r: 0.1 };
      o.fB = { x: -hw * 1.7 + sin(w) * 3, y: 0, r: -0.1 };
      o.tail = sin(w * 2);
      o.energy = 0.7;
      ex.eye = 'spiral';
      ex.open = 0.3;
      ex.smile = -0.1;
      ex.tongue = true;
      fx.stars = true;
      break;
    }
    case 'victory': {
      const ph = frac(t * 1.25);
      const pump = ph < 0.25 ? easeOut(ph / 0.25) : 1 - smooth((ph - 0.25) / 0.75);
      o.hy = -pump * 5 + 1;
      o.lean = -0.06;
      o.tilt = -0.12 - pump * 0.05;
      o.aF = { a: 2.55 - pump * 0.2, b: 0.25 + pump * 0.3, h: 'fist' };
      o.aB = { a: -0.7, b: 2.1, h: 'hip' };
      o.fF = { x: hw * 1.7 + 4, y: 0, r: 0 };
      o.fB = { x: -hw * 1.6, y: 0, r: 0 };
      o.tail = sin(t * 8) * 0.7;
      o.energy = 0.8;
      ex.eye = 'happy';
      ex.open = 0.55;
      ex.smile = 1;
      ex.teeth = true;
      ex.blush = 0.4;
      fx.sparkle = true;
      break;
    }
    case 'defeat': {
      const s = sin(t * 1.4);
      o.hy = B.hipH - B.thigh * 0.45;
      o.lean = 0.3 + s * 0.03;
      o.sq = 0.96;
      o.tilt = 0.4 + s * 0.05;
      o.hdy = 5;
      o.aF = { a: 0.55, b: -0.1, h: 'relaxed' };
      o.aB = { a: 0.35, b: -0.1, h: 'relaxed' };
      o.fF = { x: leg * 0.85, y: 0, r: -0.5 };
      o.fB = { x: leg * 0.65, y: 0, r: -0.4 };
      o.tail = -0.8;
      o.energy = 0.05;
      ex.eye = 'x';
      ex.open = 0.35;
      ex.smile = -0.4;
      ex.tongue = true;
      fx.smoke = true;
      fx.stars = boss;
      break;
    }
    case 'swing': {
      const per = 0.9;
      const ph = frac(t / per);
      let a: number;
      let lean: number;
      if (ph < 0.38) {
        const k = easeInOut(ph / 0.38);
        a = lerp(0.2, -1.6, k);
        lean = lerp(0, -0.12, k);
      } else if (ph < 0.55) {
        const k = easeOut((ph - 0.38) / 0.17);
        a = lerp(-1.6, 2.2, k);
        lean = lerp(-0.12, 0.2, k);
      } else {
        const k = smooth((ph - 0.55) / 0.45);
        a = lerp(2.2, 0.2, k);
        lean = lerp(0.2, 0, k);
      }
      o.lean = lean;
      o.hx = lean * 10;
      o.hy = 4;
      o.aF = { a, b: 0.25, h: 'fist' };
      o.aB = { a: a - 0.25, b: 0.45, h: 'fist' };
      o.fF = { x: hw * 2 + 6, y: 0, r: 0 };
      o.fB = { x: -hw * 1.9, y: 0, r: 0 };
      o.tilt = -lean * 0.5;
      o.energy = 0.9;
      ex.brow = 0.7;
      ex.smile = 0.6;
      ex.open = ph > 0.38 && ph < 0.7 ? 0.5 : 0;
      ex.teeth = true;
      ex.grit = ph < 0.38;
      ex.lx = 0.9;
      fx.swoosh = ph > 0.38 && ph < 0.75 ? (ph - 0.38) / 0.37 : 0;
      break;
    }
    case 'fly': {
      const b = sin(t * 3);
      o.lean = 1.05;
      o.hy = -34 + b * 4;
      o.hx = -10;
      o.air = 1;
      o.tilt = -0.95;
      o.aF = { a: 2.55 + sin(t * 2) * 0.05, b: 0.05, h: 'fist' };
      o.aB = { a: 0.55, b: 0.2, h: 'relaxed' };
      o.fF = { x: -leg * 0.95 - 10, y: -B.hipH + o.hy + 6 + b * 2, r: 1.1 };
      o.fB = { x: -leg * 0.75 - 16, y: -B.hipH + o.hy + 16 + b * 2, r: 0.9 };
      o.tail = -1 + b * 0.2;
      o.energy = 1;
      ex.brow = 0.4;
      ex.smile = 0.75;
      ex.open = 0.2;
      ex.teeth = true;
      ex.lx = 0.9;
      fx.speed = true;
      break;
    }
  }
  return o;
}

function buildRig(po: PoseOut, B: Body, prev: PoseOut | null): Rig {
  const hip = P(po.hx, -B.hipH + po.hy);
  const u = P(sin(po.lean), -cos(po.lean));
  const r = P(cos(po.lean), sin(po.lean));
  const sh = add(hip, u, B.torso * po.sq);
  const shK = B.shK ?? 0.62;
  const shF = add(add(sh, r, B.shW * shK), u, -3);
  const shB = add(add(sh, r, -B.shW * shK), u, -3);
  const headRot = po.lean * 0.55 + po.tilt;
  const hu = P(sin(headRot), -cos(headRot));
  const head = add(add(sh, hu, B.neck + B.headR * 0.78), P(po.hdx, po.hdy));
  const arm = (s: Pt, a: ArmPose): [Pt, Pt] => {
    const e = add(s, dir(a.a), B.upper);
    return [e, add(e, dir(a.a + a.b), B.fore)];
  };
  let elF: Pt;
  let wrF: Pt;
  let elB: Pt;
  let wrB: Pt;
  if (po.reach) {
    // carry: hands fixed at a constant height beside the head (rubber-hose
    // stretch if the arms are too short)
    const solve = (s: Pt, tx: number, bend: number, ap: ArmPose): [Pt, Pt] => {
      const tgt = P(tx, po.reach);
      const d = Math.hypot(tgt.x - s.x, tgt.y - s.y);
      const k = max(1, d / ((B.upper + B.fore) * 0.93));
      const res = ik(s, tgt, B.upper * k, B.fore * k, bend);
      ap.a = Math.atan2(res.k.x - s.x, res.k.y - s.y);
      const fa = Math.atan2(res.f.x - res.k.x, res.f.y - res.k.y);
      ap.b = fa - ap.a;
      return [res.k, res.f];
    };
    const spread = B.headR * 1.12;
    [elF, wrF] = solve(shF, hip.x * 0.3 + spread + 2, -1, po.aF);
    [elB, wrB] = solve(shB, hip.x * 0.3 - spread + 2, 1, po.aB);
  } else {
    [elF, wrF] = arm(shF, po.aF);
    [elB, wrB] = arm(shB, po.aB);
  }
  const hipF = add(hip, r, B.hipW);
  const hipB = add(hip, r, -B.hipW * 0.75);
  const lF = ik(hipF, P(po.fF.x, po.fF.y - 4), B.thigh, B.shin);
  const lB = ik(hipB, P(po.fB.x, po.fB.y - 4), B.thigh, B.shin);
  let lag = P(0, 0);
  if (prev) {
    lag = P(
      clamp((prev.hx - po.hx) * 0.8 - (po.lean - prev.lean) * 40 - (po.tilt - prev.tilt) * 30, -14, 14),
      clamp((prev.hy - po.hy) * 0.8, -14, 14),
    );
  }
  return { ...po, hip, u, r, sh, head, headRot, shF, shB, elF, elB, wrF, wrB, hipF, hipB, knF: lF.k, knB: lB.k, anF: lF.f, anB: lB.f, lag };
}

// ---------------------------------------------------------------------------
// Effects
// ---------------------------------------------------------------------------

function star5(c: C, x: number, y: number, r: number, col: string, rot = 0): void {
  const p = new Path2D();
  for (let i = 0; i < 10; i++) {
    const a = rot - PI / 2 + (i * PI) / 5;
    const rr = i % 2 ? r * 0.45 : r;
    if (i === 0) p.moveTo(x + cos(a) * rr, y + sin(a) * rr);
    else p.lineTo(x + cos(a) * rr, y + sin(a) * rr);
  }
  p.closePath();
  vol(c, p, col, x, y, r, { lw: 0.7, hl: 1, gloss: 0.5 });
}

function sparkle(c: C, x: number, y: number, r: number, a: number): void {
  if (a <= 0.02) return;
  c.save();
  c.globalAlpha *= clamp(a, 0, 1);
  c.fillStyle = '#fffbe0';
  c.beginPath();
  c.moveTo(x, y - r);
  c.quadraticCurveTo(x, y, x + r, y);
  c.quadraticCurveTo(x, y, x, y + r);
  c.quadraticCurveTo(x, y, x - r, y);
  c.quadraticCurveTo(x, y, x, y - r);
  c.fill();
  c.restore();
}

/** orbiting stars & a tiny bird around the head (dizzy) */
function dizzyRing(c: C, x: number, y: number, rx: number, t: number, front: boolean): void {
  for (let i = 0; i < 4; i++) {
    const a = t * 4 + (i * TAU) / 4;
    const isFront = sin(a) > 0;
    if (isFront !== front) continue;
    const px = x + cos(a) * rx;
    const py = y + sin(a) * rx * 0.28;
    const k = 0.75 + sin(a) * 0.25;
    if (i === 3) {
      c.save();
      c.translate(px, py);
      c.scale(k * (cos(a) > 0 ? -1 : 1), k);
      vol(c, ell(0, 0, 6, 5), '#7ec8ff', 0, 0, 6, { lw: 0.6 });
      const wing = new Path2D();
      const fl = sin(t * 30) * 4;
      wing.moveTo(-1, -1);
      wing.quadraticCurveTo(-6, -6 - fl, -9, -1 - fl);
      wing.quadraticCurveTo(-5, 1, -1, 1);
      vol(c, wing, '#5aa8ef', -4, -2, 5, { lw: 0.6, flat: true });
      fillP(c, polyline([5, -1, 9, 0, 5, 1.5], true), '#ffb020');
      fillP(c, ell(2.5, -1.5, 1.1, 1.2), '#111111');
      c.restore();
    } else star5(c, px, py, 6.5 * k, '#ffd84a', t * 3 + i);
  }
}

// ---------------------------------------------------------------------------
// Shared clothing / body parts
// ---------------------------------------------------------------------------

interface LegStyle {
  w: number;
  fur: string;
  pants?: string;
  /** 1 = long pants to ankle, < 1 = shorts */
  pantsLen?: number;
  cuff?: string;
}

function drawLeg(c: C, hip: Pt, knee: Pt, ank: Pt, ls: LegStyle): void {
  const pts = [hip.x, hip.y, knee.x, knee.y, ank.x, ank.y];
  const len = ls.pantsLen ?? 1;
  if (!ls.pants || len < 1) tube(c, pts, ls.w, ls.fur);
  if (!ls.pants) return;
  if (len >= 1) {
    tube(c, [hip.x, hip.y, knee.x, knee.y, lerp(knee.x, ank.x, 0.9), lerp(knee.y, ank.y, 0.9)], ls.w * 1.18, ls.pants, { cap: 'butt' });
    if (LOD > 1) {
      const kx = knee.x;
      const ky = knee.y;
      const p = new Path2D();
      p.moveTo(kx - ls.w * 0.35, ky - 2);
      p.quadraticCurveTo(kx, ky + 2, kx + ls.w * 0.3, ky - 3);
      p.moveTo(kx - ls.w * 0.2, ky + 4);
      p.quadraticCurveTo(kx + 1, ky + 6, kx + ls.w * 0.25, ky + 3);
      strokeP(c, p, rgba(dk(ls.pants, 0.5), 0.6), 1.2);
    }
    if (ls.cuff) {
      const a = Math.atan2(ank.y - knee.y, ank.x - knee.x);
      const cx = lerp(knee.x, ank.x, 0.86);
      const cy = lerp(knee.y, ank.y, 0.86);
      c.save();
      c.translate(cx, cy);
      c.rotate(a - PI / 2);
      vol(c, rrect(-ls.w * 0.7, -3, ls.w * 1.4, 7, 3), ls.cuff, 0, 0, ls.w * 0.7, { hl: 0.5 });
      c.restore();
    }
  } else {
    const mx = lerp(hip.x, knee.x, len * 1.6);
    const my = lerp(hip.y, knee.y, len * 1.6);
    tube(c, [hip.x, hip.y, mx, my], ls.w * 1.3, ls.pants, { cap: 'butt' });
  }
}

interface ArmStyle {
  w: number;
  fur: string;
  sleeve?: string;
  /** 0..1 of the arm covered by the sleeve (1 = to the wrist) */
  sleeveLen?: number;
  cuff?: string;
  hand: HandStyle;
  /** puffy shoulder size */
  puff?: number;
  /** draw as a flipper / wing with this edge colour instead of an arm */
  flipper?: string;
  /** draw as a feathered wing with an elbow patch of this colour */
  wing?: string;
}

function drawArm(c: C, sh: Pt, el: Pt, wr: Pt, ap: ArmPose, as: ArmStyle): void {
  if (as.flipper) {
    flipper(c, sh, wr, as.w, as.fur, as.flipper);
    return;
  }
  if (as.wing) {
    wing(c, sh, wr, as.w, as.fur, as.wing);
    return;
  }
  const fa = ap.a + ap.b;
  const handAt = add(wr, dir(fa), -as.hand.r * 0.25);
  tube(c, [sh.x, sh.y, el.x, el.y, handAt.x, handAt.y], as.w, as.fur);
  if (as.sleeve) {
    const sl = as.sleeveLen ?? 1;
    let pts: number[];
    let end: Pt;
    if (sl > 0.5) {
      const k = (sl - 0.5) * 2;
      end = P(lerp(el.x, wr.x, k), lerp(el.y, wr.y, k));
      pts = [sh.x, sh.y, el.x, el.y, end.x, end.y];
    } else {
      end = P(lerp(sh.x, el.x, sl * 2), lerp(sh.y, el.y, sl * 2));
      pts = [sh.x, sh.y, end.x, end.y];
    }
    tube(c, pts, as.w * 1.32, as.sleeve, { cap: 'butt' });
    if (as.puff) vol(c, ell(sh.x, sh.y + 2, as.w * as.puff, as.w * as.puff * 0.9), as.sleeve, sh.x, sh.y, as.w * as.puff);
    if (LOD > 1 && sl > 0.5) {
      const p = new Path2D();
      p.moveTo(el.x - 4, el.y - 3);
      p.quadraticCurveTo(el.x, el.y + 1, el.x + 4, el.y - 2);
      p.moveTo(el.x - 3, el.y + 3);
      p.quadraticCurveTo(el.x + 1, el.y + 5, el.x + 3, el.y + 2);
      strokeP(c, p, rgba(dk(as.sleeve, 0.55), 0.55), 1.1);
    }
    if (as.cuff) {
      const prev = sl > 0.5 ? el : sh;
      const a = Math.atan2(end.y - prev.y, end.x - prev.x);
      c.save();
      c.translate(end.x, end.y);
      c.rotate(a - PI / 2);
      vol(c, rrect(-as.w * 0.74, -4, as.w * 1.48, 6.5, 2.5), as.cuff, 0, -1, as.w * 0.7, { hl: 0.5 });
      if (LOD > 1) {
        const q = new Path2D();
        for (let i = -2; i <= 2; i++) {
          q.moveTo(i * as.w * 0.25, -3);
          q.lineTo(i * as.w * 0.25, 1.5);
        }
        strokeP(c, q, rgba(dk(as.cuff, 0.4), 0.6), 0.9);
      }
      c.restore();
    }
  }
  drawHand(c, handAt.x, handAt.y, fa, ap.h, as.hand);
}

type ShoeKind = 'sneaker' | 'skate' | 'webbed' | 'hoof' | 'dress' | 'paw' | 'talon' | 'boot';
interface ShoeStyle {
  kind: ShoeKind;
  col: string;
  col2?: string;
  sole?: string;
  len: number;
}

function drawShoe(c: C, ank: Pt, rot: number, ss: ShoeStyle, t: number, idx: number): void {
  c.save();
  c.translate(ank.x, ank.y);
  c.rotate(rot);
  const L = ss.len;
  switch (ss.kind) {
    case 'sneaker':
    case 'skate': {
      const H = L * 0.5;
      const sole = new Path2D();
      sole.moveTo(-L * 0.32, H * 0.55);
      sole.lineTo(L * 0.78, H * 0.55);
      sole.quadraticCurveTo(L * 0.98, H * 0.55, L * 0.98, H * 0.3);
      sole.lineTo(L * 0.9, H * 0.15);
      sole.lineTo(-L * 0.34, H * 0.15);
      sole.closePath();
      const up = new Path2D();
      up.moveTo(-L * 0.3, H * 0.3);
      up.lineTo(-L * 0.3, -H * 0.75);
      up.quadraticCurveTo(-L * 0.05, -H * 0.95, L * 0.12, -H * 0.7);
      up.quadraticCurveTo(L * 0.25, -H * 0.15, L * 0.55, -H * 0.05);
      up.quadraticCurveTo(L * 0.98, H * 0.0, L * 0.95, H * 0.35);
      up.closePath();
      vol(c, up, ss.col, L * 0.25, -H * 0.1, L * 0.55, { gloss: 0.3 });
      if (LOD > 0) {
        const toe = new Path2D();
        toe.moveTo(L * 0.6, -H * 0.05);
        toe.quadraticCurveTo(L * 0.98, H * 0.0, L * 0.95, H * 0.35);
        toe.lineTo(L * 0.58, H * 0.35);
        toe.quadraticCurveTo(L * 0.5, H * 0.1, L * 0.6, -H * 0.05);
        vol(c, toe, ss.col2 ?? '#ffffff', L * 0.75, H * 0.1, L * 0.25, { lw: 0.6, hl: 0.6 });
        const stripe = new Path2D();
        stripe.moveTo(-L * 0.2, H * 0.1);
        stripe.quadraticCurveTo(L * 0.15, -H * 0.05, L * 0.45, -H * 0.4);
        stripe.quadraticCurveTo(L * 0.25, H * 0.15, -L * 0.2, H * 0.28);
        stripe.closePath();
        fillP(c, stripe, ss.col2 ?? '#ffffff');
        if (LOD > 1) {
          const l = new Path2D();
          for (let i = 0; i < 3; i++) {
            const lx = L * (0.08 + i * 0.12);
            const ly = -H * (0.6 - i * 0.18);
            l.moveTo(lx - 3, ly - 2);
            l.lineTo(lx + 3, ly + 2);
            l.moveTo(lx + 3, ly - 2);
            l.lineTo(lx - 3, ly + 2);
          }
          strokeP(c, l, '#fffdf5', 1.5);
          vol(c, ell(-L * 0.1, -H * 0.8, L * 0.24, H * 0.18, -0.15), ss.col2 ?? '#ffffff', -L * 0.1, -H * 0.8, L * 0.2, { lw: 0.7, hl: 0.4 });
        }
      }
      vol(c, sole, ss.sole ?? '#f4f1ea', L * 0.3, H * 0.35, L * 0.6, { hl: 0.3, sh: 0.6 });
      if (LOD > 1) strokeP(c, polyline([-L * 0.3, H * 0.42, L * 0.85, H * 0.42]), rgba(dk(ss.sole ?? '#f4f1ea', 0.4), 0.7), 1);
      if (ss.kind === 'skate') {
        vol(c, rrect(-L * 0.3, H * 0.55, L * 1.15, H * 0.22, 2), '#b8bcc8', L * 0.25, H * 0.66, L * 0.5, { lw: 0.8, gloss: 0.8 });
        const spin = t * 18 + idx;
        for (let i = 0; i < 2; i++) {
          const wx = -L * 0.12 + i * L * 0.75;
          const wy = H * 1.0;
          const wr = H * 0.36;
          vol(c, ell(wx, wy, wr, wr), ss.col2 ?? '#39e0c8', wx, wy, wr, { gloss: 0.8 });
          if (LOD > 0) {
            fillP(c, ell(wx, wy, wr * 0.38, wr * 0.38), '#e8e8f0');
            strokeP(c, polyline([wx + cos(spin) * wr * 0.7, wy + sin(spin) * wr * 0.7, wx + cos(spin) * wr * 0.4, wy + sin(spin) * wr * 0.4]), '#ffffff', 1.4);
          }
        }
        vol(c, rrect(L * 0.88, H * 0.45, L * 0.18, H * 0.5, 2.5), '#e0336d', L * 0.95, H * 0.7, L * 0.12, { lw: 0.8 });
      }
      break;
    }
    case 'webbed': {
      const p = new Path2D();
      p.moveTo(-L * 0.25, -L * 0.1);
      p.quadraticCurveTo(L * 0.2, -L * 0.22, L * 0.55, -L * 0.05);
      p.quadraticCurveTo(L * 0.95, 0, L * 1.0, L * 0.12);
      p.quadraticCurveTo(L * 0.85, L * 0.12, L * 0.8, L * 0.2);
      p.quadraticCurveTo(L * 0.62, L * 0.15, L * 0.55, L * 0.24);
      p.quadraticCurveTo(L * 0.35, L * 0.18, L * 0.25, L * 0.24);
      p.quadraticCurveTo(-L * 0.25, L * 0.25, -L * 0.25, -L * 0.1);
      vol(c, p, ss.col, L * 0.35, L * 0.05, L * 0.55, { gloss: 0.3 });
      if (LOD > 1) {
        const q = new Path2D();
        q.moveTo(L * 0.3, L * 0.02);
        q.lineTo(L * 0.62, L * 0.12);
        q.moveTo(L * 0.3, L * 0.06);
        q.lineTo(L * 0.42, L * 0.2);
        strokeP(c, q, rgba(dk(ss.col, 0.5), 0.6), 1.1);
      }
      break;
    }
    case 'hoof': {
      const p = new Path2D();
      p.moveTo(-L * 0.35, -L * 0.25);
      p.lineTo(L * 0.35, -L * 0.25);
      p.quadraticCurveTo(L * 0.55, L * 0.1, L * 0.5, L * 0.28);
      p.lineTo(-L * 0.4, L * 0.28);
      p.quadraticCurveTo(-L * 0.48, 0, -L * 0.35, -L * 0.25);
      vol(c, p, ss.col, 0, 0, L * 0.5, { gloss: 0.5 });
      strokeP(c, polyline([L * 0.1, -L * 0.1, L * 0.12, L * 0.27]), INK, 1.5);
      break;
    }
    case 'dress': {
      const H = L * 0.42;
      const p = new Path2D();
      p.moveTo(-L * 0.3, -H * 0.6);
      p.quadraticCurveTo(L * 0.1, -H * 0.9, L * 0.45, -H * 0.3);
      p.quadraticCurveTo(L * 1.0, -H * 0.1, L * 0.98, H * 0.35);
      p.lineTo(-L * 0.33, H * 0.4);
      p.closePath();
      vol(c, p, ss.col, L * 0.3, 0, L * 0.55, { gloss: 0.9 });
      fillP(c, rrect(-L * 0.35, H * 0.3, L * 1.35, H * 0.3, 2), ss.sole ?? '#1a1414');
      if (LOD > 1) strokeP(c, polyline([L * 0.15, -H * 0.55, L * 0.35, -H * 0.1]), rgba('#ffffff', 0.3), 1.2);
      break;
    }
    case 'boot': {
      const H = L * 0.55;
      const p = new Path2D();
      p.moveTo(-L * 0.32, -H * 1.0);
      p.lineTo(L * 0.22, -H * 1.0);
      p.lineTo(L * 0.25, -H * 0.2);
      p.quadraticCurveTo(L * 1.0, -H * 0.15, L * 0.98, H * 0.35);
      p.lineTo(-L * 0.34, H * 0.4);
      p.closePath();
      vol(c, p, ss.col, L * 0.2, -H * 0.2, L * 0.6, { gloss: 0.6 });
      fillP(c, rrect(-L * 0.36, H * 0.3, L * 1.36, H * 0.32, 2), ss.sole ?? '#221818');
      break;
    }
    case 'talon': {
      const q = new Path2D();
      for (let i = 0; i < 3; i++) {
        const a = -0.6 + i * 0.6;
        q.moveTo(0, 0);
        q.quadraticCurveTo(sin(a + 1.3) * L * 0.5, cos(a + 1.3) * L * 0.3, sin(a + 1.4) * L * 0.75, cos(a + 1.3) * L * 0.25 + 3);
      }
      strokeP(c, q, INK, 7.5);
      strokeP(c, q, ss.col, 5);
      for (let i = 0; i < 3; i++) {
        const a = -0.6 + i * 0.6;
        const tx = sin(a + 1.4) * L * 0.75;
        const ty = cos(a + 1.3) * L * 0.25 + 3;
        fillP(c, polyline([tx - 2, ty - 2, tx + 5, ty + 2, tx - 1, ty + 3], true), '#2a2420');
      }
      break;
    }
    case 'paw': {
      const p = new Path2D();
      p.moveTo(-L * 0.3, -L * 0.25);
      p.quadraticCurveTo(L * 0.2, -L * 0.35, L * 0.6, -L * 0.1);
      p.quadraticCurveTo(L * 0.95, L * 0.05, L * 0.85, L * 0.3);
      p.lineTo(-L * 0.35, L * 0.3);
      p.quadraticCurveTo(-L * 0.45, 0, -L * 0.3, -L * 0.25);
      vol(c, p, ss.col, L * 0.2, 0, L * 0.55, {});
      if (LOD > 0) {
        const q = new Path2D();
        q.moveTo(L * 0.45, L * 0.3);
        q.lineTo(L * 0.42, L * 0.12);
        q.moveTo(L * 0.65, L * 0.3);
        q.lineTo(L * 0.63, L * 0.1);
        strokeP(c, q, INK, 1.3);
      }
      break;
    }
  }
  c.restore();
}

// ---------------------------------------------------------------------------
// Character definitions
// ---------------------------------------------------------------------------

interface DC {
  c: C;
  r: Rig;
  t: number;
  outfit: string;
  e: Expr;
  blink: number;
  opts: CharacterDrawOpts;
  pose: Pose;
}

interface Humanoid {
  kind: 'hero' | 'boss';
  h: number;
  /** bounding width at scale 1 */
  w: number;
  B: Body;
  ink: string;
  outfit: string;
  arm: (d: DC) => ArmStyle;
  leg: (d: DC) => LegStyle;
  shoe: ShoeStyle;
  /** behind everything (tail, cape, wings back) */
  back?: (d: DC) => void;
  torso: (d: DC) => void;
  head: (d: DC) => void;
  /** in front of everything (props in hand) */
  front?: (d: DC) => void;
  /** portrait framing: dy = offset of the frame centre below the head centre (head radii) */
  portrait: { dy: number; zoom: number };
  /** height of the dizzy ring above the head centre (head radii) */
  crown: number;
  /** carry pose: y (scale 1, negative) of the top of the raised hands */
  carryTop: number;
  handR: number;
}

/** transform into torso space (origin hip, -y up the torso) */
function inTorso(d: DC, fn: () => void): void {
  const { c, r } = d;
  c.save();
  c.translate(r.hip.x, r.hip.y);
  c.rotate(r.lean);
  c.scale(1, r.sq);
  fn();
  c.restore();
}
function inHead(d: DC, fn: () => void): void {
  const { c, r } = d;
  c.save();
  c.translate(r.head.x, r.head.y);
  c.rotate(r.headRot);
  fn();
  c.restore();
}

// ----- Rocco the Raccoon ----------------------------------------------------

const ROCCO = {
  fur: '#8d93a4',
  furD: '#5f6475',
  light: '#f1ede6',
  mask: '#2c2a36',
  pink: '#f2a2ad',
  hoodie: '#ff7b29',
  cap: '#e8343f',
  jeans: '#3d5a9a',
};

/** big bushy ringed tail; (x,y) root, grows backwards and up */
function ringTail(d: DC, x: number, y: number, len: number, rw: number, swing: number, col: string, ring: string, curl = 1): void {
  const { c, t } = d;
  const n = 9;
  const pts: Pt[] = [P(x, y)];
  const rad: number[] = [];
  for (let i = 1; i <= n; i++) {
    const k = i / n;
    const wav = sin(t * 3 - k * 2.5) * 0.12 * k + swing * 0.35 * k;
    const a = 0.25 + k * 1.25 * curl + wav;
    const prev = pts[i - 1];
    const seg = len / n;
    pts.push(P(prev.x - cos(a) * seg, prev.y - sin(a) * seg));
  }
  for (let i = 0; i <= n; i++) {
    const k = i / n;
    rad.push(rw * (0.5 + sin(min(1, k * 1.1) * PI * 0.85) * 0.7) * (k > 0.8 ? 1 - (k - 0.8) * 2.2 : 1));
  }
  const Ls: number[] = [];
  const Rs: number[] = [];
  for (let i = 0; i <= n; i++) {
    const j = i < n ? i : i - 1;
    const a = Math.atan2(pts[j + 1].y - pts[j].y, pts[j + 1].x - pts[j].x);
    const fl = LOD > 1 ? 1 + sin(i * 2.7) * 0.06 : 1;
    Ls.push(pts[i].x + cos(a - PI / 2) * rad[i] * fl, pts[i].y + sin(a - PI / 2) * rad[i] * fl);
    Rs.push(pts[i].x + cos(a + PI / 2) * rad[i] / fl, pts[i].y + sin(a + PI / 2) * rad[i] / fl);
  }
  const ring2: number[] = [...Ls];
  const tipA = Math.atan2(pts[n].y - pts[n - 1].y, pts[n].x - pts[n - 1].x);
  ring2.push(pts[n].x + cos(tipA) * rad[n] * 1.6, pts[n].y + sin(tipA) * rad[n] * 1.6);
  for (let i = n; i >= 0; i--) ring2.push(Rs[i * 2], Rs[i * 2 + 1]);
  const body = spline(ring2, true, 1);
  const mid = pts[n >> 1];
  vol(c, body, col, mid.x, mid.y, len * 0.5, { hl: 0.5, off: 0.4, lw: 0 });
  c.save();
  c.clip(body);
  for (let i = 2; i <= n + 1; i += 2) {
    const j = min(i, n);
    const a = Math.atan2(pts[j].y - pts[j - 1].y, pts[j].x - pts[j - 1].x);
    const w = rw * 2.4;
    const cx = pts[j].x + (i > n ? cos(a) * 8 : 0);
    const cy = pts[j].y + (i > n ? sin(a) * 8 : 0);
    const nx = cos(a + PI / 2);
    const ny = sin(a + PI / 2);
    const tx = cos(a);
    const ty = sin(a);
    const bw = (len / n) * 0.55;
    const p = new Path2D();
    p.moveTo(cx + nx * w - tx * bw, cy + ny * w - ty * bw);
    p.quadraticCurveTo(cx - tx * bw * 0.2, cy - ty * bw * 0.2, cx - nx * w - tx * bw, cy - ny * w - ty * bw);
    p.lineTo(cx - nx * w + tx * bw, cy - ny * w + ty * bw);
    p.quadraticCurveTo(cx + tx * bw * 1.8, cy + ty * bw * 1.8, cx + nx * w + tx * bw, cy + ny * w + ty * bw);
    p.closePath();
    vol(c, p, ring, cx, cy, w * 0.6, { lw: 0, hl: 0.25, off: 0.4 });
  }
  if (LOD > 1) {
    const fur = new Path2D();
    for (let i = 1; i < n; i++) {
      const a = Math.atan2(pts[i + 1].y - pts[i].y, pts[i + 1].x - pts[i].x);
      for (let j = -1; j <= 1; j += 2) {
        const bx = pts[i].x + cos(a + (j * PI) / 2) * rad[i] * 0.7;
        const by = pts[i].y + sin(a + (j * PI) / 2) * rad[i] * 0.7;
        fur.moveTo(bx, by);
        fur.quadraticCurveTo(bx + cos(a) * 4, by + sin(a) * 4 + 1, bx + cos(a) * 7 - j * 1.5, by + sin(a) * 7);
      }
    }
    strokeP(c, fur, rgba('#14101c', 0.3), 1.2);
  }
  c.restore();
  c.lineWidth = LW;
  c.strokeStyle = F(INK);
  c.stroke(body);
}

const rocco: Humanoid = {
  kind: 'hero',
  h: 196,
  w: 120,
  B: { hipH: 50, thigh: 26, shin: 26, torso: 44, shW: 28, hipW: 11, upper: 24, fore: 22, neck: 2, headR: 40 },
  ink: '#241a26',
  outfit: ROCCO.hoodie,
  handR: 7.5,
  carryTop: -186,
  arm: (d) => ({ w: 12.5, fur: ROCCO.fur, sleeve: d.outfit, sleeveLen: 0.92, cuff: dk(d.outfit, 0.12), hand: { col: '#3a3744', r: 7.5, pad: '#57525f' } }),
  leg: () => ({ w: 14.5, fur: ROCCO.fur, pants: ROCCO.jeans, pantsLen: 1, cuff: '#5876b8' }),
  shoe: { kind: 'sneaker', col: '#e3343f', col2: '#ffffff', sole: '#f2efe6', len: 30 },
  back: (d) => {
    const { r } = d;
    ringTail(d, r.hip.x - 8, r.hip.y + 4, 84, 12, r.tail + r.lag.x * 0.04, ROCCO.fur, ROCCO.mask);
  },
  torso: (d) => {
    const { c, r, t } = d;
    inTorso(d, () => {
      const o = d.outfit;
      const H = rocco.B.torso;
      const p = spline([0, -H - 3, 25, -H + 1, 29, -H * 0.55, 25, -8, 27, 6, 0, 10, -27, 6, -25, -8, -29, -H * 0.55, -25, -H + 1]);
      vol(c, p, o, 0, -H * 0.45, 32);
      const hem = new Path2D();
      hem.moveTo(-27, 0);
      hem.quadraticCurveTo(0, 4, 27, 0);
      hem.lineTo(27, 6);
      hem.quadraticCurveTo(0, 11, -27, 6);
      hem.closePath();
      vol(c, hem, dk(o, 0.12), 0, 4, 24, { lw: 0.8, hl: 0.3 });
      if (LOD > 0) {
        const pk = new Path2D();
        pk.moveTo(-14, -2);
        pk.lineTo(-11, -16);
        pk.quadraticCurveTo(0, -19, 11, -16);
        pk.lineTo(14, -2);
        pk.closePath();
        vol(c, pk, lt(o, 0.05), 0, -9, 14, { lw: 0.7, hl: 0.3, sh: 0.5 });
        if (LOD > 1) {
          const lx = 5;
          const ly = -30;
          fillP(c, ell(lx, ly + 3, 7, 3.2), '#fff4dc');
          strokeP(c, polyline([lx, ly + 2, lx + 2, ly - 6]), '#fff4dc', 2.2);
          fillP(c, ell(lx + 2.3, ly - 7, 2.8, 2.8), '#ffe14a');
          c.lineWidth = 1;
          c.strokeStyle = F(dk(o, 0.4));
          c.stroke(ell(lx + 2.3, ly - 7, 2.8, 2.8));
          c.save();
          c.setLineDash([2, 2]);
          strokeP(c, polyline([-11.5, -4, -9, -14.5, 0, -17, 9, -14.5, 11.5, -4]), rgba(lt(o, 0.5), 0.8), 0.9);
          c.restore();
        }
        const f = new Path2D();
        f.moveTo(-20, -14);
        f.quadraticCurveTo(-16, -10, -17, -5);
        f.moveTo(19, -18);
        f.quadraticCurveTo(16, -13, 17, -7);
        strokeP(c, f, rgba(dk(o, 0.5), 0.5), 1.2);
      }
      const hood = spline([-24, -H + 2, -16, -H - 8, 0, -H - 10, 14, -H - 8, 20, -H, 8, -H + 4, -10, -H + 4]);
      vol(c, hood, dk(o, 0.05), -2, -H - 3, 22, { hl: 0.6 });
      fillP(c, ell(2, -H - 2, 12, 4.5), dk(o, 0.4));
      if (LOD > 0) {
        const sw = sin(t * 3) * 1.5 + r.lag.x * 0.4;
        for (const sx of [-5, 7]) {
          const s = new Path2D();
          s.moveTo(sx, -H + 1);
          s.quadraticCurveTo(sx + sw * 0.5, -H + 9, sx + sw, -H + 16);
          strokeP(c, s, '#fff0dc', 2);
          fillP(c, rrect(sx + sw - 1.5, -H + 15, 3, 4, 1), '#c9c2b5');
        }
      }
    });
  },
  head: (d) => {
    const { c, e, r, t } = d;
    inHead(d, () => {
      const R = 40;
      const fx = 7;
      const lagA = clamp(r.lag.x * 0.02, -0.3, 0.3);
      const ear = (x: number, y: number, rot: number, s: number): void => {
        c.save();
        c.translate(x, y);
        c.rotate(rot + lagA + sin(t * 1.7 + x) * 0.03);
        c.scale(s, s);
        const p = spline([-12, 4, -11, -10, -4, -22, 3, -23, 11, -9, 12, 4]);
        vol(c, p, ROCCO.fur, 0, -8, 15, { lw: 0 });
        c.save();
        c.clip(p);
        fillP(c, ell(0, -24, 16, 11), ROCCO.mask);
        c.restore();
        const ip = spline([-7, 3, -6, -8, -1, -15, 3, -15, 7, -7, 7, 3]);
        vol(c, ip, ROCCO.pink, 0, -6, 9, { lw: 0, hl: 0.5 });
        if (LOD > 1) {
          strokeP(c, polyline([-3, 2, -2, -8, 0, -12]), rgba('#ffffff', 0.7), 1.2);
          strokeP(c, polyline([2, 2, 2, -7]), rgba('#ffffff', 0.6), 1.2);
        }
        c.lineWidth = LW;
        c.strokeStyle = F(INK);
        c.stroke(p);
        c.restore();
      };
      ear(-24, -26, -0.38, 0.95);
      const head = new Path2D();
      head.moveTo(0, -R);
      head.bezierCurveTo(26, -R, 40, -22, 40, -2);
      head.lineTo(47, 8);
      head.lineTo(38, 10);
      head.lineTo(42, 19);
      head.quadraticCurveTo(26, 34, 2, 34);
      head.quadraticCurveTo(-24, 34, -38, 20);
      head.lineTo(-45, 14);
      head.lineTo(-38, 9);
      head.lineTo(-44, 2);
      head.lineTo(-38, -4);
      head.bezierCurveTo(-38, -26, -24, -R, 0, -R);
      head.closePath();
      vol(c, head, ROCCO.fur, -2, -4, R, { lw: 0 });
      furStrokes(c, head, 0, -14, 34, 18, ROCCO.furD, 26, 11, 5, 0.4, -PI / 2);
      c.save();
      c.clip(head);
      if (LOD > 0) fillP(c, spline([fx - 4, -R - 2, fx + 5, -R - 2, fx + 3, -14, fx, -10, fx - 3, -14], true), dk(ROCCO.fur, 0.3));
      const wf = new Path2D();
      wf.moveTo(-46, 6);
      wf.quadraticCurveTo(-30, -8, -12, -6);
      wf.quadraticCurveTo(fx, 6, fx + 28, -6);
      wf.quadraticCurveTo(44, -4, 50, 8);
      wf.lineTo(50, 40);
      wf.lineTo(-50, 40);
      wf.closePath();
      vol(c, wf, ROCCO.light, fx, 14, 30, { lw: 0, hl: 0.5 });
      c.restore();
      c.lineWidth = LW;
      c.strokeStyle = F(INK);
      c.stroke(head);
      fillP(c, ell(fx - 15, -17, 10, 5.5, -0.08), ROCCO.light);
      fillP(c, ell(fx + 16, -17, 9, 5.5, 0.08), ROCCO.light);
      const mk = new Path2D();
      mk.moveTo(-37, -6);
      mk.quadraticCurveTo(-30, -14, -16, -12);
      mk.quadraticCurveTo(fx, -8, fx + 30, -13);
      mk.quadraticCurveTo(43, -12, 45, -2);
      mk.quadraticCurveTo(38, 8, fx + 26, 10);
      mk.quadraticCurveTo(fx + 14, 12, fx + 6, 4);
      mk.quadraticCurveTo(fx - 2, 0, fx - 6, 4);
      mk.quadraticCurveTo(fx - 16, 14, -26, 8);
      mk.quadraticCurveTo(-34, 4, -37, -6);
      mk.closePath();
      vol(c, mk, ROCCO.mask, fx, -2, 30, { lw: 0, hl: 0.4, sh: 0.4 });
      const es: EyeStyle = { iris: '#5fb04a', lid: ROCCO.mask, line: '#f4efe6' };
      drawEye(c, fx - 14, -2, 9.5, 11, e, es, -1, d.blink, t);
      drawEye(c, fx + 15, -2, 10.5, 12, e, es, 1, d.blink, t);
      drawBrow(c, fx - 15, -18, 14, e, -1, ROCCO.mask, 4.5, false);
      drawBrow(c, fx + 16, -19, 14, e, 1, ROCCO.mask, 4.5, true);
      const mz = spline([fx - 10, 12, fx + 2, 6, fx + 22, 6, fx + 30, 13, fx + 24, 24, fx + 6, 27, fx - 8, 22]);
      vol(c, mz, ROCCO.light, fx + 8, 15, 18, { lw: 0.8, hl: 0.7 });
      const nose = spline([fx + 13, 8, fx + 22, 7, fx + 25, 11, fx + 19, 16, fx + 13, 13]);
      vol(c, nose, '#1d1a22', fx + 19, 11, 7, { lw: 0.6, gloss: 1 });
      if (LOD > 0) strokeP(c, polyline([fx + 18, 16, fx + 17, 19]), INK, 1.4);
      drawMouth(c, fx + 15, 21, 17, e, { kind: 'cat' });
      blush(c, fx - 22, 14, 7, e.blush);
      blush(c, fx + 32, 14, 6, e.blush);
      if (LOD > 1) {
        const wk = new Path2D();
        wk.moveTo(fx + 28, 15);
        wk.quadraticCurveTo(fx + 38, 12, fx + 46, 13);
        wk.moveTo(fx + 28, 18);
        wk.quadraticCurveTo(fx + 38, 18, fx + 45, 21);
        wk.moveTo(fx - 8, 15);
        wk.quadraticCurveTo(fx - 18, 13, fx - 26, 14);
        strokeP(c, wk, rgba('#ffffff', 0.85), 1);
        fillP(c, ell(fx + 24, 18, 0.9, 0.9), '#555555');
        fillP(c, ell(fx + 27, 20, 0.9, 0.9), '#555555');
      }
      const cap = new Path2D();
      cap.moveTo(-37, -10);
      cap.bezierCurveTo(-40, -36, -18, -50, 4, -49);
      cap.bezierCurveTo(26, -48, 38, -32, 36, -16);
      cap.quadraticCurveTo(10, -26, -37, -10);
      cap.closePath();
      vol(c, cap, ROCCO.cap, 0, -32, 36, { gloss: 0.2 });
      if (LOD > 0) {
        const sm = new Path2D();
        sm.moveTo(4, -49);
        sm.quadraticCurveTo(-4, -34, -12, -18);
        sm.moveTo(4, -49);
        sm.quadraticCurveTo(18, -36, 20, -22);
        strokeP(c, sm, rgba(dk(ROCCO.cap, 0.5), 0.7), 1.2);
        vol(c, ell(4, -49, 4, 2.6), ROCCO.cap, 4, -49, 4, { lw: 0.7 });
        const gap = new Path2D();
        gap.moveTo(14, -24);
        gap.quadraticCurveTo(22, -34, 30, -22);
        gap.closePath();
        fillP(c, gap, '#5a2025');
        const tuft = polyline([17, -24, 19, -33, 22, -26, 25, -34, 27, -23]);
        fillP(c, tuft, ROCCO.fur);
        strokeP(c, tuft, INK, 1.3);
        const strap = new Path2D();
        strap.moveTo(14, -24);
        strap.quadraticCurveTo(22, -28, 30, -22);
        strokeP(c, strap, '#8e1d26', 2.4);
        const band = new Path2D();
        band.moveTo(-37, -10);
        band.quadraticCurveTo(10, -26, 36, -16);
        strokeP(c, band, dk(ROCCO.cap, 0.35), 3);
      }
      const brim = new Path2D();
      brim.moveTo(-26, -21);
      brim.quadraticCurveTo(-50, -20, -63, -9);
      brim.quadraticCurveTo(-58, -4, -46, -6);
      brim.quadraticCurveTo(-36, -9, -30, -6);
      brim.closePath();
      vol(c, brim, dk(ROCCO.cap, 0.08), -44, -12, 18, { gloss: 0.3 });
      if (LOD > 1) {
        c.save();
        c.setLineDash([2.5, 2]);
        strokeP(c, polyline([-31, -14, -44, -14, -56, -9]), rgba('#ffd2d2', 0.7), 0.9);
        c.restore();
      }
      ear(27, -28, 0.42, 1);
    });
  },
  portrait: { dy: 0.25, zoom: 0.92 },
  crown: 1.35,
};

// ----- shared bits for the other heroes ------------------------------------

/** a flipper / wing drawn along the arm (no elbow), used by Pip and Hootsworth */
function flipper(c: C, sh: Pt, wr: Pt, w: number, col: string, edge: string): void {
  const a = Math.atan2(wr.y - sh.y, wr.x - sh.x);
  const L = Math.hypot(wr.x - sh.x, wr.y - sh.y) + w * 0.6;
  c.save();
  c.translate(sh.x, sh.y);
  c.rotate(a);
  const p = new Path2D();
  p.moveTo(-w * 0.2, -w * 0.55);
  p.bezierCurveTo(L * 0.35, -w * 0.75, L * 0.85, -w * 0.35, L, 0);
  p.bezierCurveTo(L * 0.8, w * 0.45, L * 0.3, w * 0.7, -w * 0.2, w * 0.5);
  p.quadraticCurveTo(-w * 0.6, 0, -w * 0.2, -w * 0.55);
  vol(c, p, col, L * 0.4, 0, L * 0.5, { hl: 0.6 });
  if (LOD > 0) {
    const q = new Path2D();
    q.moveTo(L * 0.1, w * 0.45);
    q.bezierCurveTo(L * 0.4, w * 0.5, L * 0.8, w * 0.3, L * 0.97, w * 0.05);
    strokeP(c, q, edge, 2.2);
  }
  c.restore();
}

// ----- Pip the Penguin -------------------------------------------------------

const PIP = { black: '#2a2d3c', white: '#f7f5f0', beak: '#ffab2e', feet: '#ff9a2a', vest: '#8a2342', bow: '#e8324a', gold: '#f3c446' };

function beak(c: C, x: number, y: number, L: number, H: number, e: Expr): void {
  const open = clamp(e.open, 0, 1);
  const ang = open * 0.55;
  // lower beak (hinged at the back)
  c.save();
  c.translate(x, y + H * 0.15);
  c.rotate(ang);
  const lo = new Path2D();
  lo.moveTo(-L * 0.1, -H * 0.05);
  lo.quadraticCurveTo(L * 0.5, -H * 0.02 - e.smile * H * 0.15, L * 0.82, 0);
  lo.quadraticCurveTo(L * 0.5, H * 0.45, -L * 0.05, H * 0.4);
  lo.closePath();
  vol(c, lo, dk(PIP.beak, 0.08), L * 0.4, H * 0.2, L * 0.45, { hl: 0.5 });
  c.restore();
  if (open > 0.08) {
    const m = new Path2D();
    m.moveTo(x - L * 0.08, y + H * 0.1);
    m.lineTo(x + L * 0.8, y + H * 0.15);
    m.lineTo(x + cos(ang) * L * 0.8, y + H * 0.15 + sin(ang) * L * 0.8);
    m.closePath();
    fillP(c, m, '#6a1626');
    fillP(c, ell(x + L * 0.35, y + H * 0.3 + open * H * 0.4, L * 0.22, H * 0.15, ang * 0.6), '#ff7088');
  }
  const up = new Path2D();
  up.moveTo(x - L * 0.12, y - H * 0.42);
  up.bezierCurveTo(x + L * 0.35, y - H * 0.55, x + L * 0.85, y - H * 0.2, x + L, y + H * 0.12);
  up.quadraticCurveTo(x + L * 0.55, y + H * 0.28 - e.smile * H * 0.15, x - L * 0.1, y + H * 0.2);
  up.closePath();
  vol(c, up, PIP.beak, x + L * 0.4, y - H * 0.1, L * 0.5, { gloss: 0.4 });
  if (LOD > 0) {
    fillP(c, ell(x + L * 0.3, y - H * 0.18, L * 0.05, H * 0.05, -0.3), dk(PIP.beak, 0.5));
    // smile crease
    const q = new Path2D();
    q.moveTo(x - L * 0.1, y + H * 0.2);
    q.quadraticCurveTo(x - L * 0.22, y + H * 0.1 - e.smile * H * 0.3, x - L * 0.18, y - H * 0.05 - e.smile * H * 0.3);
    strokeP(c, q, INK, 1.5);
  }
}

const pip: Humanoid = {
  kind: 'hero',
  h: 176,
  w: 120,
  B: { hipH: 22, thigh: 12, shin: 12, torso: 60, shW: 40, hipW: 13, upper: 16, fore: 16, neck: -2, headR: 38 },
  ink: '#1d1b29',
  outfit: PIP.vest,
  handR: 4,
  carryTop: -172,
  arm: () => ({ w: 13, fur: PIP.black, hand: { col: PIP.black, r: 6 }, flipper: '#4a4e66' }),
  leg: () => ({ w: 9, fur: PIP.feet }),
  shoe: { kind: 'webbed', col: PIP.feet, len: 30 },
  back: (d) => {
    const { c, r, t } = d;
    inTorso(d, () => {
      const sw = r.tail * 4 + sin(t * 3) * 1.5;
      const p = new Path2D();
      p.moveTo(-22, 2);
      p.quadraticCurveTo(-36 + sw, 10, -40 + sw, 20);
      p.quadraticCurveTo(-26, 18, -14, 8);
      p.closePath();
      vol(c, p, PIP.black, -28, 12, 12);
    });
  },
  torso: (d) => {
    const { c, t, r } = d;
    inTorso(d, () => {
      const o = d.outfit;
      const body = spline([0, -70, 26, -60, 38, -30, 36, -2, 22, 14, 0, 18, -22, 14, -36, -2, -38, -30, -26, -60]);
      vol(c, body, PIP.black, 0, -28, 46, { hl: 0.7 });
      // white belly (front)
      c.save();
      c.clip(body);
      const belly = spline([8, -62, 30, -40, 32, -6, 18, 14, 0, 16, -16, 6, -18, -30, -10, -56]);
      vol(c, belly, PIP.white, 8, -22, 34, { lw: 0, hl: 0.5 });
      c.restore();
      // waistcoat
      const vest = new Path2D();
      vest.moveTo(-17, -46);
      vest.lineTo(4, -12);
      vest.lineTo(25, -46);
      vest.quadraticCurveTo(33, -30, 31, -8);
      vest.quadraticCurveTo(26, 4, 16, 6);
      vest.lineTo(4, 2);
      vest.lineTo(-8, 6);
      vest.quadraticCurveTo(-20, 2, -21, -12);
      vest.quadraticCurveTo(-22, -32, -17, -46);
      vest.closePath();
      vol(c, vest, o, 6, -20, 30, { gloss: 0.15 });
      if (LOD > 0) {
        // lapels / pocket / buttons / watch chain
        strokeP(c, polyline([-15, -44, 3, -14]), lt(o, 0.3), 1.6);
        strokeP(c, polyline([23, -44, 5, -14]), dk(o, 0.4), 1.6);
        for (let i = 0; i < 3; i++) {
          const by = -10 + i * 7;
          const bx = 4 + (i === 2 ? 0 : 0);
          vol(c, ell(bx, by - 2, 2.4, 2.4), PIP.gold, bx, by - 2, 2.4, { lw: 0.5, gloss: 1 });
        }
        if (LOD > 1) {
          strokeP(c, polyline([16, -18, 26, -18]), dk(o, 0.45), 1.5);
          const chain = new Path2D();
          chain.moveTo(4, -9);
          chain.quadraticCurveTo(12, -2 + sin(t * 2) * 1.2, 21, -17);
          c.save();
          c.setLineDash([2, 1.5]);
          strokeP(c, chain, PIP.gold, 1.6);
          c.restore();
          const wx = 22;
          const wy = -19;
          vol(c, ell(wx, wy, 4.5, 4.5), PIP.gold, wx, wy, 4.5, { lw: 0.6, gloss: 1 });
          fillP(c, ell(wx, wy, 3, 3), '#fffbe8');
          strokeP(c, polyline([wx, wy, wx, wy - 2.2, wx, wy, wx + 1.6, wy + 0.8]), '#333333', 0.8);
          c.save();
          c.setLineDash([1.6, 1.6]);
          strokeP(c, vest, rgba(lt(o, 0.5), 0.55), 0.8);
          c.restore();
        }
      }
      // shirt collar + bow tie
      const col = new Path2D();
      col.moveTo(-8, -52);
      col.lineTo(4, -44);
      col.lineTo(16, -53);
      col.lineTo(14, -47);
      col.lineTo(4, -40);
      col.lineTo(-6, -47);
      col.closePath();
      vol(c, col, '#ffffff', 4, -47, 12, { lw: 0.8 });
      const bw = 1 + sin(t * 2.6) * 0.04 + r.lag.x * 0.01;
      const bow = new Path2D();
      bow.moveTo(4, -46);
      bow.quadraticCurveTo(-6, -54 * bw, -10, -46);
      bow.quadraticCurveTo(-7, -39, 4, -45);
      bow.quadraticCurveTo(15, -39, 18, -46);
      bow.quadraticCurveTo(14, -54 * bw, 4, -46);
      bow.closePath();
      vol(c, bow, PIP.bow, 4, -46, 12, { gloss: 0.3 });
      vol(c, rrect(1.5, -49, 5, 6, 2), dk(PIP.bow, 0.15), 4, -46, 3, { lw: 0.7 });
      if (LOD > 1) {
        // little polka dots on the bow tie
        for (const [dx, dy] of [[-5, -47], [12, -47], [-3, -43], [10, -43]]) fillP(c, ell(dx, dy, 1, 1), '#ffd2d8');
      }
    });
  },
  head: (d) => {
    const { c, e, t, r } = d;
    inHead(d, () => {
      const R = 38;
      const fx = 7;
      const hd = spline([0, -R, 27, -31, 38, -4, 32, 22, 8, 34, -18, 30, -36, 12, -36, -16, -24, -33]);
      vol(c, hd, PIP.black, 0, -4, R, { hl: 0.8 });
      // slicked hair curl on top
      const sw = sin(t * 2.2) * 0.08 + clamp(r.lag.x * 0.02, -0.3, 0.3);
      c.save();
      c.translate(4, -R + 2);
      c.rotate(sw);
      const curl = new Path2D();
      curl.moveTo(-6, 2);
      curl.bezierCurveTo(-10, -12, 10, -18, 10, -8);
      curl.bezierCurveTo(10, -2, 2, -2, 3, -7);
      curl.bezierCurveTo(4, -10, -2, -6, 4, 2);
      curl.closePath();
      vol(c, curl, PIP.black, 2, -6, 10, { gloss: 0.4 });
      c.restore();
      // white face mask
      const face = new Path2D();
      face.moveTo(fx - 30, -6);
      face.bezierCurveTo(fx - 32, -26, fx - 12, -28, fx, -16);
      face.bezierCurveTo(fx + 12, -28, fx + 34, -24, fx + 32, -4);
      face.bezierCurveTo(fx + 31, 16, fx + 16, 28, fx, 28);
      face.bezierCurveTo(fx - 18, 28, fx - 29, 14, fx - 30, -6);
      face.closePath();
      c.save();
      c.clip(hd);
      vol(c, face, PIP.white, fx, 2, 30, { lw: 0, hl: 0.6 });
      c.restore();
      if (LOD > 0) {
        c.save();
        c.clip(hd);
        strokeP(c, face, rgba(dk(PIP.white, 0.35), 0.6), 1.4);
        c.restore();
      }
      const es: EyeStyle = { iris: '#3b8fe0', lid: PIP.white, lash: 0 };
      drawEye(c, fx - 12, -6, 9, 11, e, es, -1, d.blink, t);
      drawEye(c, fx + 15, -6, 10, 12, e, es, 1, d.blink, t);
      drawBrow(c, fx - 12, -22, 13, e, -1, PIP.black, 4, false);
      drawBrow(c, fx + 16, -23, 13, e, 1, PIP.black, 4, true);
      blush(c, fx - 20, 12, 7, max(e.blush, 0.35));
      blush(c, fx + 27, 12, 6, max(e.blush, 0.35));
      beak(c, fx + 10, 12, 26, 14, e);
      c.lineWidth = LW;
      c.strokeStyle = F(INK);
      c.stroke(hd);
    });
  },
  portrait: { dy: 0.5, zoom: 1.0 },
  crown: 1.25,
};

// ----- Hedda the Hedgehog ---------------------------------------------------

const HEDDA = { quill: '#7a4e34', tip: '#ff4fa3', face: '#f3d7b3', fur: '#c89a6c', jacket: '#2f2a3d', top: '#ff4fa3', skirt: '#d8324a', tights: '#3a2f48' };

/** spiky quill mass: n spikes along an arc of an ellipse */
function quills(c: C, cx: number, cy: number, rx: number, ry: number, a0: number, a1: number, n: number, len: number, seed: number, sway: number): void {
  const p = new Path2D();
  const tips: Pt[] = [];
  p.moveTo(cx, cy);
  for (let i = 0; i <= n; i++) {
    const k = i / n;
    const a = lerp(a0, a1, k);
    const b = P(cx + cos(a) * rx, cy + sin(a) * ry);
    const l = len * (0.75 + rnd(seed + i) * 0.5) * (0.6 + sin(k * PI) * 0.5);
    const ta = a + 0.35 + sway * 0.15 * k;
    const tip = P(b.x + cos(ta) * l, b.y + sin(ta) * l);
    tips.push(tip);
    const bn = P(cx + cos(a + (a1 - a0) / n * 0.5) * rx, cy + sin(a + (a1 - a0) / n * 0.5) * ry);
    if (i === 0) p.lineTo(b.x, b.y);
    p.quadraticCurveTo((b.x + tip.x) / 2 + cos(ta + PI / 2) * 2, (b.y + tip.y) / 2 + sin(ta + PI / 2) * 2, tip.x, tip.y);
    if (i < n) p.quadraticCurveTo((tip.x + bn.x) / 2, (tip.y + bn.y) / 2, bn.x, bn.y);
  }
  p.closePath();
  vol(c, p, HEDDA.quill, cx, cy, rx + len * 0.5, { hl: 0.5, off: 0.6 });
  if (LOD > 0) {
    // dyed pink tips
    c.save();
    c.clip(p);
    const q = new Path2D();
    for (const tp of tips) {
      q.moveTo(tp.x + 7, tp.y);
      q.arc(tp.x, tp.y, 7.5, 0, TAU);
    }
    fillP(c, q, HEDDA.tip);
    if (LOD > 1) {
      const st = new Path2D();
      for (let i = 0; i < tips.length; i++) {
        const k = i / n;
        const a = lerp(a0, a1, k);
        const b = P(cx + cos(a) * rx * 0.85, cy + sin(a) * ry * 0.85);
        st.moveTo(b.x, b.y);
        st.lineTo(lerp(b.x, tips[i].x, 0.7), lerp(b.y, tips[i].y, 0.7));
      }
      strokeP(c, st, rgba('#f0c9a0', 0.45), 1.2);
    }
    c.restore();
    c.lineWidth = LW;
    c.strokeStyle = F(INK);
    c.stroke(p);
  }
}

const hedda: Humanoid = {
  kind: 'hero',
  h: 192,
  w: 120,
  B: { hipH: 56, thigh: 28, shin: 26, torso: 40, shW: 26, hipW: 10, upper: 22, fore: 21, neck: 2, headR: 36 },
  ink: '#241826',
  outfit: HEDDA.jacket,
  handR: 7,
  carryTop: -184,
  arm: (d) => ({ w: 10.5, fur: HEDDA.fur, sleeve: d.outfit, sleeveLen: 0.9, cuff: dk(d.outfit, 0.25), hand: { col: '#2a2430', r: 7 } }),
  leg: () => ({ w: 12, fur: HEDDA.tights }),
  shoe: { kind: 'skate', col: '#f6f1f7', col2: '#38e3c8', sole: '#d9d2e2', len: 30 },
  back: (d) => {
    const { c, r } = d;
    inTorso(d, () => {
      quills(c, -8, -22, 18, 24, PI * 0.6, PI * 1.4, 6, 18, 3, -r.lag.x * 0.05);
    });
  },
  torso: (d) => {
    const { c, t, r } = d;
    inTorso(d, () => {
      const o = d.outfit;
      const H = hedda.B.torso;
      // plaid skirt
      const sw = sin(t * 4) * 1.5 + r.lag.x * 0.3;
      const sk = new Path2D();
      sk.moveTo(-20, -6);
      sk.lineTo(20, -6);
      sk.lineTo(27 + sw, 14);
      for (let i = 0; i <= 6; i++) sk.lineTo(27 + sw - i * 9 + sw * 0.0, 14 + (i % 2) * 3);
      sk.lineTo(-27 + sw, 14);
      sk.closePath();
      vol(c, sk, HEDDA.skirt, 0, 4, 26);
      if (LOD > 0) {
        c.save();
        c.clip(sk);
        const pl = new Path2D();
        for (let i = -3; i <= 3; i++) {
          pl.moveTo(i * 8, -6);
          pl.lineTo(i * 9.5 + sw, 16);
        }
        pl.moveTo(-30, 2);
        pl.lineTo(30, 2);
        pl.moveTo(-30, 9);
        pl.lineTo(30, 9);
        strokeP(c, pl, rgba('#1b1a2a', 0.5), 2);
        const pl2 = new Path2D();
        for (let i = -3; i <= 3; i++) {
          pl2.moveTo(i * 8 + 3, -6);
          pl2.lineTo(i * 9.5 + sw + 3, 16);
        }
        strokeP(c, pl2, rgba('#ffd24a', 0.5), 0.9);
        c.restore();
      }
      // crop top
      const top = spline([-16, -H + 6, 16, -H + 6, 18, -12, 0, -8, -18, -12]);
      vol(c, top, HEDDA.top, 0, -24, 22);
      // belly + belt
      fillP(c, rrect(-15, -12, 30, 8, 3), HEDDA.fur);
      const belt = rrect(-21, -8, 42, 6, 2);
      vol(c, belt, '#1d1a22', 0, -5, 21, { lw: 0.8, gloss: 0.6 });
      if (LOD > 0) {
        vol(c, rrect(-3, -9, 7, 8, 1.5), '#cfd3dc', 0, -5, 4, { lw: 0.6, gloss: 1 });
        for (let i = -3; i <= 3; i++) if (i) fillP(c, ell(i * 5.5, -5, 1.3, 1.3), '#dfe3ea');
      }
      // cropped leather jacket (open front)
      const side = (s: number): void => {
        const j = new Path2D();
        j.moveTo(s * 9, -H - 2);
        j.quadraticCurveTo(s * 24, -H, s * 28, -H + 8);
        j.lineTo(s * 26, -12);
        j.lineTo(s * 11, -14);
        j.lineTo(s * 13, -H + 12);
        j.closePath();
        vol(c, j, o, s * 18, -H * 0.55, 22, { gloss: 0.5 });
        if (LOD > 0) {
          // lapel
          const lp = new Path2D();
          lp.moveTo(s * 9, -H - 2);
          lp.lineTo(s * 16, -H + 4);
          lp.lineTo(s * 13, -H + 12);
          lp.closePath();
          vol(c, lp, lt(o, 0.12), s * 13, -H + 4, 6, { lw: 0.8, gloss: 0.6 });
          // studs on the shoulder
          for (let i = 0; i < 3; i++) {
            const sx = s * (18 + i * 3.5);
            const sy = -H + 2 + i * 1.5;
            vol(c, ell(sx, sy, 1.9, 1.9), '#e6e8ee', sx, sy, 1.9, { lw: 0.4, gloss: 1 });
          }
          if (LOD > 1) {
            strokeP(c, polyline([s * 25, -20, s * 25, -14]), '#d9dbe2', 1.3);
            strokeP(c, polyline([s * 14, -14, s * 26, -14]), rgba(dk(o, 0.5), 0.8), 1);
          }
        }
      };
      side(-1);
      side(1);
      if (LOD > 1) {
        // patch: a pink heart with a lightning bolt
        const hp = new Path2D();
        hp.moveTo(-19, -24);
        hp.bezierCurveTo(-25, -28, -22, -34, -19, -31);
        hp.bezierCurveTo(-16, -34, -13, -28, -19, -24);
        fillP(c, hp, '#ff4fa3');
        strokeP(c, polyline([-18.5, -31, -20, -28, -18, -28, -19.5, -25]), '#ffe14a', 1);
      }
    });
  },
  head: (d) => {
    const { c, e, t, r } = d;
    inHead(d, () => {
      const R = 36;
      const fx = 7;
      const sway = clamp(-r.lag.x * 0.08, -1.2, 1.2) + sin(t * 2) * 0.2;
      // quill hair behind the head
      quills(c, -4, -4, R * 0.95, R * 0.95, PI * 0.8, PI * 1.98, 9, 19, 11, sway);
      // ears
      const ear = (x: number, y: number, s: number): void => {
        const p = ell(x, y, 8 * s, 9 * s, -0.3);
        vol(c, p, HEDDA.face, x, y, 9 * s);
        fillP(c, ell(x + 1, y + 1, 4 * s, 5 * s, -0.3), '#f2a0b2');
        if (LOD > 0) vol(c, ell(x - 1, y + 8 * s, 1.8, 1.8), '#e6e8ee', x - 1, y + 8 * s, 2, { lw: 0.4, gloss: 1 });
      };
      ear(-20, -24, 0.9);
      const hd = spline([2, -R + 2, 28, -24, 36, 2, 30, 24, 8, 32, -16, 28, -32, 12, -32, -14, -18, -30]);
      vol(c, hd, HEDDA.face, 0, -2, R);
      // brown fur cap from the quills onto the forehead
      c.save();
      c.clip(hd);
      const cap = new Path2D();
      cap.moveTo(-40, 12);
      cap.lineTo(-30, -8);
      cap.quadraticCurveTo(-10, -20, fx - 2, -16);
      cap.lineTo(fx + 4, -24);
      cap.lineTo(fx + 10, -17);
      cap.lineTo(fx + 18, -22);
      cap.quadraticCurveTo(30, -18, 40, -10);
      cap.lineTo(40, -50);
      cap.lineTo(-40, -50);
      cap.closePath();
      vol(c, cap, HEDDA.quill, 0, -26, 30, { lw: 0, hl: 0.4 });
      c.restore();
      c.lineWidth = LW;
      c.strokeStyle = F(INK);
      c.stroke(hd);
      // front fringe spikes (with pink tips)
      const fr = new Path2D();
      fr.moveTo(-10, -26);
      fr.quadraticCurveTo(fx + 6, -34, fx + 22, -18 + sway * 2);
      fr.quadraticCurveTo(fx + 12, -22, fx + 8, -14 + sway);
      fr.quadraticCurveTo(fx + 2, -24, -6, -20);
      fr.closePath();
      vol(c, fr, HEDDA.quill, fx, -22, 16);
      if (LOD > 0) fillP(c, ell(fx + 20, -18 + sway * 2, 4, 3, 0.6), HEDDA.tip);
      const es: EyeStyle = { iris: '#9b5cff', lid: HEDDA.face, lash: 3 };
      drawEye(c, fx - 11, -3, 9, 11, e, es, -1, d.blink, t);
      drawEye(c, fx + 15, -3, 10, 12, e, es, 1, d.blink, t);
      if (LOD > 1 && e.eye === 'open') {
        // winged eyeliner
        strokeP(c, polyline([fx + 24, -8, fx + 29, -12]), INK, 2);
        strokeP(c, polyline([fx - 19, -8, fx - 23, -11]), INK, 1.8);
      }
      drawBrow(c, fx - 11, -17, 12, e, -1, HEDDA.quill, 3, false);
      drawBrow(c, fx + 16, -18, 12, e, 1, HEDDA.quill, 3, true);
      // snout
      const sn = spline([fx + 2, 8, fx + 18, 4, fx + 34, 8, fx + 36, 14, fx + 22, 20, fx + 6, 19]);
      vol(c, sn, lt(HEDDA.face, 0.15), fx + 18, 12, 16, { lw: 0.8 });
      vol(c, ell(fx + 34, 9, 5, 4.2), '#2a1d24', fx + 34, 9, 5, { lw: 0.6, gloss: 1 });
      blush(c, fx - 18, 12, 7, max(0.3, e.blush));
      blush(c, fx + 30, 18, 5, max(0.3, e.blush));
      drawMouth(c, fx + 16, 22, 15, e, {});
      // bubble gum (idle only)
      if (d.pose === 'idle' && LOD > 0) {
        const ph = frac(t / 5.5);
        if (ph > 0.55 && ph < 0.86) {
          const k = (ph - 0.55) / 0.3;
          const br = 3 + easeOut(k) * 13;
          const bx = fx + 18 + br * 0.6;
          const by = 24 + br * 0.15;
          const g = c.createRadialGradient(bx - br * 0.3, by - br * 0.3, 1, bx, by, br);
          g.addColorStop(0, F('#ffd0e6'));
          g.addColorStop(1, F('#ff6fb6'));
          c.fillStyle = g;
          c.globalAlpha = 0.92;
          c.beginPath();
          c.arc(bx, by, br, 0, TAU);
          c.fill();
          c.globalAlpha = 1;
          c.lineWidth = 1.5;
          c.strokeStyle = F('#c83b82');
          c.stroke();
          glint(c, bx - br * 0.35, by - br * 0.4, br * 0.25);
        } else if (ph >= 0.86 && ph < 0.92) {
          const p = new Path2D();
          for (let i = 0; i < 4; i++) {
            const a = i * 1.7;
            p.moveTo(fx + 24, 24);
            p.lineTo(fx + 24 + cos(a) * 10, 24 + sin(a) * 8);
          }
          strokeP(c, p, '#ff6fb6', 2);
        }
      }
      ear(24, -26, 1);
    });
  },
  portrait: { dy: 0.4, zoom: 0.95 },
  crown: 1.45,
};

// ----- Olle the Moose ---------------------------------------------------------

const OLLE = { fur: '#8b5a3c', dark: '#5e3b27', snout: '#b88a64', antler: '#ecdcae', sweater: '#2f8c74', knit: '#f3ead2', pants: '#7b6a4c' };

function antler(c: C, x: number, y: number, s: number, rot: number, col: string, flip = 1): void {
  c.save();
  c.translate(x, y);
  c.rotate(rot);
  c.scale(s * flip, s);
  const p = new Path2D();
  p.moveTo(-4, 2);
  p.quadraticCurveTo(-2, -8, 6, -14);
  // palm with tines along the top edge
  p.quadraticCurveTo(14, -18, 18, -26);
  p.lineTo(16, -40);
  p.quadraticCurveTo(22, -36, 24, -30);
  p.lineTo(28, -46);
  p.quadraticCurveTo(32, -40, 33, -32);
  p.lineTo(40, -46);
  p.quadraticCurveTo(43, -38, 42, -30);
  p.lineTo(52, -40);
  p.quadraticCurveTo(53, -30, 49, -24);
  p.lineTo(60, -26);
  p.quadraticCurveTo(56, -16, 46, -14);
  p.quadraticCurveTo(30, -8, 14, -6);
  p.quadraticCurveTo(8, -2, 6, 4);
  p.closePath();
  vol(c, p, col, 26, -22, 32, { hl: 0.8 });
  if (LOD > 1) {
    const q = new Path2D();
    q.moveTo(14, -12);
    q.quadraticCurveTo(28, -18, 44, -20);
    q.moveTo(22, -16);
    q.lineTo(24, -26);
    strokeP(c, q, rgba(dk(col, 0.4), 0.5), 1.2);
  }
  c.restore();
}

const olle: Humanoid = {
  kind: 'hero',
  h: 228,
  w: 150,
  B: { hipH: 64, thigh: 33, shin: 32, torso: 54, shW: 34, hipW: 12, upper: 28, fore: 26, neck: 4, headR: 38 },
  ink: '#25180f',
  outfit: OLLE.sweater,
  handR: 8.5,
  carryTop: -244,
  arm: (d) => ({ w: 14, fur: OLLE.fur, sleeve: d.outfit, sleeveLen: 0.95, cuff: OLLE.knit, hand: { col: OLLE.dark, r: 8.5, fingers: 3 } }),
  leg: () => ({ w: 15, fur: OLLE.fur, pants: OLLE.pants, pantsLen: 1, cuff: dk(OLLE.pants, 0.15) }),
  shoe: { kind: 'boot', col: '#5a3a26', sole: '#2a1c14', len: 30 },
  back: (d) => {
    const { c, r } = d;
    inTorso(d, () => {
      const p = ell(-24, 0, 7, 9, 0.6 + r.tail * 0.2);
      vol(c, p, OLLE.dark, -24, 0, 9);
    });
  },
  torso: (d) => {
    const { c } = d;
    inTorso(d, () => {
      const o = d.outfit;
      const H = olle.B.torso;
      const body = spline([0, -H - 4, 30, -H, 37, -H * 0.6, 33, -10, 34, 6, 0, 10, -34, 6, -33, -10, -37, -H * 0.6, -30, -H]);
      vol(c, body, o, 0, -H * 0.45, 40);
      c.save();
      c.clip(body);
      if (LOD > 0) {
        // Nordic yoke: cream band with zigzags and dots
        const yk = new Path2D();
        yk.moveTo(-45, -H + 6);
        yk.quadraticCurveTo(0, -H + 16, 45, -H + 6);
        yk.lineTo(45, -H + 20);
        yk.quadraticCurveTo(0, -H + 30, -45, -H + 20);
        yk.closePath();
        fillP(c, yk, OLLE.knit);
        const zz = new Path2D();
        for (let i = -9; i <= 9; i++) {
          const x = i * 5;
          const yb = -H + 13 + (x * x) / 900 * 6;
          zz.moveTo(x - 2.5, yb + 3);
          zz.lineTo(x, yb - 2);
          zz.lineTo(x + 2.5, yb + 3);
        }
        strokeP(c, zz, '#d8324a', 1.8);
        // second band of snowflake dots lower
        const bd = new Path2D();
        bd.moveTo(-45, -18);
        bd.lineTo(45, -18);
        strokeP(c, bd, OLLE.knit, 3);
        for (let i = -4; i <= 4; i++) {
          const x = i * 9;
          const sy = -30;
          if (LOD > 1) {
            const sf = new Path2D();
            for (let k = 0; k < 4; k++) {
              const a = (k * PI) / 4;
              sf.moveTo(x - cos(a) * 3.5, sy - sin(a) * 3.5);
              sf.lineTo(x + cos(a) * 3.5, sy + sin(a) * 3.5);
            }
            strokeP(c, sf, OLLE.knit, 1.3);
          } else fillP(c, ell(x, sy, 2, 2), OLLE.knit);
        }
        if (LOD > 1) {
          // knit stitch texture
          const st = new Path2D();
          for (let row = 0; row < 6; row++) {
            for (let i = -6; i <= 6; i++) {
              const x = i * 6 + (row % 2) * 3;
              const y = -12 + row * 4 - 40 * (row > 2 ? 0 : 0);
              st.moveTo(x - 1.6, y - 1.5);
              st.lineTo(x, y + 1);
              st.lineTo(x + 1.6, y - 1.5);
            }
          }
          strokeP(c, st, rgba(dk(o, 0.4), 0.35), 0.9);
        }
      }
      c.restore();
      c.lineWidth = LW;
      c.strokeStyle = F(INK);
      c.stroke(body);
      // ribbed hem
      const hem = new Path2D();
      hem.moveTo(-34, 1);
      hem.quadraticCurveTo(0, 6, 34, 1);
      hem.lineTo(34, 9);
      hem.quadraticCurveTo(0, 14, -34, 9);
      hem.closePath();
      vol(c, hem, dk(o, 0.1), 0, 6, 30, { lw: 0.8, hl: 0.3 });
      if (LOD > 1) {
        const rb = new Path2D();
        for (let i = -11; i <= 11; i++) {
          rb.moveTo(i * 3, 3 + abs(i) * 0.05);
          rb.lineTo(i * 3, 10.5);
        }
        strokeP(c, rb, rgba(dk(o, 0.45), 0.6), 0.8);
      }
      // roll neck
      const neck = spline([-18, -H + 2, -14, -H - 8, 0, -H - 10, 16, -H - 8, 20, -H + 2, 0, -H + 6]);
      vol(c, neck, o, 0, -H - 2, 20);
      if (LOD > 1) {
        const rb = new Path2D();
        for (let i = -5; i <= 5; i++) {
          rb.moveTo(i * 3.2, -H - 7);
          rb.lineTo(i * 3.4, -H + 3);
        }
        strokeP(c, rb, rgba(dk(o, 0.45), 0.5), 0.8);
      }
    });
  },
  head: (d) => {
    const { c, e, t, r } = d;
    inHead(d, () => {
      const lagA = clamp(r.lag.x * 0.012, -0.15, 0.15) + sin(t * 1.1) * 0.015;
      c.scale(1.12, 1.12);
      // far antler + ear
      antler(c, -8, -30, 0.95, 0.12 - lagA, dk(OLLE.antler, 0.14), -1);
      const ear = (x: number, y: number, rot: number, s: number): void => {
        c.save();
        c.translate(x, y);
        c.rotate(rot + lagA * 2 + sin(t * 1.6 + x) * 0.05);
        c.scale(s, s);
        const p = spline([0, -5, 14, -9, 26, -4, 14, 5, 0, 5]);
        vol(c, p, OLLE.fur, 12, -2, 14);
        fillP(c, spline([5, -3, 14, -6, 22, -3, 14, 2]), '#d79a8a');
        c.restore();
      };
      ear(-22, -24, PI + 0.5, 1);
      // head: cranium + long droopy muzzle
      const hd = new Path2D();
      hd.moveTo(-6, -34);
      hd.bezierCurveTo(14, -38, 26, -24, 34, -12);
      hd.bezierCurveTo(46, -6, 58, 4, 56, 18);
      hd.bezierCurveTo(54, 32, 38, 34, 26, 30);
      hd.bezierCurveTo(14, 34, -4, 30, -18, 22);
      hd.bezierCurveTo(-34, 12, -34, -26, -6, -34);
      hd.closePath();
      vol(c, hd, OLLE.fur, 8, -2, 40);
      furStrokes(c, hd, 0, -8, 26, 18, OLLE.dark, 22, 5, 5, 0.35, -PI / 2);
      // lighter snout
      c.save();
      c.clip(hd);
      const sn = spline([20, -6, 44, -6, 62, 10, 56, 34, 24, 36, 16, 16]);
      vol(c, sn, OLLE.snout, 40, 14, 26, { lw: 0, hl: 0.6 });
      c.restore();
      c.lineWidth = LW;
      c.strokeStyle = F(INK);
      c.stroke(hd);
      // nostrils
      vol(c, ell(50, 10, 4.5, 3, 0.5), '#3a2418', 50, 10, 4, { lw: 0, flat: true });
      if (LOD > 0) fillP(c, ell(38, 8, 2.5, 1.8, 0.5), '#3a2418');
      // dewlap (bell)
      const sw = sin(t * 2.2) * 2 + r.lag.x * 0.3;
      const bell = new Path2D();
      bell.moveTo(6, 28);
      bell.quadraticCurveTo(8 + sw, 46, 12 + sw, 48);
      bell.quadraticCurveTo(16 + sw, 44, 18, 30);
      bell.closePath();
      vol(c, bell, OLLE.dark, 12, 38, 9);
      // eyes behind round glasses
      const es: EyeStyle = { iris: '#7a4a22', lid: OLLE.fur, pupil: 0.55 };
      const e2 = { ...e, lid: max(e.lid, 0.22) };
      drawEye(c, 4, -12, 8, 9.5, e2, es, -1, d.blink, t);
      drawEye(c, 25, -11, 8.5, 10, e2, es, 1, d.blink, t);
      drawBrow(c, 4, -26, 13, e, -1, OLLE.dark, 5, false);
      drawBrow(c, 26, -25, 13, e, 1, OLLE.dark, 5, true);
      // glasses
      const gl = new Path2D();
      gl.moveTo(16, -12);
      gl.arc(4, -12, 12, 0, TAU);
      gl.moveTo(38, -11);
      gl.arc(26, -11, 12, 0, TAU);
      c.fillStyle = 'rgba(200,230,255,0.16)';
      c.fill(gl);
      strokeP(c, gl, '#b8862b', 2.6);
      strokeP(c, polyline([-8, -13, -22, -16]), '#b8862b', 2.2);
      if (LOD > 0) {
        const gs = new Path2D();
        gs.moveTo(-3, -18);
        gs.lineTo(3, -22);
        gs.moveTo(19, -17);
        gs.lineTo(25, -21);
        strokeP(c, gs, rgba('#ffffff', 0.75), 2);
        strokeP(c, polyline([15.5, -13, 14, -15]), '#b8862b', 2);
      }
      drawMouth(c, 40, 25, 20, e, {});
      blush(c, 10, 6, 8, max(0.25, e.blush));
      ear(18, -26, -0.35, 1.05);
      antler(c, 10, -32, 1.08, -0.1 + lagA, OLLE.antler);
    });
  },
  portrait: { dy: 0.0, zoom: 0.72 },
  crown: 1.7,
};

// ===========================================================================
// Bosses
// ===========================================================================

/** extra per-draw switches used by cutscenes (not part of the shared opts) */
export interface DrawExtras {
  /** Bruno: sunglasses knocked off (reveals puppy eyes) */
  noGlasses?: boolean;
  /** hide held props (cane, pointer, candy cigar) */
  noProp?: boolean;
  /** Purrsula: hairball cough */
  hairball?: number;
  /** Kongo: no crown (it fell off) */
  noCrown?: boolean;
  /** cap the level of detail (0 flat, 1 medium, 2 full) – cheaper crowds / low quality */
  maxLod?: number;
}
let EXTRAS: DrawExtras = {};
/** set while drawing a portrait: keeps the hands out of the face */
let PORTRAIT = false;

// ----- Bruno the Bulldog ------------------------------------------------------

const BRUNO = { fur: '#d8a26a', light: '#f6e8d6', dark: '#7a4b2e', suit: '#23232d', shirt: '#f4f4f8', tie: '#15151c' };

const bruno: Humanoid = {
  kind: 'boss',
  h: 232,
  w: 230,
  B: { hipH: 56, thigh: 28, shin: 28, torso: 78, shW: 70, hipW: 20, upper: 38, fore: 36, neck: 4, headR: 50, shK: 0.8 },
  ink: '#1c1418',
  outfit: BRUNO.suit,
  handR: 13,
  carryTop: -240,
  arm: (d) => ({ w: 25, fur: BRUNO.fur, sleeve: d.outfit, sleeveLen: 0.92, cuff: BRUNO.shirt, hand: { col: BRUNO.fur, r: 13, pad: '#c98f8a', fingers: 4 } }),
  leg: (d) => ({ w: 24, fur: BRUNO.fur, pants: d.outfit, pantsLen: 1 }),
  shoe: { kind: 'dress', col: '#121216', sole: '#050507', len: 42 },
  back: (d) => {
    const { c, r, t } = d;
    inTorso(d, () => {
      // stubby wagging tail
      const a = -0.6 + sin(t * (d.pose === 'defeat' ? 1 : 9)) * 0.35 + r.tail * 0.2;
      c.save();
      c.translate(-34, -6);
      c.rotate(a);
      vol(c, capsule(P(0, 0), P(-14, -6), 6, 4.5), BRUNO.fur, -7, -3, 9);
      c.restore();
    });
  },
  torso: (d) => {
    const { c, r, t } = d;
    inTorso(d, () => {
      const o = d.outfit;
      const H = bruno.B.torso;
      // barrel chest
      const body = spline([0, -H - 6, 48, -H - 2, 66, -H * 0.65, 58, -H * 0.25, 42, 4, 0, 12, -42, 4, -58, -H * 0.25, -66, -H * 0.65, -48, -H - 2]);
      vol(c, body, o, 0, -H * 0.5, 60, { gloss: 0.25 });
      // shirt V + tie
      const sh = new Path2D();
      sh.moveTo(-16, -H - 2);
      sh.lineTo(16, -H - 2);
      sh.lineTo(4, -H * 0.38);
      sh.lineTo(0, -H * 0.36);
      sh.closePath();
      vol(c, sh, BRUNO.shirt, 0, -H * 0.7, 18, { lw: 0.8 });
      const sw = r.lag.x * 0.25 + sin(t * 2) * 0.6;
      const tie = new Path2D();
      tie.moveTo(-4, -H + 2);
      tie.lineTo(4, -H + 2);
      tie.lineTo(6 + sw, -H * 0.45);
      tie.lineTo(0 + sw, -H * 0.36);
      tie.lineTo(-6 + sw, -H * 0.45);
      tie.closePath();
      vol(c, tie, BRUNO.tie, sw, -H * 0.6, 12, { lw: 0.8, gloss: 0.5 });
      vol(c, polyline([-5, -H - 2, 5, -H - 2, 4, -H + 4, -4, -H + 4], true), BRUNO.tie, 0, -H + 1, 5, { lw: 0.8 });
      if (LOD > 0) {
        // lapels
        for (const s of [-1, 1]) {
          const lp = new Path2D();
          lp.moveTo(s * 16, -H - 2);
          lp.lineTo(s * 30, -H + 2);
          lp.lineTo(s * 22, -H * 0.72);
          lp.lineTo(s * 30, -H * 0.66);
          lp.lineTo(s * 5, -H * 0.36);
          lp.closePath();
          vol(c, lp, lt(o, 0.1), s * 18, -H * 0.65, 18, { lw: 0.9, gloss: 0.6 });
        }
        // buttons + pocket square + gold badge
        for (let i = 0; i < 2; i++) vol(c, ell(6, -H * 0.3 + i * 12, 2.6, 2.6), '#0c0c10', 6, -H * 0.3 + i * 12, 2.6, { lw: 0.5, gloss: 1 });
        const pq = polyline([-44, -H * 0.62, -40, -H * 0.7, -36, -H * 0.63, -33, -H * 0.69, -30, -H * 0.62], true);
        vol(c, pq, '#e0303a', -38, -H * 0.65, 6, { lw: 0.6 });
        strokeP(c, polyline([-48, -H * 0.61, -28, -H * 0.61]), rgba(lt(o, 0.3), 0.8), 1.5);
        const bdg = new Path2D();
        const bx = 34;
        const by = -H * 0.55;
        for (let i = 0; i < 10; i++) {
          const a = -PI / 2 + (i * PI) / 5;
          const rr = i % 2 ? 3.5 : 7;
          if (i === 0) bdg.moveTo(bx + cos(a) * rr, by + sin(a) * rr);
          else bdg.lineTo(bx + cos(a) * rr, by + sin(a) * rr);
        }
        bdg.closePath();
        vol(c, bdg, '#f2c037', bx, by, 7, { lw: 0.6, gloss: 1 });
        if (LOD > 1) {
          // suit folds & seams
          const f = new Path2D();
          f.moveTo(-50, -H * 0.3);
          f.quadraticCurveTo(-40, -H * 0.2, -42, -6);
          f.moveTo(48, -H * 0.32);
          f.quadraticCurveTo(40, -H * 0.2, 42, -8);
          f.moveTo(-20, -6);
          f.quadraticCurveTo(-10, -2, 2, -8);
          strokeP(c, f, rgba(lt(o, 0.35), 0.5), 1.4);
          // earpiece wire down the collar
          const w = new Path2D();
          w.moveTo(34, -H - 6);
          for (let i = 0; i < 6; i++) w.arc(34 + sin(i) * 0.6, -H + i * 4, 2.2, -PI / 2, PI * 1.5);
          strokeP(c, w, '#d8d2c8', 1);
        }
      }
    });
  },
  head: (d) => {
    const { c, e, t, r } = d;
    const puppy = EXTRAS.noGlasses || d.pose === 'defeat' || d.pose === 'sad';
    inHead(d, () => {
      c.scale(1.18, 1.18);
      const fx = 10;
      const lagA = clamp(r.lag.x * 0.02, -0.3, 0.3);
      const ear = (x: number, y: number, rot: number, s: number): void => {
        c.save();
        c.translate(x, y);
        c.rotate(rot + lagA + sin(t * 2 + x) * 0.04);
        c.scale(s, s);
        const p = spline([-8, 6, -14, -6, -6, -14, 10, -12, 14, -2, 6, 2]);
        vol(c, p, BRUNO.dark, 0, -4, 12);
        c.restore();
      };
      ear(-40, -32, -0.5, 1);
      const hd = spline([-44, -18, -32, -44, 8, -50, 40, -40, 54, -14, 58, 12, 48, 34, 22, 44, -12, 42, -40, 28, -50, 4]);
      vol(c, hd, BRUNO.fur, 0, -4, 52);
      furStrokes(c, hd, -6, -20, 40, 18, BRUNO.dark, 22, 3, 5, 0.3, -PI / 2);
      if (LOD > 0) {
        // forehead wrinkles (deepen when angry)
        const wr = new Path2D();
        const k = 1 + max(0, e.brow) * 0.6;
        for (let i = 0; i < 3; i++) {
          const y = -34 + i * 6;
          wr.moveTo(fx - 18, y + 2 * k);
          wr.quadraticCurveTo(fx + 2, y - 3 * k, fx + 20, y + 2 * k);
        }
        strokeP(c, wr, rgba(BRUNO.dark, 0.7), 1.8);
      }
      // white muzzle + jowls
      const mz = spline([fx - 22, 4, fx + 8, -4, fx + 40, 0, fx + 52, 16, fx + 50, 38, fx + 30, 50, fx + 2, 52, fx - 22, 42, fx - 30, 22]);
      vol(c, mz, BRUNO.light, fx + 12, 24, 36);
      if (LOD > 0) {
        // muzzle dots
        for (let i = 0; i < 6; i++) fillP(c, ell(fx + 22 + (i % 3) * 6 + (i > 2 ? 3 : 0), 18 + (i > 2 ? 5 : 0), 1, 1), '#8a6a5a');
      }
      // nose
      const nose = spline([fx + 22, 4, fx + 40, 2, fx + 46, 10, fx + 36, 17, fx + 24, 14]);
      vol(c, nose, '#1a1418', fx + 34, 9, 12, { gloss: 1, lw: 0.8 });
      if (LOD > 0) {
        fillP(c, ell(fx + 30, 11, 2.4, 1.6, 0.3), '#000000');
        fillP(c, ell(fx + 40, 10, 2.2, 1.5, -0.3), '#000000');
      }
      // underbite mouth with fangs and a gold tooth
      const me: Expr = { ...e, teeth: true };
      drawMouth(c, fx + 28, 34, 30, me, { goldTooth: true });
      if (e.open < 0.06 && !e.grit) {
        const f = new Path2D();
        f.moveTo(fx + 15, 36 - e.smile * 5);
        f.lineTo(fx + 17, 27 - e.smile * 5);
        f.lineTo(fx + 20, 35 - e.smile * 5);
        f.moveTo(fx + 36, 34 - e.smile * 6);
        f.lineTo(fx + 39, 25 - e.smile * 6);
        f.lineTo(fx + 41, 33 - e.smile * 6);
        fillP(c, f, '#fffaf0');
        strokeP(c, f, INK, 1.2);
        vol(c, rrect(fx + 25, 30 - e.smile * 5, 6, 6, 1.5), '#ffc933', fx + 28, 33, 4, { lw: 0.6, gloss: 1 });
      }
      // jowls
      const jw = (x: number, s: number): void => {
        const sw = sin(t * 3 + x) * 1.2 + r.lag.y * 0.2;
        const p = spline([x - s * 6, 26, x + s * 8, 30, x + s * 10, 46 + sw, x, 52 + sw, x - s * 10, 44]);
        vol(c, p, BRUNO.light, x, 40, 12, { hl: 0.4 });
      };
      jw(fx - 16, -1);
      jw(fx + 50, 1);
      if (puppy) {
        // puppy eyes: huge, glossy, worried
        const pe: Expr = { ...e, eye: e.eye === 'x' ? 'open' : e.eye, brow: -1, lid: 0, lx: 0.1, ly: -0.3 };
        const es: EyeStyle = { iris: '#6a3c1e', lid: BRUNO.fur, pupil: 0.72, lash: 2 };
        drawEye(c, fx - 10, -14, 12, 14, pe, es, -1, d.blink, t);
        drawEye(c, fx + 24, -14, 13, 15, pe, es, 1, d.blink, t);
        drawBrow(c, fx - 10, -32, 16, pe, -1, BRUNO.dark, 5, false);
        drawBrow(c, fx + 25, -33, 16, pe, 1, BRUNO.dark, 5, true);
        if (LOD > 0) {
          glint(c, fx - 6, -18, 3.2);
          glint(c, fx + 28, -18, 3.4);
          // wobbly tear line
          strokeP(c, polyline([fx - 20, -3, fx - 10, 0, fx, -3]), rgba('#9fdcff', 0.9), 2);
        }
      } else {
        const ang = clamp(e.brow, -1, 1);
        drawBrow(c, fx - 10, -30 + ang * 2, 20, e, -1, BRUNO.dark, 7, false);
        drawBrow(c, fx + 26, -31 + ang * 2, 20, e, 1, BRUNO.dark, 7, true);
        // wraparound sunglasses (crooked when dizzy / hit)
        const tilt = d.pose === 'dizzy' ? sin(t * 3) * 0.25 : d.pose === 'hit' ? -0.15 : 0;
        const lift = d.pose === 'hit' ? -6 : 0;
        c.save();
        c.translate(fx + 8, -14 + lift);
        c.rotate(tilt);
        const gl = new Path2D();
        gl.moveTo(-32, -8);
        gl.quadraticCurveTo(0, -12, 36, -9);
        gl.quadraticCurveTo(38, 4, 30, 9);
        gl.quadraticCurveTo(22, 13, 12, 8);
        gl.quadraticCurveTo(7, 3, 2, 3);
        gl.quadraticCurveTo(-3, 3, -8, 8);
        gl.quadraticCurveTo(-18, 13, -28, 8);
        gl.quadraticCurveTo(-34, 3, -32, -8);
        gl.closePath();
        const g = c.createLinearGradient(0, -12, 0, 12);
        g.addColorStop(0, F('#3a3f55'));
        g.addColorStop(0.5, F('#0d0e16'));
        g.addColorStop(1, F('#22263a'));
        c.fillStyle = g;
        c.fill(gl);
        if (d.pose === 'dizzy' && LOD > 0) {
          // spiral eyes peeking over the glasses
          drawEye(c, -14, -12, 7, 6, { ...e, eye: 'spiral' }, { iris: '#6a3c1e', lid: BRUNO.fur }, -1, 0, t);
          drawEye(c, 20, -12, 7, 6, { ...e, eye: 'spiral' }, { iris: '#6a3c1e', lid: BRUNO.fur }, 1, 0, t);
        }
        if (LOD > 0) {
          c.save();
          c.clip(gl);
          const sl = new Path2D();
          const sx = -30 + frac(t * 0.25) * 120;
          sl.moveTo(sx, -14);
          sl.lineTo(sx + 8, -14);
          sl.lineTo(sx - 6, 14);
          sl.lineTo(sx - 14, 14);
          sl.closePath();
          fillP(c, sl, rgba('#ffffff', 0.35));
          strokeP(c, polyline([-26, -5, -12, -6]), rgba('#9fb4ff', 0.6), 2);
          strokeP(c, polyline([10, -6, 28, -7]), rgba('#9fb4ff', 0.6), 2);
          c.restore();
        }
        c.lineWidth = LW;
        c.strokeStyle = F(INK);
        c.stroke(gl);
        strokeP(c, polyline([-32, -6, -50, -10]), '#0d0e16', 3);
        c.restore();
      }
      ear(32, -38, 0.5, 1.05);
      // earpiece
      if (LOD > 0) {
        vol(c, ell(38, -26, 4, 4), '#e8dfd2', 38, -26, 4, { lw: 0.6, gloss: 0.8 });
      }
    });
  },
  portrait: { dy: 0.4, zoom: 0.92 },
  crown: 1.25,
};

// ----- Countess Purrsula ------------------------------------------------------

const PURR = { fur: '#efe4ee', shade: '#c9b6cc', coat: '#c81f3c', gold: '#f2c037', pants: '#f6efe2', nose: '#f08aa0', hat: '#1f1a24' };

function fluffTail(d: DC, x: number, y: number, s: number, col: string): void {
  const { c, t, r } = d;
  const n = 7;
  let px = x;
  let py = y;
  const pts: Pt[] = [];
  for (let i = 0; i <= n; i++) {
    const k = i / n;
    const a = -PI * 0.15 - k * 1.6 + sin(t * 2.2 - k * 2) * 0.25 * k + r.tail * 0.3 * k;
    pts.push(P(px, py));
    px += -cos(a) * 14 * s;
    py += sin(a) * 14 * s;
  }
  for (let i = n; i >= 0; i--) {
    const k = i / n;
    const rr = (10 + sin(k * PI) * 14 + k * 6) * s;
    const p = tufts(pts[i].x, pts[i].y, rr, rr, 8, 0.25, i * 7);
    vol(c, p, col, pts[i].x, pts[i].y, rr, { hl: 0.4, lw: 0.8 });
  }
}

const purrsula: Humanoid = {
  kind: 'boss',
  h: 268,
  w: 220,
  B: { hipH: 62, thigh: 31, shin: 31, torso: 64, shW: 46, hipW: 14, upper: 30, fore: 28, neck: 0, headR: 46 },
  ink: '#21141e',
  outfit: PURR.coat,
  handR: 9,
  carryTop: -270,
  arm: (d) => ({ w: 15, fur: PURR.fur, sleeve: d.outfit, sleeveLen: 0.88, cuff: PURR.gold, hand: { col: '#f7f0f6', r: 9, pad: PURR.nose } }),
  leg: () => ({ w: 16, fur: PURR.fur, pants: PURR.pants, pantsLen: 1 }),
  shoe: { kind: 'boot', col: '#18141c', sole: '#0a080c', len: 32 },
  back: (d) => {
    const { c, r, t } = d;
    fluffTail(d, r.hip.x - 14, r.hip.y - 2, 1.15, PURR.fur);
    // coat tails behind the legs
    inTorso(d, () => {
      const o = d.outfit;
      for (const s of [-1, 0.4]) {
        const sw = sin(t * 2.5 + s) * 3 + r.lag.x * 0.5;
        const p = new Path2D();
        p.moveTo(s * 22 - 10, -10);
        p.quadraticCurveTo(s * 24 - 16 + sw * 0.5, 20, s * 18 - 24 + sw, 46);
        p.lineTo(s * 18 - 10 + sw, 44);
        p.quadraticCurveTo(s * 18 - 4, 16, s * 18 + 6, -8);
        p.closePath();
        vol(c, p, dk(o, 0.12), s * 18 - 10, 18, 24);
      }
    });
  },
  torso: (d) => {
    const { c, t, r } = d;
    inTorso(d, () => {
      const o = d.outfit;
      const H = purrsula.B.torso;
      // waistcoat / breeches top
      const body = spline([0, -H - 4, 34, -H + 2, 40, -H * 0.55, 30, -10, 28, 8, 0, 12, -28, 8, -30, -10, -40, -H * 0.55, -34, -H + 2]);
      vol(c, body, PURR.pants, 0, -H * 0.45, 40);
      // tailcoat fronts (cut away)
      for (const s of [-1, 1]) {
        const p = new Path2D();
        p.moveTo(s * 10, -H - 2);
        p.quadraticCurveTo(s * 34, -H, s * 42, -H * 0.6);
        p.quadraticCurveTo(s * 36, -H * 0.2, s * 32, 4);
        p.lineTo(s * 22, 0);
        p.quadraticCurveTo(s * 18, -H * 0.35, s * 14, -H * 0.5);
        p.closePath();
        vol(c, p, o, s * 26, -H * 0.5, 30, { gloss: 0.2 });
        if (LOD > 0) {
          // gold frogging (horizontal braids)
          for (let i = 0; i < 4; i++) {
            const y = -H * 0.75 + i * 9;
            const q = new Path2D();
            q.moveTo(s * 14, y);
            q.quadraticCurveTo(s * 22, y - 3, s * 30, y);
            q.quadraticCurveTo(s * 33, y + 2, s * 30, y + 3);
            strokeP(c, q, PURR.gold, 2.2);
            vol(c, ell(s * 14, y + 0.5, 2.2, 2.2), PURR.gold, s * 14, y, 2.2, { lw: 0.5, gloss: 1 });
          }
        }
      }
      // epaulettes with swinging fringe
      for (const s of [-1, 1]) {
        const ex = s * 36;
        const ey = -H + 2;
        if (LOD > 0) {
          const fr = new Path2D();
          for (let i = -3; i <= 3; i++) {
            const sw = sin(t * 4 + i) * 1.2 + r.lag.x * 0.2;
            fr.moveTo(ex + i * 2.6, ey + 2);
            fr.lineTo(ex + i * 2.8 + sw, ey + 11);
          }
          strokeP(c, fr, PURR.gold, 2);
        }
        vol(c, ell(ex, ey, 11, 5.5, s * 0.15), PURR.gold, ex, ey, 11, { gloss: 0.9 });
      }
      // jabot (frilly cravat)
      const jb = new Path2D();
      jb.moveTo(-8, -H - 4);
      for (let i = 0; i < 4; i++) {
        const y = -H + 2 + i * 7;
        jb.quadraticCurveTo(-14 - i, y - 2, -10 - i, y + 3);
      }
      jb.lineTo(0, -H + 32);
      for (let i = 3; i >= 0; i--) {
        const y = -H + 2 + i * 7;
        jb.lineTo(10 + i, y + 3);
        jb.quadraticCurveTo(14 + i, y - 2, 8, y - 4);
      }
      jb.closePath();
      vol(c, jb, '#ffffff', 0, -H + 12, 16, { lw: 0.9 });
      if (LOD > 0) vol(c, ell(0, -H + 2, 4, 4), '#3fb6ff', 0, -H + 2, 4, { lw: 0.6, gloss: 1 });
    });
  },
  head: (d) => {
    const { c, e, t, r } = d;
    inHead(d, () => {
      const fx = 8;
      const lagA = clamp(r.lag.x * 0.02, -0.3, 0.3);
      const ear = (x: number, y: number, rot: number): void => {
        c.save();
        c.translate(x, y);
        c.rotate(rot + lagA + sin(t * 1.4 + x) * 0.05);
        const p = polyline([-12, 4, -2, -18, 12, 4], true);
        vol(c, spline([-12, 4, -6, -6, -1, -18, 6, -6, 12, 4]), PURR.fur, 0, -4, 12);
        fillP(c, spline([-7, 3, -2, -10, 6, 3]), '#f4a8bd');
        if (LOD > 1) strokeP(c, polyline([-2, 2, -3, -8, 2, 2, 1, -9]), rgba('#ffffff', 0.9), 1.2);
        void p;
        c.restore();
      };
      ear(-26, -32, -0.35);
      // big fluffy head + cheek ruff
      const ruff = tufts(fx - 2, 14, 56, 36, 16, 0.2, 5);
      vol(c, ruff, PURR.fur, fx - 2, 10, 54, { hl: 0.5 });
      const hd = tufts(0, -6, 44, 40, 14, 0.12, 9);
      vol(c, hd, PURR.fur, 0, -8, 44);
      furStrokes(c, hd, 0, -6, 40, 34, PURR.shade, 30, 4, 6, 0.5, -PI / 2);
      // flat face mask (slightly darker grey)
      if (LOD > 0) {
        c.save();
        c.clip(hd);
        fillP(c, ell(fx + 4, 6, 24, 15), rgba(PURR.shade, 0.35));
        c.restore();
      }
      const es: EyeStyle = { iris: '#f2b23b', lid: PURR.fur, pupil: 0.4, lash: 3 };
      const e2 = { ...e, lid: max(e.lid, 0.28) };
      drawEye(c, fx - 14, -6, 12, 13, e2, es, -1, d.blink, t);
      drawEye(c, fx + 18, -6, 13, 14, e2, es, 1, d.blink, t);
      drawBrow(c, fx - 15, -24, 14, e, -1, '#8c7890', 3, false);
      drawBrow(c, fx + 19, -26, 14, e, 1, '#8c7890', 3, true);
      // tiny squashed nose + mouth
      const n = polyline([fx + 1, 9, fx + 9, 9, fx + 5, 14], true);
      vol(c, n, PURR.nose, fx + 5, 10, 5, { lw: 0.6, gloss: 0.8 });
      drawMouth(c, fx + 5, 18, 14, e, { kind: 'cat', fangs: e.open > 0.3 });
      if (LOD > 0) fillP(c, ell(fx + 22, 18, 1.4, 1.4), '#3a2a30'); // beauty mark
      // whiskers
      if (LOD > 0) {
        const wk = new Path2D();
        for (let i = 0; i < 3; i++) {
          wk.moveTo(fx + 14, 12 + i * 3);
          wk.quadraticCurveTo(fx + 34, 8 + i * 5, fx + 52, 6 + i * 8);
          wk.moveTo(fx - 6, 12 + i * 3);
          wk.quadraticCurveTo(fx - 26, 8 + i * 5, fx - 42, 6 + i * 8);
        }
        strokeP(c, wk, rgba('#ffffff', 0.95), 1.1);
      }
      // monocle on the near eye
      if (LOD > 0) {
        const mx = fx + 18;
        const my = -6;
        c.fillStyle = 'rgba(210,235,255,0.18)';
        c.beginPath();
        c.arc(mx, my, 16, 0, TAU);
        c.fill();
        strokeP(c, ell(mx, my, 16, 16), PURR.gold, 3.2);
        strokeP(c, ell(mx, my, 16, 16), dk(PURR.gold, 0.4), 0.8);
        strokeP(c, polyline([mx - 8, my - 9, mx - 2, my - 13]), rgba('#ffffff', 0.8), 2);
        const ch = new Path2D();
        ch.moveTo(mx + 12, my + 11);
        ch.quadraticCurveTo(mx + 20 + r.lag.x * 0.4, my + 40, mx + 4, my + 58);
        c.save();
        c.setLineDash([2.5, 2]);
        strokeP(c, ch, PURR.gold, 1.6);
        c.restore();
      }
      ear(26, -36, 0.35);
      // top hat (tilted) – hidden when it has been knocked off in a cutscene
      if (!EXTRAS.noProp) {
      c.save();
      c.translate(-2, -40);
      c.rotate(-0.12 + sin(t * 1.3) * 0.03 + lagA * 0.4);
      const brim = ell(0, 0, 36, 7);
      vol(c, brim, PURR.hat, 0, 0, 36, { gloss: 0.6 });
      const crownP = new Path2D();
      crownP.moveTo(-24, 0);
      crownP.lineTo(-27, -50);
      crownP.quadraticCurveTo(0, -56, 27, -50);
      crownP.lineTo(24, 0);
      crownP.quadraticCurveTo(0, 5, -24, 0);
      crownP.closePath();
      vol(c, crownP, PURR.hat, 0, -26, 32, { gloss: 0.6 });
      const band = new Path2D();
      band.moveTo(-25, -6);
      band.quadraticCurveTo(0, -1, 25, -6);
      band.lineTo(25.5, -15);
      band.quadraticCurveTo(0, -10, -25.5, -15);
      band.closePath();
      vol(c, band, '#c81f3c', 0, -10, 25, { lw: 0.8 });
      if (LOD > 0) {
        // feather + jewel
        const fe = new Path2D();
        fe.moveTo(-18, -12);
        fe.bezierCurveTo(-40, -40, -30, -70, -10 + sin(t * 2) * 3, -78);
        fe.bezierCurveTo(-22, -60, -20, -36, -12, -14);
        fe.closePath();
        vol(c, fe, '#7d3cff', -22, -44, 30, { lw: 0.8 });
        strokeP(c, polyline([-16, -14, -24, -40, -14, -72]), rgba('#e9d7ff', 0.8), 1);
        vol(c, ell(-16, -11, 4, 4), '#3fe0a0', -16, -11, 4, { lw: 0.6, gloss: 1 });
        strokeP(c, polyline([-22, -44, -18, -48]), rgba('#ffffff', 0.4), 3);
      }
      c.restore();
      }
      // hairball cough
      const hb = EXTRAS.hairball ?? 0;
      if (hb > 0) {
        const hx = fx + 40 + hb * 80;
        const hy = 22 - Math.sin(hb * Math.PI) * 26 + hb * hb * 40;
        const p = tufts(hx, hy, 12, 11, 10, 0.35, 2, true);
        vol(c, p, '#8a7896', hx, hy, 12, { lw: 0.8 });
        if (hb < 0.6) {
          const ml = new Path2D();
          for (let i = -1; i <= 1; i++) {
            ml.moveTo(hx - 18, hy + i * 7);
            ml.lineTo(hx - 30 - (1 - Math.abs(i)) * 6, hy + i * 9);
          }
          strokeP(c, ml, rgba('#ffffff', 0.85 * (1 - hb / 0.6)), 2);
        }
      }
    });
  },
  front: (d) => {
    if (EXTRAS.noProp) return;
    const { c, r } = d;
    // ringmaster's cane in the front hand
    const a = r.aF.a + r.aF.b;
    const hp = add(r.wrF, dir(a), 9);
    const perp = P(cos(a), -sin(a));
    const top = add(hp, perp, -20);
    const bot = add(hp, perp, 70);
    tube(c, [top.x, top.y, bot.x, bot.y], 5, '#2a1a1e', {});
    vol(c, ell(top.x, top.y, 7, 7), PURR.gold, top.x, top.y, 7, { gloss: 1 });
    vol(c, ell(bot.x, bot.y, 3.5, 3.5), PURR.gold, bot.x, bot.y, 3.5, { gloss: 1, lw: 0.6 });
  },
  portrait: { dy: -0.05, zoom: 0.72 },
  crown: 1.9,
};

// ----- Professor Hootsworth ---------------------------------------------------

const HOOT = { feather: '#8a6440', dark: '#5b3f26', disc: '#e7cfa2', chest: '#efe0c0', tweed: '#7c6c47', vest: '#d9a033', beak: '#e7b74a', board: '#1e1b26' };

function wing(c: C, sh: Pt, wr: Pt, w: number, col: string, patch: string): void {
  const a = Math.atan2(wr.y - sh.y, wr.x - sh.x);
  const L = Math.hypot(wr.x - sh.x, wr.y - sh.y) + 16;
  c.save();
  c.translate(sh.x, sh.y);
  c.rotate(a);
  // primary feathers fanning out at the tip
  const fe = new Path2D();
  for (let i = 0; i < 5; i++) {
    const fa = (i - 2) * 0.16;
    fe.moveTo(L * 0.62, (i - 2) * w * 0.18);
    fe.lineTo(L * 0.62 + cos(fa) * L * 0.42, sin(fa) * L * 0.42 + (i - 2) * w * 0.12);
  }
  strokeP(c, fe, INK, w * 0.3 + LW * 2);
  strokeP(c, fe, HOOT.feather, w * 0.3);
  const p = new Path2D();
  p.moveTo(-w * 0.3, -w * 0.6);
  p.bezierCurveTo(L * 0.3, -w * 0.8, L * 0.7, -w * 0.5, L * 0.78, 0);
  p.bezierCurveTo(L * 0.7, w * 0.55, L * 0.3, w * 0.8, -w * 0.3, w * 0.6);
  p.quadraticCurveTo(-w * 0.7, 0, -w * 0.3, -w * 0.6);
  vol(c, p, col, L * 0.35, 0, L * 0.45);
  if (LOD > 0) {
    vol(c, ell(L * 0.42, 0, w * 0.32, w * 0.26), patch, L * 0.42, 0, w * 0.3, { lw: 0.7 });
    if (LOD > 1) {
      c.save();
      c.setLineDash([1.5, 1.5]);
      strokeP(c, ell(L * 0.42, 0, w * 0.26, w * 0.2), rgba(lt(patch, 0.4), 0.8), 0.8);
      c.restore();
      // tweed cuff
      strokeP(c, polyline([L * 0.66, -w * 0.4, L * 0.7, w * 0.4]), dk(col, 0.35), 3);
    }
  }
  c.restore();
}

const hootsworth: Humanoid = {
  kind: 'boss',
  h: 246,
  w: 240,
  B: { hipH: 30, thigh: 16, shin: 15, torso: 78, shW: 62, hipW: 20, upper: 30, fore: 30, neck: -4, headR: 60 },
  ink: '#21160f',
  outfit: HOOT.tweed,
  handR: 6,
  carryTop: -250,
  arm: (d) => ({ w: 24, fur: d.outfit, hand: { col: HOOT.feather, r: 6 }, wing: '#6b4a2e' }),
  leg: () => ({ w: 11, fur: '#c9a06a' }),
  shoe: { kind: 'talon', col: '#d9b25a', len: 24 },
  back: (d) => {
    const { c, r } = d;
    inTorso(d, () => {
      const sw = r.tail * 4;
      const p = polyline([-30, 0, -52 + sw, 18, -44 + sw, 22, -36 + sw, 24, -22, 8], true);
      vol(c, spline([-30, -2, -52 + sw, 16, -46 + sw, 24, -34 + sw, 22, -20, 8]), HOOT.dark, -36, 10, 16);
      void p;
    });
  },
  torso: (d) => {
    const { c, t } = d;
    inTorso(d, () => {
      const o = d.outfit;
      const H = hootsworth.B.torso;
      const body = spline([0, -H - 6, 46, -H + 6, 60, -H * 0.45, 52, -4, 30, 14, 0, 18, -30, 14, -52, -4, -60, -H * 0.45, -46, -H + 6]);
      vol(c, body, HOOT.feather, 0, -H * 0.45, 62);
      // chest feathers with chevrons
      const ch = spline([4, -H + 4, 24, -H * 0.7, 28, -20, 16, 10, 0, 14, -16, 8, -22, -20, -16, -H * 0.7]);
      vol(c, ch, HOOT.chest, 4, -H * 0.4, 36, { lw: 0 });
      if (LOD > 0) {
        c.save();
        c.clip(ch);
        const cv = new Path2D();
        for (let row = 0; row < 6; row++) {
          for (let i = -2; i <= 2; i++) {
            const x = i * 10 + (row % 2) * 5;
            const y = -H * 0.65 + row * 11;
            cv.moveTo(x - 3.5, y - 2);
            cv.lineTo(x, y + 2);
            cv.lineTo(x + 3.5, y - 2);
          }
        }
        strokeP(c, cv, '#a07a50', 1.5);
        c.restore();
      }
      // waistcoat
      const vest = new Path2D();
      vest.moveTo(-14, -H + 10);
      vest.lineTo(4, -H * 0.35);
      vest.lineTo(22, -H + 10);
      vest.quadraticCurveTo(34, -H * 0.4, 30, -6);
      vest.lineTo(4, 0);
      vest.lineTo(-22, -6);
      vest.quadraticCurveTo(-28, -H * 0.4, -14, -H + 10);
      vest.closePath();
      vol(c, vest, HOOT.vest, 4, -H * 0.4, 30);
      if (LOD > 0) for (let i = 0; i < 3; i++) vol(c, ell(4, -H * 0.3 + i * 9, 2.3, 2.3), '#5a3a1e', 4, -H * 0.3 + i * 9, 2.3, { lw: 0.5, gloss: 1 });
      // tweed jacket fronts
      for (const s of [-1, 1]) {
        const p = new Path2D();
        p.moveTo(s * 10, -H - 2);
        p.quadraticCurveTo(s * 46, -H + 6, s * 58, -H * 0.45);
        p.quadraticCurveTo(s * 52, -4, s * 30, 12);
        p.lineTo(s * 24, 10);
        p.quadraticCurveTo(s * 30, -H * 0.4, s * 18, -H * 0.62);
        p.closePath();
        vol(c, p, o, s * 36, -H * 0.45, 36);
        if (LOD > 1) {
          // herringbone tweed texture
          c.save();
          c.clip(p);
          const hb = new Path2D();
          for (let row = 0; row < 12; row++) {
            for (let i = 0; i < 6; i++) {
              const x = s * (14 + i * 8);
              const y = -H + row * 7;
              const k = i % 2 ? 1 : -1;
              hb.moveTo(x - 3, y - k * 2);
              hb.lineTo(x + 3, y + k * 2);
            }
          }
          strokeP(c, hb, rgba(dk(o, 0.4), 0.35), 1);
          c.restore();
        }
        if (LOD > 0) {
          const lp = new Path2D();
          lp.moveTo(s * 10, -H - 2);
          lp.lineTo(s * 24, -H + 4);
          lp.lineTo(s * 18, -H * 0.75);
          lp.lineTo(s * 24, -H * 0.7);
          lp.lineTo(s * 18, -H * 0.62);
          lp.closePath();
          vol(c, lp, lt(o, 0.1), s * 18, -H * 0.8, 12, { lw: 0.8 });
        }
      }
      if (LOD > 0) {
        // pocket with fountain pens
        strokeP(c, polyline([-48, -H * 0.42, -32, -H * 0.42]), dk(o, 0.4), 1.6);
        vol(c, rrect(-45, -H * 0.42 - 12, 3.5, 13, 1.5), '#2a5ad8', -43, -H * 0.42 - 6, 5, { lw: 0.6, gloss: 1 });
        vol(c, rrect(-39, -H * 0.42 - 10, 3.5, 11, 1.5), '#d8322a', -37, -H * 0.42 - 5, 5, { lw: 0.6, gloss: 1 });
      }
      // green bow tie
      const bw = 1 + sin(t * 2.2) * 0.05;
      const bow = new Path2D();
      bow.moveTo(4, -H + 4);
      bow.quadraticCurveTo(-8, -H - 6 * bw, -12, -H + 4);
      bow.quadraticCurveTo(-8, -H + 13, 4, -H + 5);
      bow.quadraticCurveTo(16, -H + 13, 20, -H + 4);
      bow.quadraticCurveTo(16, -H - 6 * bw, 4, -H + 4);
      bow.closePath();
      vol(c, bow, '#2f8a4a', 4, -H + 4, 14, { gloss: 0.3 });
    });
  },
  head: (d) => {
    const { c, e, t, r } = d;
    inHead(d, () => {
      const fx = 8;
      const lagA = clamp(r.lag.x * 0.015, -0.25, 0.25);
      const hd = tufts(0, 0, 58, 52, 18, 0.07, 3);
      vol(c, hd, HOOT.feather, 0, -4, 58);
      // ear tufts
      for (const s of [-1, 1]) {
        c.save();
        c.translate(fx + s * 30, -40);
        c.rotate(s * 0.45 + lagA + sin(t * 1.5 + s) * 0.05);
        const p = spline([-9, 8, -6, -12, 0, -28, 6, -14, 9, 8]);
        vol(c, p, HOOT.dark, 0, -6, 14);
        c.restore();
      }
      vol(c, hd, HOOT.feather, 0, -4, 58, { lw: 1 });
      furStrokes(c, hd, 0, -24, 50, 20, HOOT.dark, 30, 9, 6, 0.45, -PI / 2);
      // facial disc (two linked circles)
      const disc = new Path2D();
      disc.moveTo(fx, -30);
      disc.bezierCurveTo(fx - 18, -42, fx - 44, -30, fx - 42, -4);
      disc.bezierCurveTo(fx - 40, 22, fx - 14, 30, fx, 34);
      disc.bezierCurveTo(fx + 16, 30, fx + 46, 24, fx + 46, -4);
      disc.bezierCurveTo(fx + 46, -32, fx + 18, -42, fx, -30);
      disc.closePath();
      vol(c, disc, HOOT.disc, fx, 0, 44, { hl: 0.6 });
      if (LOD > 1) {
        c.save();
        c.clip(disc);
        const rr = new Path2D();
        for (let i = 0; i < 14; i++) {
          const a = (i / 14) * TAU;
          for (const ex of [fx - 20, fx + 23]) {
            rr.moveTo(ex + cos(a) * 18, -4 + sin(a) * 18);
            rr.lineTo(ex + cos(a) * 26, -4 + sin(a) * 26);
          }
        }
        strokeP(c, rr, rgba('#b8956a', 0.5), 1.2);
        c.restore();
      }
      const es: EyeStyle = { iris: '#f7a51e', lid: HOOT.disc, pupil: 0.62 };
      drawEye(c, fx - 20, -6, 15, 16, e, es, -1, d.blink, t);
      drawEye(c, fx + 23, -6, 16, 17, e, es, 1, d.blink, t);
      drawBrow(c, fx - 20, -30, 22, e, -1, HOOT.dark, 6, false);
      drawBrow(c, fx + 24, -31, 22, e, 1, HOOT.dark, 6, true);
      // hooked beak (opens to talk)
      const op = clamp(e.open, 0, 1);
      const lo = new Path2D();
      lo.moveTo(fx - 3, 14);
      lo.quadraticCurveTo(fx + 2, 22 + op * 12, fx + 8, 16);
      lo.closePath();
      vol(c, lo, dk(HOOT.beak, 0.15), fx + 2, 17, 6, { lw: 0.8 });
      if (op > 0.1) fillP(c, ell(fx + 2, 15 + op * 4, 5, op * 6), '#5a1424');
      const bk = new Path2D();
      bk.moveTo(fx - 8, 4);
      bk.quadraticCurveTo(fx + 2, -2, fx + 10, 4);
      bk.quadraticCurveTo(fx + 12, 16, fx + 3, 24);
      bk.quadraticCurveTo(fx - 4, 14, fx - 8, 4);
      bk.closePath();
      vol(c, bk, HOOT.beak, fx + 2, 10, 12, { gloss: 0.5 });
      // half-moon spectacles low on the beak
      if (LOD > 0) {
        const gl = new Path2D();
        for (const ex of [fx - 20, fx + 23]) {
          gl.moveTo(ex - 15, 4);
          gl.quadraticCurveTo(ex, 22, ex + 15, 4);
          gl.closePath();
        }
        c.fillStyle = 'rgba(210,235,255,0.22)';
        c.fill(gl);
        strokeP(c, gl, '#d0a43a', 2.4);
        strokeP(c, polyline([fx - 5, 5, fx + 8, 5]), '#d0a43a', 2);
        strokeP(c, polyline([fx - 35, 4, fx - 52, -2]), '#d0a43a', 2);
        strokeP(c, polyline([fx + 14, 9, fx + 20, 14]), rgba('#ffffff', 0.7), 2);
      }
      blush(c, fx - 30, 16, 8, e.blush);
      // mortarboard
      c.save();
      c.translate(fx - 2, -46);
      c.rotate(-0.08 + lagA * 0.5);
      const cap = new Path2D();
      cap.moveTo(-30, 2);
      cap.quadraticCurveTo(0, 12, 30, 2);
      cap.lineTo(28, -10);
      cap.lineTo(-28, -10);
      cap.closePath();
      vol(c, cap, HOOT.board, 0, -4, 30);
      const bd = polyline([-52, -12, 4, -24, 58, -12, 2, -2], true);
      vol(c, bd, HOOT.board, 2, -12, 52, { gloss: 0.4 });
      vol(c, ell(3, -13, 4, 2.5), '#f2c037', 3, -13, 4, { lw: 0.6, gloss: 1 });
      // tassel swinging
      const sw = sin(t * 2.4) * 6 + r.lag.x * 0.8;
      const ts = new Path2D();
      ts.moveTo(3, -13);
      ts.quadraticCurveTo(30, -14, 44 + sw * 0.3, -6);
      ts.lineTo(46 + sw, 16);
      strokeP(c, ts, '#f2c037', 2);
      const tq = polyline([42 + sw, 14, 50 + sw, 14, 52 + sw * 1.1, 30, 40 + sw * 1.1, 30], true);
      vol(c, tq, '#f2c037', 46 + sw, 22, 8, { lw: 0.7 });
      c.restore();
    });
  },
  front: (d) => {
    if (EXTRAS.noProp) return;
    const { c, r, t } = d;
    // pointer stick held in the wing tip
    const a = Math.atan2(r.wrF.x - r.shF.x, r.wrF.y - r.shF.y);
    const tip = add(r.wrF, dir(a), 14);
    const pa = a + 0.9 + sin(t * 3) * 0.1;
    const end = add(tip, dir(pa), 70);
    tube(c, [tip.x, tip.y, end.x, end.y], 4, '#b07a3a', {});
    vol(c, ell(end.x, end.y, 3.5, 3.5), '#e04040', end.x, end.y, 3.5, { lw: 0.6 });
  },
  portrait: { dy: 0.0, zoom: 0.8 },
  crown: 1.25,
};

// ----- King Kongo -------------------------------------------------------------

const KONGO = { fur: '#2e2b36', furL: '#4a4656', skin: '#6c6474', robe: '#6a2f9a', trim: '#f2c037', gold: '#f2c037' };

const kongo: Humanoid = {
  kind: 'boss',
  h: 290,
  w: 300,
  B: { hipH: 52, thigh: 27, shin: 27, torso: 92, shW: 92, hipW: 26, upper: 52, fore: 50, neck: -16, headR: 52, shK: 0.78 },
  ink: '#140f18',
  outfit: KONGO.robe,
  handR: 16,
  carryTop: -300,
  arm: (d) => ({ w: 34, fur: KONGO.fur, sleeve: d.outfit, sleeveLen: 0.62, cuff: KONGO.trim, hand: { col: KONGO.skin, r: 16, fingers: 4 } }),
  leg: () => ({ w: 26, fur: KONGO.fur }),
  shoe: { kind: 'dress', col: '#f2c037', sole: '#8a5a12', len: 46 },
  back: (d) => {
    const { c, r, t } = d;
    // robe back / hem behind legs and belt tail
    inTorso(d, () => {
      const o = d.outfit;
      const sw = sin(t * 2) * 3 + r.lag.x * 0.6;
      const p = new Path2D();
      p.moveTo(-62, -40);
      p.lineTo(62, -40);
      p.quadraticCurveTo(70, 10, 64 + sw, 36);
      p.lineTo(-66 + sw, 36);
      p.quadraticCurveTo(-72, 10, -62, -40);
      p.closePath();
      vol(c, p, dk(o, 0.2), 0, 0, 60);
    });
  },
  torso: (d) => {
    const { c, t, r } = d;
    inTorso(d, () => {
      const o = d.outfit;
      const H = kongo.B.torso;
      // massive furry chest
      const chest = tufts(0, -H * 0.55, 78, H * 0.62, 18, 0.06, 4);
      vol(c, chest, KONGO.fur, 0, -H * 0.55, 80);
      // bare grey chest skin / pecs
      const pec = spline([-34, -H + 14, 0, -H + 8, 34, -H + 14, 40, -H * 0.55, 20, -H * 0.4, 0, -H * 0.45, -20, -H * 0.4, -40, -H * 0.55]);
      vol(c, pec, KONGO.skin, 0, -H * 0.65, 40);
      if (LOD > 0) strokeP(c, polyline([0, -H + 16, 0, -H * 0.48]), rgba(dk(KONGO.skin, 0.4), 0.6), 1.5);
      // silk robe (open front), with gold trim
      for (const s of [-1, 1]) {
        const sw = sin(t * 1.8 + s) * 2 + r.lag.x * 0.4 * s;
        const p = new Path2D();
        p.moveTo(s * 22, -H - 2);
        p.quadraticCurveTo(s * 72, -H + 4, s * 80, -H * 0.6);
        p.quadraticCurveTo(s * 76, -10, s * 66 + sw, 30);
        p.lineTo(s * 26 + sw, 30);
        p.quadraticCurveTo(s * 30, -H * 0.3, s * 40, -H * 0.5);
        p.quadraticCurveTo(s * 36, -H * 0.8, s * 22, -H - 2);
        p.closePath();
        vol(c, p, o, s * 52, -H * 0.4, 56, { gloss: 0.55 });
        if (LOD > 0) {
          const tr = new Path2D();
          tr.moveTo(s * 22, -H - 2);
          tr.quadraticCurveTo(s * 36, -H * 0.8, s * 40, -H * 0.5);
          tr.quadraticCurveTo(s * 30, -H * 0.3, s * 26 + sw, 30);
          strokeP(c, tr, INK, 9);
          strokeP(c, tr, KONGO.trim, 6);
          if (LOD > 1) {
            // silk sheen streaks
            const sh = new Path2D();
            sh.moveTo(s * 60, -H * 0.8);
            sh.quadraticCurveTo(s * 66, -H * 0.4, s * 58, 10);
            strokeP(c, sh, rgba(lt(o, 0.6), 0.35), 4);
          }
        }
      }
      // belt
      const belt = new Path2D();
      belt.moveTo(-70, -14);
      belt.quadraticCurveTo(0, -4, 70, -14);
      belt.lineTo(70, -4);
      belt.quadraticCurveTo(0, 6, -70, -4);
      belt.closePath();
      vol(c, belt, dk(o, 0.1), 0, -8, 60, { lw: 0.9 });
      const knot = ell(30, -6, 8, 6);
      vol(c, knot, dk(o, 0.05), 30, -6, 8);
      const sw = sin(t * 2.6) * 3 + r.lag.x * 0.5;
      tube(c, [28, -2, 30 + sw * 0.5, 14, 26 + sw, 30], 7, dk(o, 0.05), {});
      tube(c, [34, -2, 40 + sw * 0.5, 12, 42 + sw, 26], 7, dk(o, 0.05), {});
      // monogram crown emblem on the robe
      if (LOD > 0) {
        const cx = -56;
        const cy = -H * 0.42;
        const cr = polyline([cx - 9, cy + 5, cx - 10, cy - 5, cx - 5, cy, cx, cy - 8, cx + 5, cy, cx + 10, cy - 5, cx + 9, cy + 5], true);
        vol(c, cr, KONGO.gold, cx, cy, 10, { lw: 0.6, gloss: 1 });
      }
      // gold chains with a banana medallion
      for (let k = 0; k < 2; k++) {
        const ch = new Path2D();
        const dy = k * 12;
        ch.moveTo(-30, -H + 4);
        ch.quadraticCurveTo(0, -H * 0.45 + dy + sin(t * 2) * 1.5, 30, -H + 4);
        strokeP(c, ch, INK, 7);
        strokeP(c, ch, KONGO.gold, 4.5);
        if (LOD > 1) {
          c.save();
          c.setLineDash([3, 3]);
          strokeP(c, ch, dk(KONGO.gold, 0.35), 1.4);
          c.restore();
        }
      }
      const my = -H * 0.42 + 12 + sin(t * 2) * 1.5;
      vol(c, ell(0, my, 12, 12), KONGO.gold, 0, my, 12, { gloss: 1 });
      if (LOD > 0) {
        const bn = new Path2D();
        bn.moveTo(-6, my - 4);
        bn.quadraticCurveTo(-2, my + 8, 7, my + 2);
        bn.quadraticCurveTo(0, my + 3, -3, my - 5);
        bn.closePath();
        fillP(c, bn, '#ffe14a');
        strokeP(c, bn, dk(KONGO.gold, 0.5), 1);
      }
    });
  },
  head: (d) => {
    const { c, e, t, r } = d;
    inHead(d, () => {
      const fx = 6;
      const lagA = clamp(r.lag.x * 0.015, -0.25, 0.25);
      // head with sagittal crest
      const hd = new Path2D();
      hd.moveTo(-40, 10);
      hd.bezierCurveTo(-50, -20, -30, -46, -4, -62);
      hd.bezierCurveTo(10, -66, 30, -54, 44, -30);
      hd.bezierCurveTo(56, -8, 54, 26, 40, 40);
      hd.bezierCurveTo(20, 52, -20, 50, -36, 34);
      hd.closePath();
      vol(c, hd, KONGO.fur, 0, -10, 56);
      furStrokes(c, hd, -4, -30, 40, 24, KONGO.furL, 30, 2, 7, 0.7, -PI / 2);
      // ears
      vol(c, ell(-40, -2, 8, 11), KONGO.skin, -40, -2, 10);
      // face skin
      const face = new Path2D();
      face.moveTo(fx - 28, -20);
      face.bezierCurveTo(fx - 14, -32, fx + 14, -32, fx + 40, -22);
      face.bezierCurveTo(fx + 52, -6, fx + 54, 26, fx + 40, 40);
      face.bezierCurveTo(fx + 20, 52, fx - 16, 50, fx - 28, 34);
      face.bezierCurveTo(fx - 36, 16, fx - 34, -6, fx - 28, -20);
      face.closePath();
      vol(c, face, KONGO.skin, fx + 8, 8, 44);
      if (LOD > 1) {
        const wr = new Path2D();
        wr.moveTo(fx - 18, 6);
        wr.quadraticCurveTo(fx - 22, 18, fx - 14, 28);
        wr.moveTo(fx + 40, 4);
        wr.quadraticCurveTo(fx + 46, 16, fx + 40, 28);
        strokeP(c, wr, rgba(dk(KONGO.skin, 0.45), 0.7), 1.5);
      }
      // deep-set eyes under a heavy brow ridge
      const es: EyeStyle = { iris: '#c0392b', lid: KONGO.skin, pupil: 0.5 };
      const e2 = { ...e, lid: max(e.lid, 0.25) };
      drawEye(c, fx - 6, -10, 9, 9, e2, es, -1, d.blink, t);
      drawEye(c, fx + 24, -10, 9.5, 9.5, e2, es, 1, d.blink, t);
      const ang = clamp(e.brow, -1, 1);
      const ridge = new Path2D();
      ridge.moveTo(fx - 22, -20 - ang * 2);
      ridge.quadraticCurveTo(fx - 6, -30 + ang * 3, fx + 9, -20 + ang * 6);
      ridge.quadraticCurveTo(fx + 24, -30 + ang * 3, fx + 40, -20 - ang * 2);
      ridge.lineTo(fx + 40, -28);
      ridge.quadraticCurveTo(fx + 9, -40, fx - 22, -28);
      ridge.closePath();
      vol(c, ridge, dk(KONGO.skin, 0.25), fx + 9, -26, 30, { lw: 0.9 });
      // big nose with nostrils
      const nose = spline([fx + 2, 4, fx + 12, -4, fx + 22, 4, fx + 24, 14, fx + 12, 18, fx, 14]);
      vol(c, nose, dk(KONGO.skin, 0.12), fx + 12, 8, 14, { lw: 0.8 });
      fillP(c, ell(fx + 6, 12, 3.5, 2.5, 0.4), '#1a1418');
      fillP(c, ell(fx + 18, 12, 3.5, 2.5, -0.4), '#1a1418');
      // wide mouth (gold teeth when grinning)
      drawMouth(c, fx + 12, 30, 36, e, { goldTooth: true });
      // candy cigar in the corner of the mouth
      if (!EXTRAS.noProp && e.open < 0.5) {
        const cx = fx + 28;
        const cy = 30 - e.smile * 6;
        c.save();
        c.translate(cx, cy);
        c.rotate(0.15 + sin(t * 1.5) * 0.05);
        const cg = rrect(0, -4, 34, 8, 4);
        vol(c, cg, '#fff4f4', 17, 0, 17, { lw: 0.9 });
        c.save();
        c.clip(cg);
        const st = new Path2D();
        for (let i = 0; i < 6; i++) {
          st.moveTo(i * 7, -6);
          st.lineTo(i * 7 + 6, 6);
        }
        strokeP(c, st, '#ff4f7b', 3);
        c.restore();
        // sugar sparkles instead of smoke
        if (LOD > 0) for (let i = 0; i < 3; i++) {
          const ph = frac(t * 0.6 + i / 3);
          sparkle(c, 36 + ph * 10 + sin(ph * 9) * 3, -ph * 30, 3 + ph * 2, sin(ph * PI));
        }
        c.restore();
      }
      // crown (tilted, a bit too small)
      if (!EXTRAS.noCrown) {
        c.save();
        c.translate(-2, -58);
        c.rotate(-0.22 + lagA * 0.5 + sin(t * 1.7) * 0.02);
        const cr = new Path2D();
        cr.moveTo(-24, 6);
        cr.lineTo(-27, -18);
        cr.lineTo(-14, -6);
        cr.lineTo(-6, -24);
        cr.lineTo(2, -6);
        cr.lineTo(12, -24);
        cr.lineTo(18, -6);
        cr.lineTo(29, -18);
        cr.lineTo(26, 6);
        cr.quadraticCurveTo(0, 12, -24, 6);
        cr.closePath();
        vol(c, cr, KONGO.gold, 0, -6, 28, { gloss: 1 });
        if (LOD > 0) {
          vol(c, ell(1, 0, 4, 4), '#e8243c', 1, 0, 4, { lw: 0.6, gloss: 1 });
          vol(c, ell(-14, 1, 3, 3), '#2fa0ff', -14, 1, 3, { lw: 0.6, gloss: 1 });
          vol(c, ell(16, 1, 3, 3), '#3fe08a', 16, 1, 3, { lw: 0.6, gloss: 1 });
          for (const [x, y] of [[-27, -18], [-6, -24], [12, -24], [29, -18]]) vol(c, ell(x, y, 3, 3), '#fff2b0', x, y, 3, { lw: 0.5, gloss: 1 });
        }
        c.restore();
      }
    });
  },
  front: (d) => {
    const { c, r } = d;
    // gold rings on the front hand
    if (LOD > 0 && r.aF.h !== 'none') {
      const a = r.aF.a + r.aF.b;
      const p = add(r.wrF, dir(a), 10);
      vol(c, ell(p.x, p.y, 6, 4, -a), KONGO.gold, p.x, p.y, 6, { lw: 0.6, gloss: 1 });
    }
  },
  portrait: { dy: 0.3, zoom: 0.85 },
  crown: 1.6,
};

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

const HUMANOIDS: Partial<Record<CharacterId, Humanoid>> = { rocco, pip, hedda, olle, bruno, purrsula, hootsworth, kongo };

const CRITTERS: CritterId[] = ['bee', 'bat', 'crab', 'parrot', 'squirrel', 'frog', 'duck', 'snail'];
const isCritter = (id: CharacterId): id is CritterId => (CRITTERS as string[]).includes(id);

const NAMES: Record<CharacterId, string> = {
  rocco: 'Rocco',
  pip: 'Pip',
  hedda: 'Hedda',
  olle: 'Olle',
  bruno: 'Bruno',
  purrsula: 'Countess Purrsula',
  hootsworth: 'Professor Hootsworth',
  kongo: 'King Kongo',
  bee: 'Bee',
  bat: 'Bat',
  crab: 'Crab',
  parrot: 'Parrot',
  squirrel: 'Squirrel',
  frog: 'Frog',
  duck: 'Duck',
  snail: 'Snail',
};

/** Display name (same in every language). */
export function characterName(id: CharacterId): string {
  return NAMES[id];
}

/** i18n keys (owned by the UI string tables) describing each hero. */
export const HERO_BLURB_KEYS: Record<HeroId, string> = {
  rocco: 'hero.rocco.desc',
  pip: 'hero.pip.desc',
  hedda: 'hero.hedda.desc',
  olle: 'hero.olle.desc',
};

/** Height in px of the character at scale 1 (feet to top of head/hat). */
export function characterHeight(id: CharacterId): number {
  if (isCritter(id)) return 60;
  return HUMANOIDS[id]?.h ?? 200;
}

/** Width in px of the character's bounding box at scale 1. */
export function characterWidth(id: CharacterId): number {
  if (isCritter(id)) return 64;
  return HUMANOIDS[id]?.w ?? 120;
}

/**
 * 'carry' pose: y offset (negative, relative to the ground point passed to
 * drawCharacter) of the top of the raised hands at the given scale. The
 * paddle's bottom edge should sit at groundY + carryHandsY(id, scale). The
 * hands stay at this exact height in every frame of the carry cycle.
 */
export function carryHandsY(id: HeroId, scale: number): number {
  const def = HUMANOIDS[id];
  return (def ? def.carryTop : -190) * scale;
}

function poseCtx(def: Humanoid, id: CharacterId, opts: CharacterDrawOpts): PoseCtx {
  return { B: def.B, seed: hashStr(id), kind: def.kind, speed: opts.speed ?? 0, reach: def.carryTop + def.handR * 2.05 };
}

function drawHumanoid(c: C, def: Humanoid, id: CharacterId, opts: CharacterDrawOpts): void {
  const pc = poseCtx(def, id, opts);
  const t = opts.t;
  const po = poseOf(opts.pose, t, pc);
  const prev = poseOf(opts.pose, t - 0.09, pc);
  if (PORTRAIT) {
    for (const o of [po, prev]) {
      if (o.aF.a > 0.4 && o.aF.a < 2.2) o.aF = { a: 0.25, b: 0.3, h: 'relaxed' };
      if (o.aB.a > 0.4 && o.aB.a < 2.2) o.aB = { a: -0.2, b: 0.3, h: 'relaxed' };
    }
  }
  const r = buildRig(po, def.B, prev);
  const e = po.ex;
  if (opts.lookX !== undefined) e.lx = opts.lookX;
  if (opts.lookY !== undefined) e.ly = opts.lookY;
  if (opts.mouthOpen !== undefined) e.open = clamp(opts.mouthOpen, 0, 1);
  if ((opts.flash ?? 0) > 0.5 && def.kind === 'boss' && (opts.pose === 'taunt' || opts.pose === 'idle' || opts.pose === 'throw')) {
    e.brow = 1;
    e.smile = -0.3;
    e.grit = true;
    e.teeth = true;
    r.fx.anger = true;
  }
  const d: DC = { c, r, t, outfit: opts.tint ?? def.outfit, e, blink: blinkAt(t, pc.seed), opts, pose: opts.pose };
  INK = def.ink;
  c.lineJoin = 'round';
  c.lineCap = 'round';
  // soft contact shadow
  const shW = def.w * 0.42 * (1 - r.air * 0.4);
  const sx = r.hip.x * 0.5;
  c.save();
  c.scale(1, 0.2);
  const sg = c.createRadialGradient(sx, 0, 0, sx, 0, shW);
  sg.addColorStop(0, `rgba(10,5,20,${(0.38 * (1 - r.air * 0.5)).toFixed(3)})`);
  sg.addColorStop(1, 'rgba(10,5,20,0)');
  c.fillStyle = sg;
  c.beginPath();
  c.arc(sx, 0, shW, 0, TAU);
  c.fill();
  c.restore();
  c.save();
  if (r.rot) c.rotate(r.rot);
  if (r.fx.stars) dizzyRing(c, r.head.x, r.head.y - def.B.headR * def.crown, def.B.headR * 1.1, t, false);
  if (def.back) def.back(d);
  const as = def.arm(d);
  const ls = def.leg(d);
  drawArm(c, r.shB, r.elB, r.wrB, r.aB, as);
  drawLeg(c, r.hipB, r.knB, r.anB, ls);
  drawShoe(c, r.anB, r.fB.r, def.shoe, t, 1);
  drawLeg(c, r.hipF, r.knF, r.anF, ls);
  drawShoe(c, r.anF, r.fF.r, def.shoe, t, 0);
  def.torso(d);
  const armFirst = r.reach !== 0 || (r.wrF.y < r.head.y + def.B.headR * 0.2 && abs(r.wrF.x - r.head.x) < def.B.headR * 1.25);
  if (armFirst) drawArm(c, r.shF, r.elF, r.wrF, r.aF, as);
  def.head(d);
  if (!armFirst) drawArm(c, r.shF, r.elF, r.wrF, r.aF, as);
  if (def.front) def.front(d);
  drawFx(d, def);
  c.restore();
}

function drawFx(d: DC, def: Humanoid): void {
  const { c, r, t } = d;
  const hr = def.B.headR;
  const fx = r.fx;
  if (fx.stars) dizzyRing(c, r.head.x, r.head.y - hr * def.crown, hr * 1.1, t, true);
  if (fx.sparkle && LOD > 0) {
    for (let i = 0; i < 5; i++) {
      const ph = frac(t * 0.9 + i * 0.23);
      const a = i * 2.4;
      const rr = hr * (1.4 + ph * 0.8);
      sparkle(c, r.head.x + cos(a) * rr, r.head.y - hr * 0.2 + sin(a) * rr * 0.8, 6 + 4 * sin(ph * PI), sin(ph * PI));
    }
  }
  if (fx.tears) {
    for (let i = 0; i < 2; i++) {
      const ph = frac(t * 0.8 + i * 0.5);
      const s = r.headRot;
      const ox = (i ? 0.45 : -0.1) * hr;
      const tx = r.head.x + cos(s) * ox + ph * (i ? 6 : -6);
      const ty = r.head.y + sin(s) * ox + hr * 0.2 + ph * hr * 0.9;
      const p = new Path2D();
      p.moveTo(tx, ty - 6);
      p.quadraticCurveTo(tx + 4.5, ty + 1, tx, ty + 4);
      p.quadraticCurveTo(tx - 4.5, ty + 1, tx, ty - 6);
      c.save();
      c.globalAlpha *= 1 - ph * 0.6;
      vol(c, p, '#8fd6ff', tx, ty, 5, { lw: 0.5, gloss: 1 });
      c.restore();
    }
  }
  if (fx.sweat) {
    const p = new Path2D();
    const sx = r.head.x - hr * 0.9;
    const sy = r.head.y - hr * 0.6;
    p.moveTo(sx, sy - 7);
    p.quadraticCurveTo(sx + 5, sy + 2, sx, sy + 4);
    p.quadraticCurveTo(sx - 5, sy + 2, sx, sy - 7);
    vol(c, p, '#a6e2ff', sx, sy, 5, { lw: 0.6, gloss: 1 });
  }
  if (fx.anger) {
    const ax = r.head.x + hr * 0.75;
    const ay = r.head.y - hr * 0.85;
    const k = 1 + sin(t * 14) * 0.12;
    const p = new Path2D();
    for (let i = 0; i < 4; i++) {
      const a = (i * PI) / 2 + PI / 4;
      const ox = ax + cos(a) * 5 * k;
      const oy = ay + sin(a) * 5 * k;
      p.moveTo(ox + cos(a + PI / 2) * 4 * k, oy + sin(a + PI / 2) * 4 * k);
      p.quadraticCurveTo(ox - cos(a) * 3, oy - sin(a) * 3, ox + cos(a - PI / 2) * 4 * k, oy + sin(a - PI / 2) * 4 * k);
    }
    strokeP(c, p, '#ff2d3c', 3.2);
  }
  if (fx.smoke && LOD > 0) {
    for (let i = 0; i < 3; i++) {
      const ph = frac(t * 0.5 + i / 3);
      const sx = r.head.x + sin(ph * 6 + i) * 6;
      const sy = r.head.y - hr * 1.1 - ph * 40;
      c.save();
      c.globalAlpha *= (1 - ph) * 0.6;
      fillP(c, ell(sx, sy, 6 + ph * 10, 5 + ph * 8), '#c8c3cc');
      c.restore();
    }
  }
  if (fx.notes && LOD > 0) {
    for (let i = 0; i < 2; i++) {
      const ph = frac(t * 0.6 + i * 0.5);
      const nx = r.head.x + (i ? 1 : -1) * hr * (1.2 + ph * 0.3) + sin(ph * 8) * 4;
      const ny = r.head.y - hr * 0.6 - ph * 40;
      c.save();
      c.globalAlpha *= sin(ph * PI);
      fillP(c, ell(nx, ny, 4.2, 3.2, -0.4), '#ffe46b');
      strokeP(c, polyline([nx + 3.5, ny - 1, nx + 3.5, ny - 15, nx + 9, ny - 12]), '#ffe46b', 2);
      c.restore();
    }
  }
  if (fx.swoosh > 0 && LOD > 0) {
    const k = fx.swoosh;
    const p = new Path2D();
    const R = def.B.upper + def.B.fore + 10;
    p.arc(r.sh.x, r.sh.y, R, -PI * 0.9 + k * 1.4, -PI * 0.9 + k * 1.4 + 1.6);
    c.save();
    c.globalAlpha *= 1 - k;
    strokeP(c, p, '#ffffff', 5);
    c.restore();
  }
  if (fx.speed && LOD > 0) {
    c.save();
    c.globalAlpha *= 0.5;
    const p = new Path2D();
    for (let i = 0; i < 4; i++) {
      const ph = frac(t * 2.2 + i * 0.27);
      const y = r.hip.y - 50 + i * 22;
      const x = r.hip.x - 40 - ph * 60;
      p.moveTo(x, y);
      p.lineTo(x - 22, y);
    }
    strokeP(c, p, '#ffffff', 2.2);
    c.restore();
  }
}

/** level of detail for an effective on-screen scale */
function lodFor(s: number): number {
  return s < 0.42 ? 0 : s < 0.75 ? 1 : 2;
}

/** drawCharacter with cutscene-only extras (glasses off, no props, hairball...). */
export function drawCharacterEx(ctx: AnyCtx, id: CharacterId, x: number, y: number, opts: CharacterDrawOpts, extras: DrawExtras): void {
  EXTRAS = extras;
  try {
    drawCharacter(ctx, id, x, y, opts);
  } finally {
    EXTRAS = {};
  }
}

/** Draw a character. (x, y) is the ground point between the feet (critters: body centre). */
export function drawCharacter(ctx: AnyCtx, id: CharacterId, x: number, y: number, opts: CharacterDrawOpts): void {
  const c = ctx as C;
  const s = opts.scale ?? 1;
  if (!(s > 0)) return;
  c.save();
  c.translate(x, y);
  c.scale(s * (opts.facing ?? 1), s);
  const m = c.getTransform();
  FLASH = clamp(opts.flash ?? 0, 0, 1);
  LOD = Math.min(lodFor(Math.hypot(m.c, m.d)), EXTRAS.maxLod ?? 2);
  const def = HUMANOIDS[id];
  if (def) drawHumanoid(c, def, id, opts);
  else drawCritter(c, id as CritterId, opts);
  FLASH = 0;
  c.restore();
}

/** Head-and-shoulders portrait that fits a size x size box centred on (cx, cy). */
export function drawPortrait(ctx: AnyCtx, id: CharacterId, cx: number, cy: number, size: number, opts: CharacterDrawOpts, extras?: DrawExtras): void {
  if (extras) {
    EXTRAS = extras;
    try {
      drawPortrait(ctx, id, cx, cy, size, opts);
    } finally {
      EXTRAS = {};
    }
    return;
  }
  const c = ctx as C;
  c.save();
  c.beginPath();
  c.rect(cx - size / 2, cy - size / 2, size, size);
  c.clip();
  const def = HUMANOIDS[id];
  const facing = opts.facing ?? 1;
  if (def) {
    const B = def.B;
    const r = buildRig(poseOf('idle', 0, poseCtx(def, id, opts)), B, null);
    const s = (size / (B.headR * 3.1)) * def.portrait.zoom;
    const hx = r.head.x * facing;
    const hy = r.head.y + B.headR * def.portrait.dy;
    const ok: Pose[] = ['talk', 'idle', 'sad', 'dizzy', 'hit', 'taunt', 'victory', 'defeat'];
    const pose: Pose = ok.includes(opts.pose) ? opts.pose : opts.pose === 'cheer' || opts.pose === 'dance' ? 'victory' : 'idle';
    PORTRAIT = true;
    try {
      drawCharacter(c, id, cx - hx * s, cy - hy * s, { ...opts, facing, pose, scale: s });
    } finally {
      PORTRAIT = false;
    }
  } else {
    drawCharacter(c, id, cx, cy + size * 0.05, { ...opts, facing, scale: (size / 60) * 0.8 });
  }
  c.restore();
}

// ---------------------------------------------------------------------------
// Critters (drawn around their body centre, ~60 px at scale 1)
// ---------------------------------------------------------------------------

interface CK {
  c: C;
  t: number;
  e: Expr;
  blink: number;
  /** wing phase -1..1 */
  flap: number;
  /** walk phase (radians) */
  step: number;
  pose: Pose;
  moving: boolean;
  outfit?: string;
}

/** simple membrane / feather wing anchored at (x,y); k = flap -1..1 */
function bugWing(c: C, x: number, y: number, len: number, wid: number, k: number, back: boolean): void {
  c.save();
  c.translate(x, y);
  c.rotate(-0.9 - k * 0.7 + (back ? -0.25 : 0));
  c.scale(1, 0.55 + abs(k) * 0.45);
  const p = ell(len * 0.5, 0, len * 0.5, wid);
  c.fillStyle = back ? 'rgba(200,235,255,0.45)' : 'rgba(225,245,255,0.6)';
  c.fill(p);
  strokeP(c, p, rgba('#3b4a6a', 0.85), 1.6);
  if (LOD > 0) {
    const v = new Path2D();
    v.moveTo(2, 0);
    v.quadraticCurveTo(len * 0.5, -wid * 0.2, len * 0.9, -wid * 0.1);
    v.moveTo(len * 0.3, 0);
    v.lineTo(len * 0.55, wid * 0.6);
    strokeP(c, v, rgba('#3b4a6a', 0.5), 0.9);
    strokeP(c, polyline([len * 0.3, -wid * 0.5, len * 0.6, -wid * 0.7]), rgba('#ffffff', 0.9), 1.5);
  }
  c.restore();
}

function critterEyes(k: CK, x1: number, x2: number, y: number, r1: number, r2: number, st: EyeStyle): void {
  drawEye(k.c, x1, y, r1, r1 * 1.1, k.e, st, -1, k.blink, k.t);
  drawEye(k.c, x2, y, r2, r2 * 1.1, k.e, st, 1, k.blink, k.t);
}

function drawBee(k: CK): void {
  const { c, t } = k;
  const body = ell(0, 2, 22, 18);
  bugWing(c, -2, -12, 26, 9, sin(t * 60), true);
  // stinger
  fillP(c, polyline([-20, 4, -31, 7, -20, 10], true), '#2a2230');
  vol(c, body, '#ffd23a', 0, 2, 22);
  c.save();
  c.clip(body);
  const st = new Path2D();
  for (const x of [-12, 0]) {
    st.moveTo(x - 3, -20);
    st.quadraticCurveTo(x + 3, 2, x - 3, 24);
    st.lineTo(x + 4, 24);
    st.quadraticCurveTo(x + 10, 2, x + 4, -20);
    st.closePath();
  }
  fillP(c, st, '#2a2230');
  furStrokes(c, body, 0, 2, 20, 16, '#7a5a10', 24, 5, 3, 0.5, -PI / 2);
  c.restore();
  strokeP(c, body, INK, LW);
  // head
  const hd = ell(18, -6, 14, 13);
  vol(c, hd, '#ffd23a', 18, -6, 14);
  // antennae
  const an = new Path2D();
  an.moveTo(16, -18);
  an.quadraticCurveTo(14, -30, 8 + sin(t * 5) * 2, -32);
  an.moveTo(24, -17);
  an.quadraticCurveTo(28, -30, 32 + sin(t * 5 + 1) * 2, -31);
  strokeP(c, an, INK, 2);
  fillP(c, ell(8 + sin(t * 5) * 2, -32, 2.6, 2.6), INK);
  fillP(c, ell(32 + sin(t * 5 + 1) * 2, -31, 2.6, 2.6), INK);
  // tiny sunglasses
  const gl = new Path2D();
  gl.moveTo(10, -10);
  gl.lineTo(30, -10);
  gl.quadraticCurveTo(31, -3, 26, -3);
  gl.quadraticCurveTo(21, -3, 20, -8);
  gl.quadraticCurveTo(18, -2, 13, -3);
  gl.quadraticCurveTo(9, -4, 10, -10);
  gl.closePath();
  if (k.e.eye === 'open') {
    vol(c, gl, '#14141c', 20, -7, 10, { gloss: 1, lw: 0.6 });
    if (LOD > 0) strokeP(c, polyline([12, -8, 15, -8]), rgba('#9fd0ff', 0.9), 1.2);
  } else critterEyes(k, 14, 25, -7, 4.2, 4.6, { iris: '#3a2a10', lid: '#ffd23a' });
  drawMouth(c, 24, 2, 8, k.e);
  blush(c, 28, 0, 4, 0.5);
  // little legs
  const lg = new Path2D();
  for (let i = 0; i < 3; i++) {
    const x = -6 + i * 8;
    lg.moveTo(x, 18);
    lg.lineTo(x - 2 + sin(t * 8 + i) * 2, 26);
  }
  strokeP(c, lg, INK, 2);
  bugWing(c, 4, -14, 28, 10, sin(t * 60 + 0.5), false);
}

function drawBat(k: CK): void {
  const { c } = k;
  const f = k.flap;
  const wingP = (s: number): Path2D => {
    const p = new Path2D();
    const up = -f * 22;
    p.moveTo(s * 6, -4);
    p.quadraticCurveTo(s * 20, -16 + up * 0.6, s * 40, -10 + up);
    p.quadraticCurveTo(s * 38, -2 + up * 0.6, s * 42, 6 + up * 0.5);
    p.quadraticCurveTo(s * 32, 2 + up * 0.3, s * 30, 12 + up * 0.3);
    p.quadraticCurveTo(s * 20, 6, s * 16, 14);
    p.quadraticCurveTo(s * 10, 6, s * 6, 8);
    p.closePath();
    return p;
  };
  vol(c, wingP(-1), '#5a4478', -24, 0, 26);
  const body = ell(0, 4, 15, 16);
  vol(c, body, '#6d5590', 0, 4, 16);
  furStrokes(c, body, 0, 6, 12, 12, '#3a2a50', 14, 2, 3, 0.5);
  // ears
  for (const s of [-1, 1]) {
    const p = polyline([s * 3 + 4, -12, s * 9 + 6, -30, s * 14 + 4, -8], true);
    vol(c, p, '#6d5590', s * 9 + 4, -16, 10);
    fillP(c, polyline([s * 4.5 + 4, -12, s * 9 + 6, -25, s * 12 + 4, -10], true), '#e49ab8');
  }
  // headphones (DJ bat)
  const hp = new Path2D();
  hp.moveTo(-8, -6);
  hp.quadraticCurveTo(4, -24, 16, -6);
  strokeP(c, hp, INK, 5);
  strokeP(c, hp, '#ff3d8b', 3);
  vol(c, rrect(-12, -8, 6, 10, 2.5), '#2b2b36', -9, -3, 6, { lw: 0.8, gloss: 0.8 });
  vol(c, rrect(14, -8, 6, 10, 2.5), '#2b2b36', 17, -3, 6, { lw: 0.8, gloss: 0.8 });
  critterEyes(k, -1, 9, 0, 4.5, 5, { iris: '#ffb020', lid: '#6d5590' });
  drawMouth(c, 6, 10, 8, k.e, { fangs: true });
  if (k.e.open < 0.06 && LOD > 0) fillP(c, polyline([3, 10, 4.5, 14, 6, 10.5], true), '#ffffff');
  vol(c, wingP(1), '#6d5590', 24, 0, 26);
  if (LOD > 1) {
    const bones = new Path2D();
    const up = -f * 22;
    bones.moveTo(8, -2);
    bones.lineTo(30, 12 + up * 0.3);
    bones.moveTo(8, -2);
    bones.lineTo(16, 14);
    strokeP(c, bones, rgba('#2a1c40', 0.6), 1.2);
  }
  // feet
  strokeP(c, polyline([-4, 18, -5, 24, -2, 25]), INK, 1.8);
  strokeP(c, polyline([4, 18, 4, 24, 7, 25]), INK, 1.8);
}

function drawCrab(k: CK): void {
  const { c, t } = k;
  const col = '#ec5a3c';
  const snap = k.moving ? abs(sin(t * 6)) : abs(sin(t * 2)) * 0.5;
  // legs (scuttling sideways)
  const lg = new Path2D();
  for (let i = 0; i < 3; i++) {
    for (const s of [-1, 1]) {
      const ph = t * 12 + i * 1.3 + (s > 0 ? PI : 0);
      const lift = k.moving ? max(0, sin(ph)) * 4 : 0;
      const bx = s * (10 + i * 5);
      lg.moveTo(bx, 6);
      lg.quadraticCurveTo(bx + s * 10, 2 - lift, bx + s * 13, 18 - lift);
    }
  }
  strokeP(c, lg, INK, 5.5);
  strokeP(c, lg, dk(col, 0.1), 3);
  // claws
  const claw = (s: number): void => {
    c.save();
    c.translate(s * 24, 0);
    c.rotate(s * 0.35 + sin(t * 3 + s) * 0.1);
    tube(c, [0, 0, s * 6, -8], 5, col, {});
    c.translate(s * 8, -15);
    const lo = spline([-7, 0, s * 4, -6, 8, 0, 4, 8, -4, 8]);
    vol(c, lo, col, 0, 2, 9);
    c.save();
    c.rotate(-s * snap * 0.6);
    const up = spline([-6, -2, -2, -14, 6, -12, 7, -3]);
    vol(c, up, lt(col, 0.1), 0, -7, 8);
    c.restore();
    c.restore();
  };
  claw(-1);
  const body = spline([-24, 4, -18, -10, 0, -14, 18, -10, 24, 4, 12, 14, -12, 14]);
  vol(c, body, col, 0, 0, 24);
  if (LOD > 1) for (let i = 0; i < 5; i++) fillP(c, ell(-12 + i * 6, -6 + (i % 2) * 3, 1.6, 1.2), lt(col, 0.35));
  // eye stalks
  for (const [x, s] of [[-6, -1], [8, 1]] as const) {
    const sw = sin(t * 2.5 + x) * 1.5;
    tube(c, [x, -10, x + sw, -20], 3.5, col, {});
    const eh = ell(x + sw, -24, 6.5, 7.5);
    vol(c, eh, '#ffffff', x + sw, -24, 7, { lw: 0.9 });
    drawEye(c, x + sw, -24, 5.5, 6.5, k.e, { iris: '#202030', lid: col }, s, k.blink, t);
  }
  // monocle on the near eye
  if (LOD > 0) {
    const mx = 8 + sin(t * 2.5 + 8) * 1.5;
    strokeP(c, ell(mx, -24, 8, 8), '#f2c037', 2);
    const ch = new Path2D();
    ch.moveTo(mx + 6, -19);
    ch.quadraticCurveTo(mx + 10, -6, mx + 4, 0);
    strokeP(c, ch, '#f2c037', 1);
  }
  drawMouth(c, 2, 4, 10, k.e);
  blush(c, -12, 2, 4, 0.4);
  blush(c, 16, 2, 4, 0.4);
  claw(1);
}

function drawParrot(k: CK): void {
  const { c, t } = k;
  const f = k.flap;
  const green = '#2fbf5a';
  const wing = (back: boolean): void => {
    c.save();
    c.translate(-2, -4);
    c.rotate(-0.4 - f * 0.9 + (back ? -0.3 : 0));
    const p = new Path2D();
    p.moveTo(0, 0);
    p.quadraticCurveTo(-10, -18, -30, -20);
    p.lineTo(-24, -12);
    p.lineTo(-32, -10);
    p.lineTo(-24, -4);
    p.lineTo(-28, 2);
    p.quadraticCurveTo(-12, 6, 0, 6);
    p.closePath();
    vol(c, p, back ? dk('#2a7de1', 0.2) : '#2a7de1', -14, -6, 18);
    if (!back && LOD > 0) fillP(c, spline([-4, 0, -14, -12, -22, -14, -12, -2]), '#f2d03a');
    c.restore();
  };
  wing(true);
  // tail feathers
  const tl = new Path2D();
  tl.moveTo(-12, 8);
  tl.lineTo(-34, 22 + f * 2);
  tl.lineTo(-30, 26 + f * 2);
  tl.lineTo(-10, 14);
  tl.closePath();
  vol(c, tl, '#e8323c', -22, 16, 14);
  const body = spline([-14, 10, -10, -8, 4, -14, 16, -6, 14, 12, 2, 18]);
  vol(c, body, '#e8323c', 2, 4, 18);
  const hd = ell(12, -16, 13, 12);
  vol(c, hd, '#e8323c', 12, -16, 13);
  furStrokes(c, hd, 12, -16, 10, 9, '#8a1020', 10, 4, 3, 0.4);
  // white face patch + eye
  fillP(c, ell(16, -16, 7, 6), '#ffffff');
  drawEye(c, 16, -17, 4.6, 5, k.e, { iris: '#ffcc33', lid: '#ffffff' }, 1, k.blink, t);
  // hooked beak
  const bk = new Path2D();
  bk.moveTo(20, -20);
  bk.quadraticCurveTo(32, -22, 31, -8);
  bk.quadraticCurveTo(27, -12, 22, -9);
  bk.closePath();
  vol(c, bk, '#f4e9d8', 26, -14, 7, { gloss: 0.5 });
  const lo = polyline([21, -10, 27, -8 + k.e.open * 5, 21, -6], true);
  vol(c, lo, '#2a2430', 24, -8, 4, { lw: 0.6 });
  // pirate eyepatch on the far side + hat
  if (LOD > 0) {
    strokeP(c, polyline([2, -24, 22, -10]), '#151515', 1.6);
    vol(c, ell(5, -18, 4, 4.5), '#151515', 5, -18, 4, { lw: 0.5 });
  }
  c.save();
  c.translate(9, -27);
  c.rotate(-0.15 + sin(t * 3) * 0.05);
  const hat = new Path2D();
  hat.moveTo(-14, 2);
  hat.quadraticCurveTo(-10, -10, 0, -11);
  hat.quadraticCurveTo(10, -10, 14, 2);
  hat.quadraticCurveTo(0, -3, -14, 2);
  hat.closePath();
  vol(c, hat, '#1c1a24', 0, -4, 14, { gloss: 0.4 });
  if (LOD > 0) {
    fillP(c, ell(0, -5, 2.6, 2.3), '#ffffff');
    strokeP(c, polyline([-2, -1, 2, -1]), '#ffffff', 1);
  }
  c.restore();
  // feet
  strokeP(c, polyline([-2, 16, -4, 24, 0, 25]), '#7a6a6a', 2.2);
  strokeP(c, polyline([6, 16, 6, 24, 10, 25]), '#7a6a6a', 2.2);
  wing(false);
  void green;
}

function drawSquirrel(k: CK): void {
  const { c, t } = k;
  const fur = '#c46a2e';
  const fly = k.pose === 'fly';
  // bushy tail
  const tw = sin(t * 3) * 0.15;
  c.save();
  c.translate(-12, 8);
  c.rotate(fly ? -1.2 + tw : -0.2 + tw);
  const tp = spline([0, 0, -18, -6, -26, -26, -16, -44, 0, -40, -6, -26, 4, -12]);
  vol(c, tp, fur, -12, -22, 24);
  furStrokes(c, tp, -12, -22, 12, 18, dk(fur, 0.4), 18, 3, 5, 0.45, -PI / 2);
  fillP(c, spline([-14, -40, -4, -38, -8, -30]), lt(fur, 0.4));
  c.restore();
  if (fly) {
    // gliding membrane
    const m = spline([-18, -2, 0, -8, 20, -2, 22, 12, 0, 8, -20, 12]);
    vol(c, m, dk(fur, 0.1), 0, 2, 22);
  }
  const body = spline([-12, 14, -12, -2, 0, -10, 12, -4, 12, 14, 0, 18]);
  vol(c, body, fur, 0, 4, 16);
  fillP(c, ell(4, 6, 6, 9), '#f6dcb8');
  const hd = ell(8, -14, 13, 12);
  vol(c, hd, fur, 8, -14, 13);
  for (const [x, s] of [[0, 0.9], [14, 1]] as const) {
    const ear = polyline([x - 4, -22, x - 1, -34 * s + 2, x + 4, -24], true);
    vol(c, ear, fur, x, -26, 6);
  }
  fillP(c, ell(14, -8, 7, 5), '#f6dcb8');
  critterEyes(k, 6, 16, -16, 4, 4.6, { iris: '#3a2412', lid: fur });
  fillP(c, ell(21, -10, 2.4, 1.8), '#2a1a14');
  drawMouth(c, 16, -5, 7, k.e);
  if (LOD > 0) {
    fillP(c, rrect(14, -4, 4, 3.5, 1), '#ffffff');
    strokeP(c, polyline([16, -4, 16, -0.5]), '#bbbbbb', 0.6);
  }
  // aviator goggles on the forehead
  strokeP(c, polyline([-4, -20, 20, -22]), '#6a3a1a', 2.5);
  for (const x of [5, 14]) {
    vol(c, ell(x, -23, 4.5, 4), '#b8c2cc', x, -23, 4.5, { gloss: 1, lw: 0.8 });
    fillP(c, ell(x, -23, 2.8, 2.4), rgba('#7fd8ff', 0.9));
  }
  // acorn in the paws
  if (!fly) {
    const ax = 16;
    const ay = 4;
    vol(c, ell(ax, ay + 2, 4.5, 5.5), '#b47a3a', ax, ay + 2, 5, { lw: 0.8, gloss: 0.4 });
    vol(c, spline([ax - 5, ay - 1, ax, ay - 5, ax + 5, ay - 1, ax, ay]), '#6a4426', ax, ay - 2, 5, { lw: 0.8 });
    vol(c, ell(ax - 3, ay + 3, 3, 3), fur, ax - 3, ay + 3, 3, { lw: 0.8 });
  }
  // feet
  const st = k.moving ? sin(k.step) * 3 : 0;
  vol(c, ell(-4 + st, 18, 6, 3), dk(fur, 0.1), -4, 18, 6, { lw: 0.8 });
  vol(c, ell(6 - st, 18, 6, 3), dk(fur, 0.1), 6, 18, 6, { lw: 0.8 });
}

function drawFrog(k: CK): void {
  const { c, t } = k;
  const g = '#5bc24a';
  const hop = k.pose === 'walk' || k.pose === 'run' ? max(0, sin(k.step)) : 0;
  // back legs
  for (const s of [-1, 1]) {
    const ext = hop * 10;
    const p = spline([s * 8 - 6, 8, s * 18 - 6, 6 + ext * 0.3, s * 22 - 4, 16 + ext, s * 10 - 6, 18 + ext * 0.5]);
    vol(c, p, dk(g, s < 0 ? 0.15 : 0), s * 14 - 6, 12, 12);
    vol(c, ell(s * 18 - 2, 19 + ext, 8, 3), '#f0b030', s * 18, 19, 8, { lw: 0.8 });
  }
  const body = spline([-18, 12, -16, -6, 0, -12, 18, -6, 20, 10, 0, 18]);
  vol(c, body, g, 0, 2, 20);
  fillP(c, ell(4, 8, 12, 8), '#e8f5b0');
  if (LOD > 1) for (let i = 0; i < 4; i++) fillP(c, ell(-10 + i * 5, -4 + (i % 2) * 4, 2, 1.6), dk(g, 0.3));
  // bulging eyes
  for (const [x, s] of [[-4, -1], [12, 1]] as const) {
    const eb = ell(x, -12, 8, 8);
    vol(c, eb, g, x, -12, 8);
    drawEye(c, x, -12, 5.5, 6, k.e, { iris: '#ffb020', lid: g, pupil: 0.6 }, s, k.blink, t);
  }
  drawMouth(c, 8, 4, 18, { ...k.e, smile: max(0.5, k.e.smile) });
  blush(c, -8, 2, 4, 0.5);
  blush(c, 20, 2, 4, 0.5);
  // propeller beanie
  c.save();
  c.translate(4, -20);
  const cap = new Path2D();
  cap.moveTo(-10, 0);
  cap.quadraticCurveTo(0, -12, 10, 0);
  cap.closePath();
  vol(c, cap, '#e8323c', 0, -4, 10);
  c.save();
  c.clip(cap);
  fillP(c, polyline([-3, 0, -1, -12, 1, -12, 3, 0], true), '#ffd23a');
  fillP(c, polyline([-10, 0, -8, -6, -5, 0], true), '#2a7de1');
  fillP(c, polyline([5, 0, 8, -6, 10, 0], true), '#2a7de1');
  c.restore();
  strokeP(c, polyline([0, -8, 0, -14]), INK, 1.5);
  const sp = t * (k.pose === 'fly' ? 40 : 6);
  const bl = abs(cos(sp)) * 12;
  vol(c, ell(0, -15, bl + 1, 2), '#2fbfe0', 0, -15, 12, { lw: 0.8 });
  vol(c, ell(0, -15, 1.8, 1.8), '#ffd23a', 0, -15, 2, { lw: 0.5 });
  c.restore();
  // front arms
  strokeP(c, polyline([-6, 10, -8, 18]), INK, 5);
  strokeP(c, polyline([-6, 10, -8, 18]), g, 3);
  strokeP(c, polyline([14, 10, 16, 18]), INK, 5);
  strokeP(c, polyline([14, 10, 16, 18]), g, 3);
}

function drawDuck(k: CK): void {
  const { c, t } = k;
  const y = '#ffdf3a';
  const f = k.flap;
  const waddle = k.moving ? sin(k.step) * 0.12 : 0;
  c.rotate(waddle);
  // feet
  const st = k.moving ? sin(k.step) * 4 : 0;
  vol(c, spline([-8 + st, 18, 2 + st, 18, 6 + st, 22, -8 + st, 22]), '#ff8a1e', -2, 20, 8, { lw: 0.8 });
  vol(c, spline([2 - st, 18, 12 - st, 18, 16 - st, 22, 2 - st, 22]), '#ff8a1e', 8, 20, 8, { lw: 0.8 });
  const body = spline([-20, 4, -22, -6, -12, -6, 6, -4, 18, 4, 12, 16, -8, 18]);
  vol(c, body, y, -2, 6, 20);
  // swim ring
  const ring = ell(-1, 10, 22, 7);
  vol(c, ring, '#ff4f5e', -1, 10, 22, { gloss: 0.7 });
  if (LOD > 0) {
    c.save();
    c.clip(ring);
    for (const x of [-14, 4]) fillP(c, rrect(x, 2, 8, 18, 1), '#ffffff');
    c.restore();
    fillP(c, ell(-1, 9, 14, 3), dk('#ff4f5e', 0.5));
  }
  // wing
  c.save();
  c.translate(-6, 0);
  c.rotate(-0.2 - f * 0.8);
  vol(c, spline([0, 0, -14, -6, -18, 2, -8, 6]), dk(y, 0.08), -8, 0, 10);
  c.restore();
  const hd = ell(10, -14, 12, 11);
  vol(c, hd, y, 10, -14, 12);
  drawEye(c, 13, -16, 4.2, 4.8, k.e, { iris: '#2a5ad8', lid: y }, 1, k.blink, t);
  drawEye(c, 5, -16, 3.4, 4.2, k.e, { iris: '#2a5ad8', lid: y }, -1, k.blink, t);
  // bill
  const op = k.e.open;
  vol(c, spline([16, -10, 30, -10, 32, -6, 18, -6]), '#ff9a1e', 24, -8, 8, { lw: 0.9, gloss: 0.4 });
  vol(c, spline([16, -6, 28, -6 + op * 4, 26, -2 + op * 5, 16, -3]), '#ff7a10', 22, -4, 6, { lw: 0.9 });
  // sailor hat
  c.save();
  c.translate(8, -24);
  c.rotate(-0.15);
  vol(c, spline([-10, 2, -8, -5, 8, -5, 10, 2, 0, 4]), '#ffffff', 0, -1, 10, { lw: 0.9 });
  strokeP(c, polyline([-9, 0, 9, 0]), '#2a5ad8', 2);
  c.restore();
}

function drawSnail(k: CK): void {
  const { c, t } = k;
  const skin = '#9ad06a';
  const sq = k.moving ? sin(k.step * 0.5) * 0.06 : 0;
  // foot / body
  const body = spline([-24, 16, -10, 10, 12, 8, 22, -4, 28, -18, 34, -14, 30, 2, 26, 14, 10, 20, -20, 20]);
  c.save();
  c.scale(1 + sq, 1 - sq);
  vol(c, body, skin, 4, 8, 28);
  if (LOD > 1) strokeP(c, polyline([-18, 18, 10, 18]), rgba(dk(skin, 0.4), 0.6), 1.2);
  // backpack straps over the shell
  // shell
  const sh = ell(-4, -2, 18, 17);
  vol(c, sh, '#d9935a', -4, -2, 18);
  const sp = new Path2D();
  for (let i = 0; i <= 40; i++) {
    const a = i * 0.35;
    const r = 15 * (1 - i / 44);
    const x = -4 + cos(a) * r;
    const y = -2 + sin(a) * r;
    if (i === 0) sp.moveTo(x, y);
    else sp.lineTo(x, y);
  }
  strokeP(c, sp, dk('#d9935a', 0.45), 2);
  // backpack
  const bp = rrect(-24, -16, 12, 18, 4);
  vol(c, bp, '#2a7de1', -18, -7, 10, { gloss: 0.4 });
  if (LOD > 0) {
    strokeP(c, polyline([-22, -8, -14, -8]), dk('#2a7de1', 0.4), 1.2);
    strokeP(c, polyline([-14, -14, 4, -18]), '#1c4a9a', 2);
    strokeP(c, polyline([-14, 0, 8, 6]), '#1c4a9a', 2);
  }
  // eye stalks
  for (const [x, s] of [[24, -1], [32, 1]] as const) {
    const sw = sin(t * 2 + x) * 1.5;
    tube(c, [x - 2, -12, x + sw, -26], 3.5, skin, {});
    drawEye(c, x + sw, -29, 4.5, 5, k.e, { iris: '#3a2a10', lid: skin }, s, k.blink, t);
  }
  // reading glasses (Kongo's accountant)
  if (LOD > 0) {
    strokeP(c, ell(32 + sin(t * 2 + 32) * 1.5, -29, 6, 6), '#333333', 1.4);
    strokeP(c, ell(24 + sin(t * 2 + 24) * 1.5, -29, 5.5, 5.5), '#333333', 1.4);
  }
  drawMouth(c, 31, -6, 7, k.e);
  blush(c, 26, -6, 3, 0.4);
  c.restore();
  // slime trail sparkle
  if (k.moving && LOD > 0) {
    c.save();
    c.globalAlpha *= 0.4;
    strokeP(c, polyline([-24, 20, -40, 20]), '#bff0ff', 2.5);
    c.restore();
  }
}

const CRITTER_DRAW: Record<CritterId, (k: CK) => void> = {
  bee: drawBee,
  bat: drawBat,
  crab: drawCrab,
  parrot: drawParrot,
  squirrel: drawSquirrel,
  frog: drawFrog,
  duck: drawDuck,
  snail: drawSnail,
};

function drawCritter(c: C, id: CritterId, opts: CharacterDrawOpts): void {
  INK = '#231a24';
  c.lineJoin = 'round';
  c.lineCap = 'round';
  const t = opts.t;
  const pose = opts.pose;
  const seed = hashStr(id);
  const e = defaultExpr();
  e.smile = 0.5;
  e.lx = 0.5;
  if (opts.lookX !== undefined) e.lx = opts.lookX;
  if (opts.lookY !== undefined) e.ly = opts.lookY;
  let bob = sin(t * 2.4 + seed * 9) * 1.5;
  let sx = 1;
  let sy = 1;
  let rot = 0;
  let flap = sin(t * 3 + seed) * 0.3;
  const moving = pose === 'walk' || pose === 'run' || pose === 'fly' || pose === 'carry';
  const step = t * (pose === 'run' ? 16 : 10);
  switch (pose) {
    case 'fly':
      flap = sin(t * 16 + seed * 5);
      bob = -flap * 3;
      rot = sin(t * 2 + seed) * 0.08;
      break;
    case 'walk':
    case 'run':
    case 'carry':
      bob = -abs(sin(step)) * 4;
      sy = 1 - abs(cos(step)) * 0.05;
      sx = 1 / sy;
      flap = sin(t * 9) * 0.4;
      break;
    case 'hit': {
      const k = Math.exp(-frac(t * 1.6) * 5);
      sx = 1 + k * 0.25;
      sy = 1 - k * 0.2;
      rot = -k * 0.3;
      e.eye = 'squeeze';
      e.open = 0.5;
      e.smile = -0.6;
      break;
    }
    case 'dizzy':
      rot = sin(t * 4) * 0.25;
      e.eye = 'spiral';
      e.open = 0.2;
      e.tongue = true;
      break;
    case 'defeat':
      rot = 0.5 + sin(t * 2) * 0.05;
      bob = 6;
      e.eye = 'x';
      e.open = 0.3;
      e.tongue = true;
      break;
    case 'cheer':
    case 'victory':
    case 'dance': {
      const h = abs(sin(t * 7));
      bob = -h * 8;
      sy = 0.92 + h * 0.12;
      sx = 1 / sy;
      rot = pose === 'dance' ? sin(t * 3.5) * 0.18 : 0;
      flap = sin(t * 14);
      e.eye = 'happy';
      e.open = 0.6;
      e.smile = 1;
      break;
    }
    case 'sad':
      e.brow = -1;
      e.smile = -0.6;
      e.lid = 0.35;
      e.ly = 0.6;
      bob = 2;
      break;
    case 'taunt':
    case 'throw':
      e.brow = 0.7;
      e.smirk = 0.8;
      e.tongue = frac(t / 2) > 0.5;
      e.open = e.tongue ? 0.3 : 0;
      break;
    case 'talk':
      e.open = 0.15 + 0.6 * abs(sin(t * 9.3) * sin(t * 3.1 + 0.7));
      break;
    default:
      break;
  }
  if (opts.mouthOpen !== undefined) e.open = clamp(opts.mouthOpen, 0, 1);
  const k: CK = { c, t, e, blink: blinkAt(t, seed), flap, step, pose, moving, outfit: opts.tint };
  c.save();
  c.translate(0, bob);
  c.rotate(rot);
  c.scale(sx, sy);
  CRITTER_DRAW[id](k);
  c.restore();
  if (pose === 'dizzy' || pose === 'hit') dizzyRing(c, 0, -32 + bob, 22, t, true);
}

/** internal helpers re-exported for the cutscene module */
export const __charUtil = { smooth, easeInOut, easeOut, lt, dk, mix, tufts };
