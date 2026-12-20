// Demo-mode autopilot. Predicts where each ball will cross the paddle line
// (bouncing off the side walls), aims the bounce towards the remaining bricks,
// grabs good capsules, avoids bad ones and boss projectiles.
import type { InputState } from './engine';
import type { GameState } from './types';
import { FIELD_W } from './types';
import { clamp } from './vec';

const BAD = new Set(['shrink', 'fast']);

export class AutoPilot {
  private aimSide = 0.4;
  private lastHits = -1;
  private wander = 0;
  /** 0 = perfect; higher = sloppier (used for a more human look) */
  constructor(private sloppiness = 0.15) {}

  input(s: GameState, t: number): InputState {
    const p = s.paddles[0];
    const inp: InputState = { left: false, right: false, pointerX: null, action: false, fireHeld: false };
    if (!p) return inp;
    if (s.hits !== this.lastHits) {
      this.lastHits = s.hits;
      this.aimSide = 0.25 + Math.random() * 0.45;
    }
    this.wander = Math.sin(t * 0.7) * 60;
    let target: number | null = null;
    let soonest = Infinity;
    for (const b of s.balls) {
      if (b.captive || b.stuck || b.vy <= 0) continue;
      const tt = (p.y - b.r - b.y) / b.vy;
      if (tt < 0 || tt > soonest) continue;
      soonest = tt;
      target = predictX(b.x, b.vx, tt, b.r);
    }
    if (target !== null) {
      // steer the bounce towards the centre of mass of the remaining bricks
      const alive = s.bricks.filter((b) => b.alive && b.kind !== 'gold');
      let cx = FIELD_W / 2;
      if (alive.length) cx = alive.reduce((a, b) => a + b.x + b.w / 2, 0) / alive.length;
      if (s.boss) cx = s.boss.x;
      const dir = Math.sign(cx - target) || (Math.random() < 0.5 ? -1 : 1);
      const off = dir * this.aimSide;
      target = target - off * (p.w / 2) * 0.8;
      target += (Math.random() - 0.5) * p.w * this.sloppiness * 0.3;
    } else {
      // no ball coming: fetch a good capsule, otherwise hover under the lowest ball
      const cap = s.capsules.filter((c) => !BAD.has(c.kind)).sort((a, b) => b.y - a.y)[0];
      if (cap) target = cap.x;
      else {
        const ball = s.balls.filter((b) => !b.captive).sort((a, b) => b.y - a.y)[0];
        target = ball ? ball.x + this.wander : FIELD_W / 2 + this.wander;
      }
    }
    // dodge bad capsules and projectiles that are about to land
    const threats: { x: number; y: number }[] = [];
    for (const c of s.capsules) if (BAD.has(c.kind) && c.y > p.y - 200) threats.push(c);
    if (s.boss) for (const pr of s.boss.projectiles) if (pr.y > p.y - 260 && pr.vy > 0) threats.push(pr);
    for (const th of threats) {
      if (Math.abs(th.x - target) < p.w / 2 + 30 && soonest > 0.45) target += th.x < target ? p.w * 0.7 : -p.w * 0.7;
    }
    inp.pointerX = clamp(target, p.w / 2, FIELD_W - p.w / 2);
    if (s.phase === 'ready' && s.phaseT > 0.8) inp.action = true;
    if (s.balls.some((b) => b.stuck) && s.phase === 'playing') inp.action = Math.random() < 0.05;
    if (p.laser > 0) inp.fireHeld = true;
    return inp;
  }
}

/** x position after time t for a ball bouncing between the side walls. */
export function predictX(x: number, vx: number, t: number, r: number): number {
  const minX = r;
  const width = FIELD_W - 2 * r;
  let px = x - minX + vx * t;
  const period = 2 * width;
  px = ((px % period) + period) % period;
  if (px > width) px = period - px;
  return px + minX;
}
