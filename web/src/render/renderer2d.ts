// Canvas 2D renderer: scene backdrop, framed playfield, glossy bricks,
// glowing balls, the hero carrying the paddle, critters, bosses, particles.
import { BAD_CAPSULES, CAPSULE_COLOR, CAPSULE_LETTER } from '../game/capsules';
import { DEFAULT_SLOT_COLORS } from '../game/engine';
import type { Ball, Boss, Brick, Capsule, GameState, Paddle, Particle, Pose, Projectile, RenderOptions, Renderer, Theme } from '../game/types';
import { FIELD_H, FIELD_W } from '../game/types';
import { clamp } from '../game/vec';
import { drawBackground, sceneInfo } from './backgrounds';
import { characterHeight, drawCharacter } from './characters';
import * as chars from './characters';
import { FRAME, computeLayout } from './layout';
import type { Layout } from './layout';

const TAU = Math.PI * 2;

export function bossPose(b: Boss): Pose {
  switch (b.state) {
    case 'enter':
      return 'walk';
    case 'attack':
      return 'throw';
    case 'hurt':
      return 'hit';
    case 'dizzy':
      return 'dizzy';
    case 'enrage':
      return 'taunt';
    case 'defeat':
      return 'defeat';
    default:
      return 'idle';
  }
}

/** Pose and speed for the hero carrying the paddle. */
export function heroCarryPose(s: GameState): { pose: Pose; speed: number; facing: 1 | -1 } {
  const p = s.paddles[0];
  const speed = p ? clamp(Math.abs(p.vx) / 1500, 0, 1) : 0;
  const facing: 1 | -1 = p && p.vx < -30 ? -1 : 1;
  const special: Pose[] = ['cheer', 'sad', 'hit', 'dizzy', 'victory', 'defeat'];
  if (special.includes(s.heroPose) && s.phase !== 'playing') return { pose: s.heroPose, speed: 0, facing };
  if (s.heroPose === 'dizzy' || s.heroPose === 'hit') return { pose: s.heroPose, speed, facing };
  return { pose: 'carry', speed, facing };
}

/** y offset (negative) of the raised hands for the carry pose, relative to the feet. */
export function handsY(s: GameState, scale: number): number {
  const fn = (chars as Record<string, unknown>).carryHandsY as ((id: string, scale: number) => number) | undefined;
  return fn ? fn(s.hero, scale) : -characterHeight(s.hero) * scale * 1.02;
}

export class Renderer2D implements Renderer {
  readonly mode = '2d' as const;
  readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private w = 1;
  private h = 1;
  private dpr = 1;
  private layout: Layout = computeLayout(1, 1);
  private brickCache = new Map<string, HTMLCanvasElement>();

  constructor(container: HTMLElement) {
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'game-canvas';
    container.appendChild(this.canvas);
    const ctx = this.canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('2D canvas not supported');
    this.ctx = ctx;
  }

  resize(width: number, height: number, dpr: number) {
    this.w = Math.max(1, width);
    this.h = Math.max(1, height);
    this.dpr = dpr;
    this.canvas.width = Math.round(this.w * dpr);
    this.canvas.height = Math.round(this.h * dpr);
    this.canvas.style.width = `${this.w}px`;
    this.canvas.style.height = `${this.h}px`;
    this.layout = computeLayout(this.w, this.h);
    this.brickCache.clear();
  }

  clientToFieldX(clientX: number): number {
    const r = this.canvas.getBoundingClientRect();
    return (clientX - r.left - this.layout.ox) / this.layout.scale;
  }

  destroy() {
    this.brickCache.clear();
    this.canvas.remove();
  }

