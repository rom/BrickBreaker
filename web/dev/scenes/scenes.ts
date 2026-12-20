// Dev harness for the scene backdrops (not shipped).
import { drawBackground } from '../../src/render/backgrounds';
import { SCENES, type SceneId } from '../../src/game/types';
import { computeLayout, FRAME } from '../../src/render/layout';

const p = new URLSearchParams(location.search);
const q = (p.get('q') ?? 'high') as 'low' | 'medium' | 'high' | 'ultra';
const energy = Number(p.get('energy') ?? 0);
const T = Number(p.get('t') ?? 3);
const showField = p.get('field') !== '0';

function fieldBox(w: number, h: number) {
  const L = computeLayout(w, h);
  const fr = FRAME * L.scale;
  return { x: L.field.x - fr, y: L.field.y - fr, w: L.field.w + fr * 2, h: L.field.h + fr * 2, top: L.landscape ? null : L.top };
}

function paint(ctx: CanvasRenderingContext2D, scene: SceneId, w: number, h: number, t: number) {
  drawBackground(ctx, scene, w, h, t, { quality: q, reduceMotion: p.get('rm') === '1', energy });
  if (showField) {
    const f = fieldBox(w, h);
    ctx.save();
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.strokeStyle = 'rgba(255,255,255,0.5)';
    ctx.lineWidth = 2;
    ctx.fillRect(f.x, f.y, f.w, f.h);
    ctx.strokeRect(f.x, f.y, f.w, f.h);
    if (f.top) {
      ctx.fillStyle = 'rgba(0,0,0,0.35)';
      ctx.fillRect(f.top.x, f.top.y, f.top.w, f.top.h);
    }
    ctx.restore();
  }
}

if (p.get('grid')) {
  const grid = document.createElement('div');
  grid.id = 'grid';
  document.body.appendChild(grid);
  const sizes: [number, number][] = [
    [1920, 1080],
    [1080, 1920],
    [3840, 2160],
  ];
  const cells: { ctx: CanvasRenderingContext2D; scene: SceneId; w: number; h: number; k: number }[] = [];
  for (const scene of SCENES)
    for (const [w, h] of sizes) {
      const k = 300 / h;
      const c = document.createElement('canvas');
      c.width = Math.round(w * k);
      c.height = Math.round(h * k);
      const fig = document.createElement('figure');
      fig.appendChild(c);
      const cap = document.createElement('figcaption');
      cap.textContent = `${scene} ${w}x${h}`;
      fig.appendChild(cap);
      grid.appendChild(fig);
      const ctx = c.getContext('2d')!;
      ctx.scale(k, k);
      cells.push({ ctx, scene, w, h, k });
    }
  for (const cell of cells) paint(cell.ctx, cell.scene, cell.w, cell.h, T);
} else {
  const scene = (p.get('scene') ?? 'arcade') as SceneId;
  const w = Number(p.get('w') ?? innerWidth);
  const h = Number(p.get('h') ?? innerHeight);
  const dpr = Number(p.get('dpr') ?? 1);
  const c = document.createElement('canvas');
  c.width = w * dpr;
  c.height = h * dpr;
  c.style.width = `${w}px`;
  c.style.height = `${h}px`;
  document.body.appendChild(c);
  const ctx = c.getContext('2d')!;
  ctx.scale(dpr, dpr);
  const t0 = performance.now();
  let frames = 0;
  let acc = 0;
  const frame = () => {
    const t = p.get('anim') ? T + (performance.now() - t0) / 1000 : T;
    const a = performance.now();
    paint(ctx, scene, w, h, t);
    acc += performance.now() - a;
    frames++;
    (window as unknown as { __perf: number }).__perf = acc / frames;
    if (p.get('anim')) requestAnimationFrame(frame);
  };
  frame();
  (window as unknown as { __ready: boolean }).__ready = true;
}