  render(s: GameState, time: number, o: RenderOptions) {
    const ctx = this.ctx;
    const L = this.layout;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    const energy = clamp((s.combo / 25) + (s.boss ? 0.4 + s.boss.phase * 0.25 : 0) + (s.phase === 'levelClear' || s.phase === 'victory' ? 1 : 0), 0, 1);
    const bgT = o.reduceMotion ? Math.floor(time) : time;
    drawBackground(ctx, s.scene, this.w, this.h, bgT, { quality: o.quality, reduceMotion: o.reduceMotion, energy });

    // big hero in the left panel (landscape)
    if (L.landscape && L.left.w > 160 && o.quality !== 'low') this.drawSideHero(s, time, o);

    ctx.save();
    if (s.shake > 0 && !o.reduceMotion) {
      const k = s.shake * s.shake * 14;
      ctx.translate((Math.random() - 0.5) * k, (Math.random() - 0.5) * k);
    }
    this.drawFrame(s, o.theme, time);
    ctx.save();
    ctx.translate(L.ox, L.oy);
    ctx.scale(L.scale, L.scale);
    // clip to the field (plus a margin below for the hero's legs)
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, FIELD_W, FIELD_H + 60);
    ctx.clip();
    this.drawFieldFloor(s, o.theme, time);
    this.drawBrickShadows(s);
    for (const b of s.bricks) if (b.alive) this.drawBrick(b, s, o, time);
    if (s.warpOpen) this.drawWarp(time);
    if (s.shield > 0) this.drawShield(s, time);
    for (const c of s.capsules) this.drawCapsule(c, time);
    for (const e of s.enemies) drawCharacter(ctx, e.kind, e.x, e.y, { pose: 'fly', t: time + e.id, scale: 0.8, facing: e.vx >= 0 ? 1 : -1 });
    if (s.boss) this.drawBoss(s.boss, time, o);
    this.drawLasers(s);
    this.drawHeroAndPaddles(s, o, time);
    for (const b of s.balls) this.drawBall(b, o.theme, time);
    this.drawParticles(s.particles, o);
    ctx.restore();
    if (s.boss) this.drawBossBar(s.boss, o);
    ctx.restore();
    ctx.restore();
  }

  // ------------------------------------------------------------------ frame & floor
  private drawFrame(s: GameState, theme: Theme, time: number) {
    const ctx = this.ctx;
    const L = this.layout;
    const f = FRAME * L.scale;
    const x = L.ox - f;
    const y = L.oy - f;
    const w = L.field.w + f * 2;
    const h = L.field.h + f * 2;
    const info = sceneInfo(s.scene);
    // outer drop shadow
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.6)';
    ctx.shadowBlur = 30 * L.scale;
    ctx.shadowOffsetY = 12 * L.scale;
    roundRect(ctx, x, y, w, h, f * 0.9);
    const g = ctx.createLinearGradient(x, y, x + w, y + h);
    g.addColorStop(0, shade(theme.frame, 0.35));
    g.addColorStop(0.5, theme.frame);
    g.addColorStop(1, shade(theme.frame, -0.35));
    ctx.fillStyle = g;
    ctx.fill();
    ctx.restore();
    // bevel
    ctx.save();
    roundRect(ctx, x + f * 0.12, y + f * 0.12, w - f * 0.24, h - f * 0.24, f * 0.75);
    ctx.lineWidth = Math.max(1, f * 0.12);
    ctx.strokeStyle = 'rgba(255,255,255,0.18)';
    ctx.stroke();
    // neon rim tinted by the scene accent
    const pulse = 0.55 + 0.45 * Math.sin(time * 2.2);
    ctx.shadowColor = info.accent;
    ctx.shadowBlur = 18 * L.scale * (0.6 + pulse * 0.6);
    roundRect(ctx, L.ox - f * 0.28, L.oy - f * 0.28, L.field.w + f * 0.56, L.field.h + f * 0.56, f * 0.4);
    ctx.lineWidth = Math.max(1.5, f * 0.16);
    ctx.strokeStyle = mix(theme.accent, info.accent, 0.5);
    ctx.stroke();
    ctx.restore();
    // rivets
    ctx.save();
    const rv = Math.max(1.5, f * 0.13);
    const nx = 9;
    const ny = 11;
    for (let i = 0; i <= nx; i++) {
      for (const yy of [y + f * 0.5, y + h - f * 0.5]) rivet(ctx, x + f * 0.5 + ((w - f) * i) / nx, yy, rv);
    }
    for (let j = 1; j < ny; j++) {
      for (const xx of [x + f * 0.5, x + w - f * 0.5]) rivet(ctx, xx, y + f * 0.5 + ((h - f) * j) / ny, rv);
    }
    ctx.restore();
    // Arkanoid-style enemy gates on top
    if (s.rules.enemies) {
      for (const gx of [0.27, 0.73]) {
        const cx = L.ox + L.field.w * gx;
        ctx.save();
        const gw = 90 * L.scale;
        const gg = ctx.createLinearGradient(cx - gw / 2, 0, cx + gw / 2, 0);
        gg.addColorStop(0, '#222');
        gg.addColorStop(0.5, '#666');
        gg.addColorStop(1, '#222');
        ctx.fillStyle = gg;
        ctx.fillRect(cx - gw / 2, y + f * 0.15, gw, f * 0.7);
        ctx.fillStyle = theme.accent2;
        ctx.globalAlpha = 0.5 + 0.5 * Math.sin(time * 3 + gx * 9);
        ctx.fillRect(cx - gw / 2 + 4, y + f * 0.42, gw - 8, f * 0.16);
        ctx.restore();
      }
    }
  }

  private drawFieldFloor(s: GameState, theme: Theme, time: number) {
    const ctx = this.ctx;
    // dark glass panel so bricks pop against any scene
    const g = ctx.createLinearGradient(0, 0, 0, FIELD_H);
    g.addColorStop(0, 'rgba(8,4,24,0.78)');
    g.addColorStop(0.6, 'rgba(10,6,30,0.62)');
    g.addColorStop(1, 'rgba(14,8,36,0.5)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, FIELD_W, FIELD_H);
    // subtle grid
    ctx.save();
    ctx.globalAlpha = 0.07;
    ctx.strokeStyle = theme.accent2;
    ctx.lineWidth = 1;
    ctx.beginPath();
    const off = (time * 12) % 50;
    for (let x = 0; x <= FIELD_W; x += 50) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, FIELD_H);
    }
    for (let y = -50 + off; y <= FIELD_H; y += 50) {
      ctx.moveTo(0, y);
      ctx.lineTo(FIELD_W, y);
    }
    ctx.stroke();
    ctx.restore();
    // glass reflection
    ctx.save();
    const rg = ctx.createLinearGradient(0, 0, FIELD_W, FIELD_H * 0.6);
    rg.addColorStop(0, 'rgba(255,255,255,0.07)');
    rg.addColorStop(0.35, 'rgba(255,255,255,0.0)');
    ctx.fillStyle = rg;
    ctx.fillRect(0, 0, FIELD_W, FIELD_H);
    ctx.restore();
    // danger zone glow
    if (s.phase === 'playing' || s.phase === 'ready') {
      const dg = ctx.createLinearGradient(0, FIELD_H - 60, 0, FIELD_H);
      dg.addColorStop(0, 'rgba(255,60,90,0)');
      dg.addColorStop(1, 'rgba(255,60,90,0.18)');
      ctx.fillStyle = dg;
      ctx.fillRect(0, FIELD_H - 60, FIELD_W, 60);
    }
  }

  // ------------------------------------------------------------------ bricks
  private drawBrickShadows(s: GameState) {
    const ctx = this.ctx;
    ctx.save();
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    for (const b of s.bricks) if (b.alive) roundRectPath(ctx, b.x + 6, b.y + 8, b.w, b.h, 6);
    ctx.fill();
    ctx.restore();
  }

  private brickColor(b: Brick, theme: Theme): string {
    const i = DEFAULT_SLOT_COLORS.indexOf(b.color);
    return i >= 0 ? theme.bricks[i] ?? b.color : b.color;
  }

  private drawBrick(b: Brick, s: GameState, o: RenderOptions, time: number) {
    const ctx = this.ctx;
    const color = this.brickColor(b, o.theme);
    const dmg = b.maxHp > 1 && b.kind !== 'gold' ? Math.min(3, Math.ceil(((b.maxHp - b.hp) / b.maxHp) * 3)) : 0;
    const slot = DEFAULT_SLOT_COLORS.indexOf(b.color);
    const key = `${b.kind}|${color}|${dmg}|${o.colorBlind ? slot : -1}|${Math.round(b.w)}|${Math.round(this.layout.scale * this.dpr * 100)}`;
    let spr = this.brickCache.get(key);
    if (!spr) {
      spr = this.makeBrickSprite(b, color, dmg, o.colorBlind ? slot : -1);
      if (this.brickCache.size > 400) this.brickCache.clear();
      this.brickCache.set(key, spr);
    }
    const pad = 6;
    ctx.save();
    if (b.kind === 'jelly' && !o.reduceMotion) {
      const wob = Math.sin(time * 9 + b.id) * 0.04 + b.flash * 0.12;
      ctx.translate(b.x + b.w / 2, b.y + b.h / 2);
      ctx.scale(1 + wob, 1 - wob);
      ctx.translate(-(b.x + b.w / 2), -(b.y + b.h / 2));
    }
    ctx.drawImage(spr, b.x - pad, b.y - pad, b.w + pad * 2, b.h + pad * 2);
    // animated sheen on gold & metal
    if ((b.kind === 'gold' || b.kind === 'metal') && !o.reduceMotion) {
      const ph = ((time * 0.35 + b.x / FIELD_W * 0.6 + b.y / FIELD_H * 0.3) % 1.6) - 0.3;
      if (ph > -0.2 && ph < 1.2) {
        ctx.save();
        roundRectPath(ctx, b.x, b.y, b.w, b.h, 6);
        ctx.clip();
        const sx = b.x + ph * (b.w + 40) - 20;
        const sg = ctx.createLinearGradient(sx - 18, b.y, sx + 18, b.y + b.h);
        sg.addColorStop(0, 'rgba(255,255,255,0)');
        sg.addColorStop(0.5, 'rgba(255,255,255,0.65)');
        sg.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = sg;
        ctx.fillRect(sx - 20, b.y, 40, b.h);
        ctx.restore();
      }
    }
    if (b.kind === 'explosive') {
      // fizzing fuse
      const fx = b.x + b.w - 10;
      const fy = b.y + 4;
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      const fl = 3 + Math.sin(time * 30 + b.id) * 1.5;
      const fg = ctx.createRadialGradient(fx, fy, 0, fx, fy, fl * 3);
      fg.addColorStop(0, 'rgba(255,255,200,1)');
      fg.addColorStop(0.4, 'rgba(255,170,40,0.8)');
      fg.addColorStop(1, 'rgba(255,80,0,0)');
      ctx.fillStyle = fg;
      ctx.beginPath();
      ctx.arc(fx, fy, fl * 3, 0, TAU);
      ctx.fill();
      ctx.restore();
    }
    if (b.flash > 0) {
      ctx.save();
      ctx.globalAlpha = b.flash * 0.8;
      ctx.fillStyle = '#ffffff';
      roundRectPath(ctx, b.x, b.y, b.w, b.h, 6);
      ctx.fill();
      ctx.restore();
    }
    ctx.restore();
    void s;
  }

  /** Pre-rendered glossy brick (cached per kind / colour / damage / scale). */
  private makeBrickSprite(b: Brick, color: string, dmg: number, cbSlot: number): HTMLCanvasElement {
    const pad = 6;
    const k = this.layout.scale * this.dpr;
    const W = b.w + pad * 2;
    const H = b.h + pad * 2;
    const c = document.createElement('canvas');
    c.width = Math.max(4, Math.ceil(W * k));
    c.height = Math.max(4, Math.ceil(H * k));
    const g = c.getContext('2d')!;
    g.scale(k, k);
    g.translate(pad, pad);
    const w = b.w;
    const h = b.h;
    const r = 6;
    let top = shade(color, 0.35);
    let mid = color;
    let bot = shade(color, -0.35);
    let edge = shade(color, -0.55);
    switch (b.kind) {
      case 'metal':
        top = '#ffffff';
        mid = '#b9c3cf';
        bot = '#6d7987';
        edge = '#3d4652';
        break;
      case 'gold':
        top = '#fff6c2';
        mid = '#f2c230';
        bot = '#a8740c';
        edge = '#6b4605';
        break;
      case 'explosive':
        top = '#ff8a7a';
        mid = '#d92b2b';
        bot = '#7a0e0e';
        edge = '#4a0505';
        break;
      case 'ice':
        top = 'rgba(240,252,255,0.95)';
        mid = 'rgba(150,220,255,0.7)';
        bot = 'rgba(80,160,230,0.75)';
        edge = 'rgba(30,90,160,0.9)';
        break;
      case 'captive':
        top = 'rgba(255,255,255,0.6)';
        mid = 'rgba(190,240,255,0.25)';
        bot = 'rgba(120,200,255,0.35)';
        edge = 'rgba(200,240,255,0.9)';
        break;
      case 'tough':
        top = shade(color, 0.15);
        mid = shade(color, -0.1);
        bot = shade(color, -0.45);
        break;
    }
    // body
    roundRectPath(g, 0, 0, w, h, r);
    const body = g.createLinearGradient(0, 0, 0, h);
    body.addColorStop(0, top);
    body.addColorStop(0.45, mid);
    body.addColorStop(1, bot);
    g.fillStyle = body;
    g.fill();
    // inner bevel
    g.save();
    roundRectPath(g, 0, 0, w, h, r);
    g.clip();
    g.fillStyle = 'rgba(255,255,255,0.35)';
    g.fillRect(0, 0, w, 3);
    g.fillStyle = 'rgba(0,0,0,0.25)';
    g.fillRect(0, h - 4, w, 4);
    g.fillStyle = 'rgba(255,255,255,0.12)';
    g.fillRect(0, 0, 3, h);
    g.fillStyle = 'rgba(0,0,0,0.15)';
    g.fillRect(w - 3, 0, 3, h);
    // gloss highlight
    const gl = g.createLinearGradient(0, 0, 0, h * 0.55);
    gl.addColorStop(0, 'rgba(255,255,255,0.55)');
    gl.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gl;
    roundRectPath(g, 4, 3, w - 8, h * 0.42, r * 0.7);
    g.fill();
    // kind decorations
    if (b.kind === 'tough') {
      g.strokeStyle = 'rgba(255,255,255,0.35)';
      g.lineWidth = 2;
      roundRectPath(g, 4, 4, w - 8, h - 8, 4);
      g.stroke();
    }
    if (b.kind === 'metal') {
      for (const [rx, ry] of [
        [7, 7],
        [w - 7, 7],
        [7, h - 7],
        [w - 7, h - 7],
      ]) {
        rivet(g, rx, ry, 2.6);
      }
      g.strokeStyle = 'rgba(60,70,85,0.5)';
      g.lineWidth = 1;
      for (let i = 0; i < 5; i++) {
        g.beginPath();
        g.moveTo(14, 9 + i * 4);
        g.lineTo(w - 14, 9 + i * 4);
        g.stroke();
      }
    }
    if (b.kind === 'gold') {
      g.fillStyle = 'rgba(255,255,255,0.8)';
      star(g, w / 2, h / 2, 7, 3, 5);
      g.fill();
      g.strokeStyle = 'rgba(120,70,0,0.6)';
      g.lineWidth = 1.2;
      g.stroke();
    }
    if (b.kind === 'explosive') {
      // hazard stripes & bomb icon
      g.save();
      g.globalAlpha = 0.35;
      g.fillStyle = '#ffd23f';
      for (let x = -h; x < w; x += 14) {
        g.beginPath();
        g.moveTo(x, h);
        g.lineTo(x + 7, h);
        g.lineTo(x + 7 + h, 0);
        g.lineTo(x + h, 0);
        g.closePath();
        g.fill();
      }
      g.restore();
      g.fillStyle = '#1b1b1b';
      g.beginPath();
      g.arc(w / 2, h / 2 + 1, 8, 0, TAU);
      g.fill();
      g.fillStyle = 'rgba(255,255,255,0.6)';
      g.beginPath();
      g.arc(w / 2 - 3, h / 2 - 2, 2.5, 0, TAU);
      g.fill();
      g.strokeStyle = '#1b1b1b';
      g.lineWidth = 2;
      g.beginPath();
      g.moveTo(w / 2 + 5, h / 2 - 6);
      g.quadraticCurveTo(w / 2 + 12, h / 2 - 14, w - 10, 4);
      g.stroke();
    }
    if (b.kind === 'ice') {
      g.strokeStyle = 'rgba(255,255,255,0.8)';
      g.lineWidth = 1.2;
      g.beginPath();
      g.moveTo(8, h - 6);
      g.lineTo(20, 8);
      g.lineTo(26, 18);
      g.moveTo(w - 10, 6);
      g.lineTo(w - 22, h - 8);
      g.moveTo(w / 2, 4);
      g.lineTo(w / 2 + 6, 14);
      g.stroke();
      g.fillStyle = 'rgba(255,255,255,0.9)';
      for (const [sx, sy] of [
        [14, 10],
        [w - 16, 12],
        [w / 2 - 6, h - 9],
      ]) {
        star(g, sx, sy, 3, 1, 4);
        g.fill();
      }
    }
    if (b.kind === 'jelly') {
      g.fillStyle = 'rgba(255,255,255,0.6)';
      for (const [bx, by, br] of [
        [w * 0.25, h * 0.6, 3],
        [w * 0.6, h * 0.35, 2],
        [w * 0.8, h * 0.65, 2.5],
      ]) {
        g.beginPath();
        g.arc(bx, by, br, 0, TAU);
        g.fill();
      }
    }
    if (b.kind === 'gift') {
      g.fillStyle = '#fff4b0';
      g.fillRect(w / 2 - 4, 0, 8, h);
      g.fillRect(0, h / 2 - 3, w, 6);
      g.fillStyle = '#ffe066';
      g.beginPath();
      g.ellipse(w / 2 - 8, h / 2 - 4, 8, 5, -0.5, 0, TAU);
      g.ellipse(w / 2 + 8, h / 2 - 4, 8, 5, 0.5, 0, TAU);
      g.fill();
      g.strokeStyle = 'rgba(150,100,0,0.6)';
      g.lineWidth = 1;
      g.stroke();
    }
    if (dmg > 0) {
      // cracks
      g.strokeStyle = 'rgba(20,10,10,0.75)';
      g.lineWidth = 1.6;
      g.beginPath();
      const cr = mulberry(b.id);
      for (let i = 0; i < dmg + 1; i++) {
        let x = w * (0.2 + cr() * 0.6);
        let y = cr() < 0.5 ? 0 : h;
        g.moveTo(x, y);
        for (let j = 0; j < 4; j++) {
          x += (cr() - 0.5) * 18;
          y += (y < h / 2 ? 1 : -1) * (h / 5) + (cr() - 0.5) * 4;
          g.lineTo(x, y);
        }
      }
      g.stroke();
    }
    if (cbSlot >= 0 && b.kind !== 'gold' && b.kind !== 'metal') {
      // colour-blind patterns: one distinct mark per colour slot
      g.fillStyle = 'rgba(0,0,0,0.45)';
      g.strokeStyle = 'rgba(0,0,0,0.45)';
      g.lineWidth = 2;
      const cx = w / 2;
      const cy = h / 2;
      g.beginPath();
      switch (cbSlot) {
        case 0:
          g.arc(cx, cy, 5, 0, TAU);
          g.fill();
          break;
        case 1:
          g.rect(cx - 5, cy - 5, 10, 10);
          g.fill();
          break;
        case 2:
          g.moveTo(cx, cy - 6);
          g.lineTo(cx + 6, cy + 5);
          g.lineTo(cx - 6, cy + 5);
          g.fill();
          break;
        case 3:
          g.moveTo(cx - 8, cy);
          g.lineTo(cx + 8, cy);
          g.moveTo(cx, cy - 8);
          g.lineTo(cx, cy + 8);
          g.stroke();
          break;
        case 4:
          g.moveTo(cx - 6, cy - 6);
          g.lineTo(cx + 6, cy + 6);
          g.moveTo(cx + 6, cy - 6);
          g.lineTo(cx - 6, cy + 6);
          g.stroke();
          break;
        case 5:
          g.arc(cx, cy, 5, 0, TAU);
          g.stroke();
          break;
        case 6:
          g.moveTo(cx - 8, cy - 3);
          g.lineTo(cx + 8, cy - 3);
          g.moveTo(cx - 8, cy + 3);
          g.lineTo(cx + 8, cy + 3);
          g.stroke();
          break;
        default:
          g.moveTo(cx, cy - 6);
          g.lineTo(cx + 6, cy);
          g.lineTo(cx, cy + 6);
          g.lineTo(cx - 6, cy);
          g.fill();
      }
    }
    g.restore();
    // outline
    roundRectPath(g, 0.5, 0.5, w - 1, h - 1, r);
    g.lineWidth = 1.5;
    g.strokeStyle = edge;
    g.stroke();
    return c;
  }

  // ------------------------------------------------------------------ actors
  private drawCapsule(c: Capsule, time: number) {
    const ctx = this.ctx;
    const w = 58;
    const h = 24;
    const col = CAPSULE_COLOR[c.kind];
    ctx.save();
    ctx.translate(c.x, c.y);
    // glow
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const gg = ctx.createRadialGradient(0, 0, 4, 0, 0, 46);
    gg.addColorStop(0, hexA(col, 0.45));
    gg.addColorStop(1, hexA(col, 0));
    ctx.fillStyle = gg;
    ctx.fillRect(-46, -46, 92, 92);
    ctx.restore();
    roundRectPath(ctx, -w / 2, -h / 2, w, h, h / 2);
    const g = ctx.createLinearGradient(0, -h / 2, 0, h / 2);
    g.addColorStop(0, shade(col, 0.55));
    g.addColorStop(0.5, col);
    g.addColorStop(1, shade(col, -0.45));
    ctx.fillStyle = g;
    ctx.fill();
    // rolling band illusion
    ctx.save();
    roundRectPath(ctx, -w / 2, -h / 2, w, h, h / 2);
    ctx.clip();
    const band = Math.sin(c.spin);
    ctx.fillStyle = 'rgba(255,255,255,0.25)';
    ctx.fillRect(-w / 2, band * h * 0.45 - 3, w, 6);
    if (BAD_CAPSULES.has(c.kind)) {
      ctx.fillStyle = 'rgba(0,0,0,0.25)';
      for (let x = -w; x < w; x += 12) ctx.fillRect(x + ((time * 30) % 12), -h / 2, 5, h);
    }
    ctx.restore();
    ctx.lineWidth = 2;
    ctx.strokeStyle = shade(col, -0.6);
    roundRectPath(ctx, -w / 2, -h / 2, w, h, h / 2);
    ctx.stroke();
    ctx.font = '900 18px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(0,0,0,0.6)';
    ctx.strokeText(CAPSULE_LETTER[c.kind], 0, 1);
    ctx.fillStyle = '#fff';
    ctx.fillText(CAPSULE_LETTER[c.kind], 0, 1);
    ctx.restore();
  }

  private drawLasers(s: GameState) {
    const ctx = this.ctx;
    if (!s.lasers.length) return;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (const l of s.lasers) {
      const g = ctx.createLinearGradient(l.x, l.y, l.x, l.y + 40);
      g.addColorStop(0, 'rgba(255,255,255,1)');
      g.addColorStop(0.3, 'rgba(255,80,80,0.9)');
      g.addColorStop(1, 'rgba(255,0,0,0)');
      ctx.fillStyle = g;
      ctx.fillRect(l.x - 3, l.y, 6, 40);
      ctx.fillStyle = 'rgba(255,120,120,0.25)';
      ctx.fillRect(l.x - 8, l.y, 16, 26);
    }
    ctx.restore();
  }

  private drawHeroAndPaddles(s: GameState, o: RenderOptions, time: number) {
    const ctx = this.ctx;
    const p0 = s.paddles[0];
    if (!p0) return;
    const style = sceneInfo(s.scene).paddleStyle;
    // upper paddles first (double variant)
    for (let i = s.paddles.length - 1; i >= 1; i--) this.drawPaddle(s.paddles[i], style, o.theme, time, true);
    // hero below the main paddle, hands under its bottom edge
    const { pose, speed, facing } = heroCarryPose(s);
    const avail = FIELD_H + 52 - (p0.y + p0.h);
    const scale = clamp(avail / (characterHeight(s.hero) * 1.02), 0.3, 0.6);
    const hy = handsY(s, scale);
    const feetY = p0.y + p0.h - hy - 2;
    if (o.quality !== 'low') {
      // contact shadow
      ctx.save();
      ctx.fillStyle = 'rgba(0,0,0,0.35)';
      ctx.beginPath();
      ctx.ellipse(p0.x, feetY, 38, 7, 0, 0, TAU);
      ctx.fill();
      ctx.restore();
    }
    drawCharacter(ctx, s.hero, p0.x, feetY, { pose, t: time, scale, facing, speed, tint: o.heroTint || undefined, flash: p0.flash });
    this.drawPaddle(p0, style, o.theme, time, false);
  }

  private drawPaddle(p: Paddle, style: string, theme: Theme, time: number, ghost: boolean) {
    const ctx = this.ctx;
    const sq = p.squash;
    const w = p.w * (1 + sq * 0.06);
    const h = p.h * (1 - sq * 0.25);
    const x = p.x - w / 2;
    const y = p.y + (p.h - h);
    const accent = theme.paddle;
    ctx.save();
    if (ghost) ctx.globalAlpha = 0.85;
    if (p.stun > 0) {
      ctx.translate(p.x, y + h / 2);
      ctx.rotate(Math.sin(time * 30) * 0.05);
      ctx.translate(-p.x, -(y + h / 2));
    }
    // aura for active powers
    const aura = p.catch > 0 ? '#5dff8a' : p.laser > 0 ? '#ff5a5a' : p.magnet > 0 ? '#a68bff' : '';
    if (aura) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.shadowColor = aura;
      ctx.shadowBlur = 24;
      ctx.fillStyle = hexA(aura, 0.25);
      roundRectPath(ctx, x - 4, y - 4, w + 8, h + 8, h);
      ctx.fill();
      ctx.restore();
    }
    switch (style) {
      case 'skateboard': {
        // deck with kicktails, grip tape, neon underglow and wheels
        ctx.fillStyle = '#111';
        roundRectPath(ctx, x, y, w, h * 0.55, h * 0.3);
        ctx.fill();
        const g = ctx.createLinearGradient(x, 0, x + w, 0);
        g.addColorStop(0, accent);
        g.addColorStop(0.5, shade(accent, 0.4));
        g.addColorStop(1, accent);
        ctx.fillStyle = g;
        roundRectPath(ctx, x + 2, y + h * 0.45, w - 4, h * 0.3, h * 0.15);
        ctx.fill();
        for (const wx of [x + w * 0.18, x + w * 0.82]) {
          ctx.fillStyle = '#ffe9a8';
          ctx.beginPath();
          ctx.arc(wx, y + h * 0.88, h * 0.22, 0, TAU);
          ctx.fill();
          ctx.strokeStyle = '#7a5a00';
          ctx.lineWidth = 1.5;
          ctx.stroke();
        }
        break;
      }
      case 'tray': {
        const g = ctx.createLinearGradient(0, y, 0, y + h);
        g.addColorStop(0, '#ffffff');
        g.addColorStop(0.4, '#c9d1d9');
        g.addColorStop(1, '#717c88');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.ellipse(p.x, y + h * 0.5, w / 2, h * 0.5, 0, 0, TAU);
        ctx.fill();
        ctx.strokeStyle = '#4b5560';
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.strokeStyle = hexA(accent, 0.8);
        ctx.beginPath();
        ctx.ellipse(p.x, y + h * 0.45, w / 2 - 8, h * 0.28, 0, 0, TAU);
        ctx.stroke();
        break;
      }
      case 'cushion': {
        const g = ctx.createLinearGradient(0, y, 0, y + h);
        g.addColorStop(0, shade(accent, 0.45));
        g.addColorStop(1, shade(accent, -0.35));
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.moveTo(x, y + h / 2);
        ctx.quadraticCurveTo(x + 4, y - 2, x + 16, y + 2);
        ctx.quadraticCurveTo(p.x, y - 6, x + w - 16, y + 2);
        ctx.quadraticCurveTo(x + w - 4, y - 2, x + w, y + h / 2);
        ctx.quadraticCurveTo(x + w - 4, y + h + 2, x + w - 16, y + h - 2);
        ctx.quadraticCurveTo(p.x, y + h + 6, x + 16, y + h - 2);
        ctx.quadraticCurveTo(x + 4, y + h + 2, x, y + h / 2);
        ctx.fill();
        ctx.fillStyle = shade(accent, -0.5);
        for (let i = 1; i < 4; i++) {
          ctx.beginPath();
          ctx.arc(x + (w * i) / 4, y + h / 2, 2.5, 0, TAU);
          ctx.fill();
        }
        // tassels
        ctx.fillStyle = '#ffd23f';
        ctx.fillRect(x - 4, y + h / 2 - 2, 6, 10);
        ctx.fillRect(x + w - 2, y + h / 2 - 2, 6, 10);
        break;
      }
      case 'cart': {
        const g = ctx.createLinearGradient(0, y, 0, y + h);
        g.addColorStop(0, shade(accent, 0.4));
        g.addColorStop(1, shade(accent, -0.4));
        ctx.fillStyle = g;
        roundRectPath(ctx, x, y, w, h, 8);
        ctx.fill();
        ctx.fillStyle = '#222';
        roundRectPath(ctx, x - 3, y + h * 0.55, w + 6, h * 0.45, 6);
        ctx.fill();
        // bulbs
        for (let i = 0; i < 7; i++) {
          const on = (Math.floor(time * 6) + i) % 2 === 0;
          ctx.fillStyle = on ? '#fff59a' : '#a08a20';
          ctx.beginPath();
          ctx.arc(x + 10 + ((w - 20) * i) / 6, y + 5, 2.5, 0, TAU);
          ctx.fill();
        }
        break;
      }
      case 'surfboard': {
        const g = ctx.createLinearGradient(x, 0, x + w, 0);
        g.addColorStop(0, '#fff6e0');
        g.addColorStop(1, '#ffe2b0');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.ellipse(p.x, y + h / 2, w / 2, h / 2, 0, 0, TAU);
        ctx.fill();
        ctx.fillStyle = accent;
        ctx.fillRect(p.x - 4, y + 1, 8, h - 2);
        ctx.fillStyle = shade(accent, -0.3);
        ctx.fillRect(p.x - w * 0.3, y + h * 0.4, w * 0.6, 3);
        ctx.strokeStyle = '#b08a50';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.ellipse(p.x, y + h / 2, w / 2, h / 2, 0, 0, TAU);
        ctx.stroke();
        break;
      }
      case 'log': {
        const g = ctx.createLinearGradient(0, y, 0, y + h);
        g.addColorStop(0, '#b07a45');
        g.addColorStop(0.5, '#8a5a2b');
        g.addColorStop(1, '#5a3818');
        ctx.fillStyle = g;
        roundRectPath(ctx, x, y, w, h, h / 2);
        ctx.fill();
        ctx.strokeStyle = 'rgba(60,35,10,0.6)';
        ctx.lineWidth = 1.5;
        for (let i = 0; i < 3; i++) {
          ctx.beginPath();
          ctx.moveTo(x + 14, y + 6 + i * 5);
          ctx.bezierCurveTo(x + w * 0.4, y + 3 + i * 5, x + w * 0.6, y + 9 + i * 5, x + w - 14, y + 6 + i * 5);
          ctx.stroke();
        }
        // end grain rings
        ctx.fillStyle = '#e8c08a';
        ctx.beginPath();
        ctx.ellipse(x + w - 4, y + h / 2, 5, h / 2 - 1, 0, 0, TAU);
        ctx.fill();
        ctx.strokeStyle = '#a06a30';
        ctx.beginPath();
        ctx.ellipse(x + w - 4, y + h / 2, 2.5, h / 4, 0, 0, TAU);
        ctx.stroke();
        // moss
        ctx.fillStyle = accent;
        ctx.beginPath();
        ctx.ellipse(x + w * 0.3, y + 2, 14, 4, 0, 0, TAU);
        ctx.fill();
        break;
      }
      default: {
        // vine: braided green vine with leaves
        ctx.lineCap = 'round';
        for (let k = 0; k < 2; k++) {
          ctx.strokeStyle = k ? '#2e8b3a' : '#1f5e28';
          ctx.lineWidth = h * 0.5;
          ctx.beginPath();
          for (let i = 0; i <= 20; i++) {
            const px = x + (w * i) / 20;
            const py = y + h / 2 + Math.sin(i * 1.3 + k * Math.PI) * h * 0.22;
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.stroke();
        }
        ctx.fillStyle = accent;
        for (let i = 1; i < 6; i++) {
          const lx = x + (w * i) / 6;
          ctx.save();
          ctx.translate(lx, y + 2);
          ctx.rotate(Math.sin(time * 2 + i) * 0.3 - 0.6);
          ctx.beginPath();
          ctx.ellipse(6, 0, 8, 4, 0, 0, TAU);
          ctx.fill();
          ctx.restore();
        }
      }
    }
    // laser cannons
    if (p.laser > 0) {
      for (const cx of [x + 12, x + w - 12]) {
        ctx.fillStyle = '#333';
        ctx.fillRect(cx - 5, y - 10, 10, 12);
        ctx.fillStyle = '#ff4d4d';
        ctx.fillRect(cx - 3, y - 13, 6, 5);
      }
    }
    // sticky goo
    if (p.catch > 0) {
      ctx.fillStyle = 'rgba(93,255,138,0.85)';
      for (let i = 0; i < 6; i++) {
        const gx = x + 10 + ((w - 20) * i) / 5;
        const drip = 3 + Math.sin(time * 3 + i * 2) * 2;
        ctx.beginPath();
        ctx.ellipse(gx, y + 1, 7, 3 + drip * 0.3, 0, 0, TAU);
        ctx.fill();
      }
    }
    // stun stars
    if (p.stun > 0) {
      for (let i = 0; i < 3; i++) {
        const a = time * 5 + (i * TAU) / 3;
        ctx.fillStyle = '#ffe14d';
        star(ctx, p.x + Math.cos(a) * w * 0.35, y - 14 + Math.sin(a) * 6, 6, 2.5, 5);
        ctx.fill();
      }
    }
    if (p.flash > 0) {
      ctx.globalAlpha = p.flash * 0.6;
      ctx.fillStyle = '#ff5050';
      roundRectPath(ctx, x, y, w, h, h / 2);
      ctx.fill();
    }
    ctx.restore();
  }

  private drawBall(b: Ball, theme: Theme, time: number) {
    const ctx = this.ctx;
    if (b.captive) {
      // sleeping ball behind glass: a little z
      ctx.save();
      ctx.globalAlpha = 0.85;
      this.ballBody(b.x, b.y, b.r * 0.8, '#dff7ff', false, time);
      ctx.fillStyle = '#fff';
      ctx.font = 'bold 12px system-ui';
      ctx.fillText('z', b.x + 8, b.y - 8 - Math.abs(Math.sin(time * 2)) * 4);
      ctx.restore();
      return;
    }
    const col = b.fire ? '#ff9b2e' : theme.ball;
    // trail
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const n = b.trail.length;
    for (let i = 0; i < n; i++) {
      const p = b.trail[i];
      const k = (i + 1) / n;
      ctx.fillStyle = b.fire ? `rgba(255,${Math.round(120 + 100 * k)},40,${0.32 * k})` : hexA(col, 0.22 * k);
      ctx.beginPath();
      ctx.arc(p.x, p.y, b.r * (0.35 + 0.65 * k), 0, TAU);
      ctx.fill();
    }
    // glow
    const gg = ctx.createRadialGradient(b.x, b.y, b.r * 0.5, b.x, b.y, b.r * 3.2);
    gg.addColorStop(0, hexA(col, 0.45));
    gg.addColorStop(1, hexA(col, 0));
    ctx.fillStyle = gg;
    ctx.beginPath();
    ctx.arc(b.x, b.y, b.r * 3.2, 0, TAU);
    ctx.fill();
    ctx.restore();
    this.ballBody(b.x, b.y, b.r, col, b.fire, time + b.spin);
  }

  private ballBody(x: number, y: number, r: number, col: string, fire: boolean, time: number) {
    const ctx = this.ctx;
    const g = ctx.createRadialGradient(x - r * 0.35, y - r * 0.4, r * 0.1, x, y, r);
    g.addColorStop(0, '#ffffff');
    g.addColorStop(0.35, shade(col, 0.2));
    g.addColorStop(1, shade(col, -0.45));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.fill();
    if (fire) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 5; i++) {
        const a = time * 9 + i * 1.3;
        ctx.fillStyle = `rgba(255,${120 + i * 20},30,0.5)`;
        ctx.beginPath();
        ctx.arc(x + Math.cos(a) * r * 0.5, y + Math.sin(a) * r * 0.5 - 3, r * 0.6, 0, TAU);
        ctx.fill();
      }
      ctx.restore();
    }
    ctx.strokeStyle = 'rgba(0,0,0,0.35)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.stroke();
  }

  private drawBoss(b: Boss, time: number, o: RenderOptions) {
    const ctx = this.ctx;
    const scale = (b.h * 1.08) / characterHeight(b.id);
    let y = b.y + b.h;
    let x = b.x;
    if (b.state === 'enter') y -= (1 - Math.min(1, b.stateT / 1.2)) * 300;
    if (b.state === 'defeat') {
      y += Math.max(0, b.stateT - 0.6) * Math.max(0, b.stateT - 0.6) * 220;
      x += Math.sin(b.stateT * 20) * 6 * Math.max(0, 1 - b.stateT);
    }
    // shadow on the field
    ctx.save();
    ctx.fillStyle = 'rgba(0,0,0,0.3)';
    ctx.beginPath();
    ctx.ellipse(b.x, b.y + b.h + 8, b.w * 0.4, 12, 0, 0, TAU);
    ctx.fill();
    ctx.restore();
    if (b.phase > 0 && b.state !== 'defeat' && !o.reduceMotion) {
      // angry aura
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      const ag = ctx.createRadialGradient(b.x, b.y + b.h * 0.5, 20, b.x, b.y + b.h * 0.5, b.w * 0.8);
      ag.addColorStop(0, `rgba(255,40,40,${0.12 + 0.08 * b.phase + Math.sin(time * 8) * 0.05})`);
      ag.addColorStop(1, 'rgba(255,0,0,0)');
      ctx.fillStyle = ag;
      ctx.fillRect(b.x - b.w, b.y - 40, b.w * 2, b.h + 80);
      ctx.restore();
    }
    const facing: 1 | -1 = b.vx >= 0 ? 1 : -1;
    drawCharacter(ctx, b.id, x, y, { pose: bossPose(b), t: time, scale, facing, flash: b.flash, speed: 0.4 });
    for (const p of b.projectiles) this.drawProjectile(p);
  }

  private drawProjectile(p: Projectile) {
    const ctx = this.ctx;
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(p.rot);
    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(0,0,0,0.6)';
    switch (p.kind) {
      case 'pin': {
        ctx.fillStyle = '#fdfdfd';
        ctx.beginPath();
        ctx.moveTo(0, -20);
        ctx.bezierCurveTo(7, -20, 6, -10, 4, -6);
        ctx.bezierCurveTo(12, 2, 12, 16, 0, 20);
        ctx.bezierCurveTo(-12, 16, -12, 2, -4, -6);
        ctx.bezierCurveTo(-6, -10, -7, -20, 0, -20);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#e02424';
        ctx.fillRect(-5, -9, 10, 2.5);
        ctx.fillRect(-5, -5, 10, 2.5);
        break;
      }
      case 'yarn': {
        ctx.fillStyle = '#ff6fa8';
        ctx.beginPath();
        ctx.arc(0, 0, p.r, 0, TAU);
        ctx.fill();
        ctx.stroke();
        ctx.strokeStyle = '#c23d74';
        for (let i = -2; i <= 2; i++) {
          ctx.beginPath();
          ctx.ellipse(0, 0, p.r * 0.9, Math.abs(i) * 3 + 2, i * 0.6, 0, TAU);
          ctx.stroke();
        }
        break;
      }
      case 'book': {
        ctx.fillStyle = '#8b2b2b';
        ctx.fillRect(-16, -12, 32, 24);
        ctx.strokeRect(-16, -12, 32, 24);
        ctx.fillStyle = '#f5ecd0';
        ctx.fillRect(-13, 8, 28, 4);
        ctx.fillStyle = '#e0b84a';
        ctx.fillRect(-10, -6, 18, 3);
        break;
      }
      case 'note': {
        ctx.fillStyle = '#ffe14d';
        ctx.beginPath();
        ctx.ellipse(-4, 8, 8, 6, -0.4, 0, TAU);
        ctx.fill();
        ctx.stroke();
        ctx.fillRect(3, -16, 3, 24);
        ctx.beginPath();
        ctx.moveTo(6, -16);
        ctx.quadraticCurveTo(16, -10, 12, 0);
        ctx.stroke();
        break;
      }
      case 'banana': {
        ctx.fillStyle = '#ffe135';
        ctx.beginPath();
        ctx.moveTo(-18, -6);
        ctx.quadraticCurveTo(0, 22, 18, -6);
        ctx.quadraticCurveTo(0, 10, -18, -6);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#5a3b12';
        ctx.fillRect(16, -9, 4, 4);
        break;
      }
      default: {
        // coconut with an unimpressed face
        const g = ctx.createRadialGradient(-6, -6, 2, 0, 0, p.r);
        g.addColorStop(0, '#a0703a');
        g.addColorStop(1, '#4a2c10');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(0, 0, p.r, 0, TAU);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#1e1208';
        for (const [ex, ey] of [
          [-7, -4],
          [7, -4],
          [0, 7],
        ]) {
          ctx.beginPath();
          ctx.arc(ex, ey, 3, 0, TAU);
          ctx.fill();
        }
      }
    }
    ctx.restore();
  }

  private drawBossBar(b: Boss, o: RenderOptions) {
    const ctx = this.ctx;
    const L = this.layout;
    const w = L.field.w * 0.7;
    const h = Math.max(10, 20 * L.scale);
    const x = L.ox + (L.field.w - w) / 2;
    const y = L.oy + 18 * L.scale;
    ctx.save();
    ctx.fillStyle = 'rgba(0,0,0,0.6)';
    roundRect(ctx, x - 3, y - 3, w + 6, h + 6, h);
    ctx.fill();
    const k = clamp(b.hp / b.maxHp, 0, 1);
    const g = ctx.createLinearGradient(x, 0, x + w, 0);
    g.addColorStop(0, '#ff2d55');
    g.addColorStop(1, '#ffb02e');
    ctx.fillStyle = g;
    roundRect(ctx, x, y, Math.max(h, w * k), h, h / 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.35)';
    roundRect(ctx, x + 2, y + 2, Math.max(0, w * k - 4), h * 0.35, h / 4);
    ctx.fill();
    ctx.font = `800 ${Math.round(h * 0.8)}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(0,0,0,0.8)';
    const label = o.t(`boss.${b.id}.name`);
    ctx.strokeText(label, x + w / 2, y + h / 2 + 1);
    ctx.fillStyle = '#fff';
    ctx.fillText(label, x + w / 2, y + h / 2 + 1);
    ctx.restore();
  }

  private drawWarp(time: number) {
    const ctx = this.ctx;
    const x = FIELD_W;
    const y = FIELD_H - 70;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 6; i++) {
      ctx.strokeStyle = `rgba(255,${100 + i * 25},220,${0.6 - i * 0.08})`;
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.ellipse(x - 6, y, 18 + i * 6, 50 + i * 6, 0, Math.PI / 2 + time * (i % 2 ? 2 : -2), Math.PI * 1.5 + time * (i % 2 ? 2 : -2));
      ctx.stroke();
    }
    ctx.fillStyle = 'rgba(255,120,230,0.2)';
    ctx.fillRect(x - 30, y - 60, 30, 120);
    ctx.restore();
  }

  private drawShield(s: GameState, time: number) {
    const ctx = this.ctx;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const a = 0.4 + 0.2 * Math.sin(time * 6);
    const g = ctx.createLinearGradient(0, FIELD_H - 20, 0, FIELD_H);
    g.addColorStop(0, `rgba(125,249,255,0)`);
    g.addColorStop(0.6, `rgba(125,249,255,${a})`);
    g.addColorStop(1, `rgba(125,249,255,0)`);
    ctx.fillStyle = g;
    ctx.fillRect(0, FIELD_H - 20, FIELD_W, 20);
    ctx.fillStyle = '#bffcff';
    for (let i = 0; i < s.shield; i++) {
      ctx.beginPath();
      ctx.arc(FIELD_W / 2 + (i - 1) * 24, FIELD_H - 10, 4, 0, TAU);
      ctx.fill();
    }
    ctx.restore();
  }

  private drawParticles(ps: Particle[], o: RenderOptions) {
    const ctx = this.ctx;
    for (const p of ps) {
      const k = clamp(p.life / p.maxLife, 0, 1);
      ctx.save();
      ctx.globalAlpha = p.kind === 'confetti' ? Math.min(1, k * 3) : k;
      ctx.translate(p.x, p.y);
      switch (p.kind) {
        case 'text':
          ctx.font = `900 ${p.size}px system-ui, sans-serif`;
          ctx.textAlign = 'center';
          ctx.lineWidth = 4;
          ctx.strokeStyle = 'rgba(0,0,0,0.7)';
          ctx.strokeText(p.text ?? '', 0, 0);
          ctx.fillStyle = p.color;
          ctx.fillText(p.text ?? '', 0, 0);
          break;
        case 'spark':
          ctx.globalCompositeOperation = 'lighter';
          ctx.strokeStyle = p.color;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(0, 0);
          ctx.lineTo(-p.vx * 0.03, -p.vy * 0.03);
          ctx.stroke();
          break;
        case 'shard':
          ctx.rotate(p.rot);
          ctx.fillStyle = p.color;
          ctx.beginPath();
          ctx.moveTo(-p.size / 2, -p.size / 3);
          ctx.lineTo(p.size / 2, -p.size / 4);
          ctx.lineTo(0, p.size / 2);
          ctx.closePath();
          ctx.fill();
          ctx.fillStyle = 'rgba(255,255,255,0.4)';
          ctx.fillRect(-p.size / 4, -p.size / 4, p.size / 3, p.size / 6);
          break;
        case 'confetti':
          ctx.rotate(p.rot);
          ctx.scale(1, Math.cos(p.rot * 2));
          ctx.fillStyle = p.color;
          ctx.fillRect(-p.size, -p.size / 2, p.size * 2, p.size);
          break;
        case 'star':
          ctx.rotate(p.rot);
          ctx.fillStyle = p.color;
          star(ctx, 0, 0, p.size * 1.4, p.size * 0.6, 5);
          ctx.fill();
          break;
        case 'smoke': {
          const g = ctx.createRadialGradient(0, 0, 0, 0, 0, p.size * (2 - k));
          g.addColorStop(0, 'rgba(80,80,80,0.5)');
          g.addColorStop(1, 'rgba(80,80,80,0)');
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(0, 0, p.size * (2 - k), 0, TAU);
          ctx.fill();
          break;
        }
        case 'bubble':
          ctx.strokeStyle = p.color;
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.arc(0, 0, p.size, 0, TAU);
          ctx.stroke();
          break;
        default:
          // feather / leaf
          ctx.rotate(p.rot);
          ctx.fillStyle = p.color;
          ctx.beginPath();
          ctx.ellipse(0, 0, p.size * 1.6, p.size * 0.6, 0, 0, TAU);
          ctx.fill();
      }
      ctx.restore();
    }
    void o;
  }

  private drawSideHero(s: GameState, time: number, o: RenderOptions) {
    const ctx = this.ctx;
    const L = this.layout;
    const panel = L.left;
    const scale = Math.min((panel.h * 0.42) / characterHeight(s.hero), (panel.w * 0.9) / 140);
    if (scale < 0.4) return;
    let pose: Pose = s.heroPose === 'run' || s.heroPose === 'swing' ? 'idle' : s.heroPose;
    if (s.phase === 'levelClear' || s.phase === 'victory') pose = 'victory';
    if (s.phase === 'gameOver') pose = 'defeat';
    if (s.combo >= 10 && pose === 'idle') pose = 'dance';
    const cx = panel.x + panel.w / 2;
    const feet = panel.y + panel.h - panel.h * 0.04;
    ctx.save();
    const g = ctx.createRadialGradient(cx, feet - 4, 4, cx, feet - 4, 90 * scale);
    g.addColorStop(0, 'rgba(0,0,0,0.45)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.ellipse(cx, feet, 90 * scale, 18 * scale, 0, 0, TAU);
    ctx.fill();
    ctx.restore();
    const ball = s.balls.find((b) => !b.captive);
    const lookX = ball ? clamp((ball.x / FIELD_W) * 2 - 1, -1, 1) : 0;
    const lookY = ball ? clamp((ball.y / FIELD_H) * 2 - 1, -1, 1) : 0;
    drawCharacter(ctx, s.hero, cx, feet, { pose, t: time, scale, facing: 1, lookX, lookY, tint: o.heroTint || undefined });
    void o;
  }
}

// ------------------------------------------------------------------ drawing helpers
export function roundRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
export function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  roundRectPath(ctx, x, y, w, h, r);
}
function rivet(ctx: CanvasRenderingContext2D, x: number, y: number, r: number) {
  const g = ctx.createRadialGradient(x - r * 0.3, y - r * 0.3, 0, x, y, r);
  g.addColorStop(0, '#ffffff');
  g.addColorStop(0.5, '#9aa3ad');
  g.addColorStop(1, '#3a4048');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();
}
export function star(ctx: CanvasRenderingContext2D, x: number, y: number, R: number, r: number, n: number) {
  ctx.beginPath();
  for (let i = 0; i < n * 2; i++) {
    const a = (i * Math.PI) / n - Math.PI / 2;
    const rad = i % 2 ? r : R;
    if (i === 0) ctx.moveTo(x + Math.cos(a) * rad, y + Math.sin(a) * rad);
    else ctx.lineTo(x + Math.cos(a) * rad, y + Math.sin(a) * rad);
  }
  ctx.closePath();
}
function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Lighten (amt>0) or darken (amt<0) a #rrggbb colour. Non-hex colours pass through. */
export function shade(hex: string, amt: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  let r = (n >> 16) & 255;
  let g = (n >> 8) & 255;
  let b = n & 255;
  if (amt >= 0) {
    r += (255 - r) * amt;
    g += (255 - g) * amt;
    b += (255 - b) * amt;
  } else {
    r *= 1 + amt;
    g *= 1 + amt;
    b *= 1 + amt;
  }
  return `rgb(${Math.round(r)},${Math.round(g)},${Math.round(b)})`;
}
export function hexA(hex: string, a: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}
export function mix(a: string, b: string, t: number): string {
  const ma = /^#([0-9a-f]{6})$/i.exec(a);
  const mb = /^#([0-9a-f]{6})$/i.exec(b);
  if (!ma || !mb) return a;
  const na = parseInt(ma[1], 16);
  const nb = parseInt(mb[1], 16);
  const c = (s: number) => Math.round(((na >> s) & 255) * (1 - t) + ((nb >> s) & 255) * t);
  return `rgb(${c(16)},${c(8)},${c(0)})`;
}
