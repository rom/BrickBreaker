// BrickBreaker game engine: a deterministic fixed-step simulation.
//
// The loop design (fixed 240 Hz sub-steps with an accumulator, capped catch-up,
// speed clamp so a fast ball never tunnels) is the one used by Wizard Pinball's
// engine.ts. Pinball uses planck.js (Box2D) for its rigid bodies; a brick
// breaker needs exact, energy-preserving reflections instead, so the ball
// solver here is an axis-separated swept circle-vs-rectangle solver.
import { classicMap, levelDef, randomRow } from './levels';
import {
  DIFFICULTY,
  LEVEL_COUNT,
  baseStats,
  bossDamage,
  brickDamage,
  levelReward,
  rankFor,
  rulesFor,
  staminaWidth,
  stunTime,
} from './rules';
import type {
  Ball,
  Boss,
  BossId,
  Brick,
  BrickKind,
  Capsule,
  CritterId,
  Difficulty,
  DifficultyDef,
  Enemy,
  GameState,
  HeroId,
  LevelDef,
  Paddle,
  ParticleKind,
  Phase,
  PlayerStats,
  Pose,
  PowerUpKind,
  Projectile,
  SfxName,
  Variant,
} from './types';
import { BALL_R, BRICK_COLS, BRICK_H, BRICK_TOP, BRICK_W, FIELD_H, FIELD_W, PADDLE_Y } from './types';
import { clamp, rng } from './vec';

export const FIXED_DT = 1 / 240;
const MAX_STEPS = 12;
const BASE_SPEED = 470;
const MAX_SPEED = 1500;
const BASE_PADDLE_W = 150;
const PADDLE_H = 22;
const MAX_BALLS = 12;
const GAP = 3; // visual gap between bricks
const BOSS_BRICK_TOP = 400;
const SLOT_CHARS = 'abcdefgh';

export interface InputState {
  left: boolean;
  right: boolean;
  /** field x the pointer wants the paddle at, or null */
  pointerX: number | null;
  /** launch / fire laser (edge triggered: set true for one update) */
  action: boolean;
  /** held fire for auto-laser */
  fireHeld: boolean;
}

export type GameEvent =
  | { type: 'sfx'; name: SfxName; pan?: number; pitch?: number; volume?: number }
  | { type: 'music'; track: string }
  | { type: 'intensity'; value: number }
  | { type: 'phase'; phase: Phase }
  | { type: 'bossIntro'; boss: BossId }
  | { type: 'bossDefeated'; boss: BossId }
  | { type: 'levelClear'; level: number }
  | { type: 'levelStart'; level: number }
  | { type: 'gameOver' }
  | { type: 'victory' }
  | { type: 'capsule'; kind: PowerUpKind }
  | { type: 'wave'; level: number };

export interface GameOptions {
  variant: Variant;
  difficulty: Difficulty;
  hero: HeroId;
  startLevel?: number;
  demo?: boolean;
  seed?: number;
  /** player setting: paddle keyboard speed multiplier */
  paddleSpeed?: number;
  /** skip boss intro cut-scenes (demo, or the player turned them off) */
  skipCutscenes?: boolean;
}

interface BossSpec {
  hp: number;
  w: number;
  h: number;
  speed: number;
  cd: number;
  phases: number;
  projectile: Projectile['kind'][];
}

const BOSS_SPECS: Record<BossId, BossSpec> = {
  bruno: { hp: 30, w: 250, h: 220, speed: 150, cd: 2.6, phases: 2, projectile: ['pin'] },
  purrsula: { hp: 38, w: 250, h: 230, speed: 200, cd: 2.3, phases: 2, projectile: ['yarn'] },
  hootsworth: { hp: 46, w: 240, h: 230, speed: 175, cd: 2.0, phases: 2, projectile: ['book', 'note'] },
  kongo: { hp: 80, w: 300, h: 260, speed: 170, cd: 1.8, phases: 3, projectile: ['banana', 'coconut'] },
};

const GOOD_CAPSULES: PowerUpKind[] = ['expand', 'catch', 'laser', 'slow', 'multi', 'fire', 'life', 'warp', 'magnet', 'shield'];
const GOOD_WEIGHTS = [14, 10, 10, 12, 12, 6, 3, 2, 8, 6];
const BAD_CAPSULES: PowerUpKind[] = ['shrink', 'fast'];

const PARTICLE_CAP = 700;

export class Game {
  state: GameState;
  events: GameEvent[] = [];
  readonly diff: DifficultyDef;
  private r: () => number;
  private nextId = 1;
  private acc = 0;
  private expandT = 0;
  private shrinkT = 0;
  private fireT = 0;
  private laserCd = 0;
  private enemyT = 4;
  private chain: { brick: Brick; t: number }[] = [];
  private bossHits: number[] = [];
  private paddleSpeedMul: number;
  private opts: GameOptions;
  private waveT = 0;
  private descendAcc = 0;
  private readyAuto = 0;
  private survivalAcc = 0;
  private resumeTo: Phase = 'playing';
  private classicFlags = { red: false, orange: false };

  constructor(opts: GameOptions) {
    this.opts = opts;
    this.diff = DIFFICULTY[opts.difficulty];
    this.r = rng(opts.seed ?? (Date.now() & 0xffffff));
    this.paddleSpeedMul = opts.paddleSpeed ?? 1;
    const rules = rulesFor(opts.variant);
    const first = levelDef(opts.startLevel ?? 1);
    this.state = {
      level: first.number,
      levelDef: first,
      scene: first.scene,
      variant: opts.variant,
      difficulty: opts.difficulty,
      rules,
      hero: opts.hero,
      heroPose: 'idle',
      heroPoseT: 0,
      bricks: [],
      balls: [],
      paddles: [],
      capsules: [],
      lasers: [],
      enemies: [],
      boss: null,
      particles: [],
      announcements: [],
      score: 0,
      lives: rules.livesLost ? this.diff.lives : 99,
      combo: 0,
      comboT: 0,
      timeLeft: 0,
      elapsed: 0,
      runTime: 0,
      phase: 'ready',
      phaseT: 0,
      stats: baseStats(),
      gained: null,
      shake: 0,
      shield: 0,
      slowMo: 0,
      descend: 0,
      demo: !!opts.demo,
      bricksBroken: 0,
      speedMul: 1,
      ceilingHit: false,
      hits: 0,
      warpOpen: false,
      seed: opts.seed ?? 0,
    };
    this.startLevel(first.number);
  }

  // ------------------------------------------------------------------ helpers
  private emit(e: GameEvent) {
    if (this.events.length < 200) this.events.push(e);
  }
  private sfx(name: SfxName, x = FIELD_W / 2, pitch?: number, volume?: number) {
    this.emit({ type: 'sfx', name, pan: clamp((x / FIELD_W) * 2 - 1, -1, 1) * 0.7, pitch, volume });
  }
  private announce(key: string, style: 'big' | 'small' | 'boss' | 'combo' = 'small', params?: Record<string, string | number>, dur = 2) {
    const a = this.state.announcements;
    if (a.length > 4) a.shift();
    a.push({ id: this.nextId++, key, params, t: 0, dur, style });
  }
  private setPhase(p: Phase) {
    this.state.phase = p;
    this.state.phaseT = 0;
    this.emit({ type: 'phase', phase: p });
  }
  private pose(p: Pose, hold = 0.6) {
    this.state.heroPose = p;
    this.state.heroPoseT = hold;
  }

  get ballSpeed(): number {
    const s = this.state;
    const creep = 1 + Math.min(0.25, s.elapsed / 400);
    return clamp(BASE_SPEED * this.diff.ballSpeed * s.levelDef.speed * s.speedMul * creep, 220, MAX_SPEED);
  }

  private paddleWidth(): number {
    const s = this.state;
    let w = BASE_PADDLE_W * this.diff.paddleWidth * staminaWidth(s.stats.stamina);
    if (this.expandT > 0) w *= 1.55;
    if (this.shrinkT > 0) w *= 0.62;
    if (s.rules.shrinkOnCeiling && s.ceilingHit) w *= 0.55;
    return clamp(w, 50, 420);
  }

  // ------------------------------------------------------------------ level setup
  startLevel(n: number) {
    const s = this.state;
    const def: LevelDef = levelDef(n);
    s.level = n;
    s.levelDef = def;
    s.scene = def.scene;
    s.elapsed = 0;
    s.combo = 0;
    s.capsules = [];
    s.lasers = [];
    s.enemies = [];
    s.particles = [];
    s.speedMul = 1;
    s.ceilingHit = false;
    s.hits = 0;
    s.warpOpen = false;
    s.shield = 0;
    s.gained = null;
    s.descend = 0;
    this.expandT = this.shrinkT = this.fireT = 0;
    this.classicFlags = { red: false, orange: false };
    this.chain = [];
    this.enemyT = 5;
    this.waveT = 0;
    const boss = s.rules.bosses ? def.boss : undefined;
    s.bricks = this.buildBricks(s.rules.variant === 'classic' && !boss ? classicMap() : def.map, !!boss);
    s.boss = boss ? this.makeBoss(boss) : null;
    s.timeLeft = s.rules.timeLimit ? Math.round(clamp(45 + this.destructibleCount() * 0.7, 60, 150) / Math.sqrt(this.diff.ballSpeed)) : 0;
    this.resetPaddles();
    this.serve();
    this.emit({ type: 'levelStart', level: n });
    this.emit({ type: 'music', track: s.rules.endless ? (n % 3 === 0 ? 'survival' : def.music) : def.music });
    this.emit({ type: 'intensity', value: boss ? 0.5 : 0 });
    if (boss && !this.opts.skipCutscenes && !s.demo) {
      this.setPhase('bossIntro');
      this.emit({ type: 'bossIntro', boss });
    } else {
      this.beginPlay();
    }
  }

  /** Called by the UI once a boss intro cut-scene has finished (or immediately). */
  beginPlay() {
    const s = this.state;
    this.setPhase('ready');
    this.readyAuto = s.demo ? 0.9 : 3.2;
    if (s.boss) this.announce(`boss.${s.boss.id}.name`, 'boss', undefined, 2.6);
    else this.announce('hud.levelN', 'big', { n: s.level }, 2.4);
  }

  private destructibleCount() {
    return this.state.bricks.filter((b) => b.alive && b.kind !== 'gold').length;
  }

  private buildBricks(map: string[], boss: boolean): Brick[] {
    const s = this.state;
    const out: Brick[] = [];
    let rows = map;
    let top = BRICK_TOP;
    if (boss) {
      rows = map.filter((r) => r.trim() !== '' && /[^.]/.test(r));
      top = BOSS_BRICK_TOP;
    }
    const lvl = s.level;
    rows.forEach((row, ry) => {
      for (let cx = 0; cx < BRICK_COLS; cx++) {
        const ch = row[cx];
        if (!ch || ch === '.' || ch === ' ') continue;
        const b = this.makeBrick(ch, cx * BRICK_W, top + ry * BRICK_H, ry, lvl);
        if (b) out.push(b);
      }
    });
    if (s.rules.captiveBalls && !boss && !out.some((b) => b.kind === 'captive')) {
      // Cavity variant: two captive balls hidden inside the wall.
      const candidates = out.filter((b) => b.kind === 'normal' || b.kind === 'tough');
      for (let i = 0; i < 2 && candidates.length; i++) {
        const idx = Math.floor(this.r() * candidates.length);
        const c = candidates.splice(idx, 1)[0];
        c.kind = 'captive';
        c.hp = c.maxHp = 2;
        c.color = '#bfefff';
      }
    }
    return out;
  }

  private makeBrick(ch: string, x: number, y: number, row: number, lvl: number): Brick | null {
    let kind: BrickKind = 'normal';
    let hp = 1;
    let slot = row % 8;
    let points = 50 + lvl * 5;
    const lower = ch.toLowerCase();
    if (SLOT_CHARS.includes(ch)) {
      slot = SLOT_CHARS.indexOf(ch);
    } else if (SLOT_CHARS.includes(lower) && ch !== lower) {
      slot = SLOT_CHARS.indexOf(lower);
      kind = 'tough';
      hp = lvl > 20 ? 3 : 2;
      points = 90 + lvl * 6;
    } else {
      switch (ch) {
        case 'M':
          kind = 'metal';
          hp = 3 + Math.floor(lvl / 8);
          points = 50 * hp;
          break;
        case 'G':
          kind = 'gold';
          hp = 9999;
          points = 0;
          break;
        case 'X':
          kind = 'explosive';
          points = 120;
          break;
        case 'I':
          kind = 'ice';
          points = 80;
          break;
        case 'J':
          kind = 'jelly';
          points = 80;
          break;
        case '?':
          kind = 'gift';
          points = 150;
          break;
        case 'C':
          kind = 'captive';
          hp = 2;
          points = 200;
          break;
        case '~':
          break;
        default:
          return null;
      }
    }
    // Classic variant scoring: yellow 1, green 3, orange 5, red 7 (x10).
    if (this.state.rules.variant === 'classic') points = [70, 50, 10, 30, 10, 10, 10, 10][slot] ?? 10;
    const b: Brick = {
      id: this.nextId++,
      x: x + GAP / 2,
      y: y + GAP / 2,
      w: BRICK_W - GAP,
      h: BRICK_H - GAP,
      kind,
      hp,
      maxHp: hp,
      color: slotColor(slot),
      flash: 0,
      alive: true,
      points,
      row,
    };
    if (ch === '~') b.sway = { amp: 26 + (row % 3) * 8, speed: 1.1 + (row % 4) * 0.25, baseX: b.x, phase: row * 0.7 };
    if (kind === 'gift') b.drop = this.pickCapsule(true);
    return b;
  }

  private makeBoss(id: BossId): Boss {
    const spec = BOSS_SPECS[id];
    return {
      id,
      x: FIELD_W / 2,
      y: 120,
      w: spec.w,
      h: spec.h,
      hp: spec.hp * this.diff.bossHp,
      maxHp: spec.hp * this.diff.bossHp,
      phase: 0,
      state: 'enter',
      stateT: 0,
      vx: spec.speed,
      flash: 0,
      attackCd: 3,
      projectiles: [],
    };
  }

  private resetPaddles() {
    const s = this.state;
    const w = this.paddleWidth();
    s.paddles = [];
    for (let i = 0; i < s.rules.paddles; i++) {
      s.paddles.push({
        x: FIELD_W / 2,
        y: PADDLE_Y - i * 96,
        w: i === 0 ? w : w * 0.8,
        h: PADDLE_H,
        targetW: i === 0 ? w : w * 0.8,
        vx: 0,
        laser: 0,
        catch: 0,
        magnet: 0,
        stun: 0,
        flash: 0,
        squash: 0,
      });
    }
  }

  private newBall(x: number, y: number, vx: number, vy: number): Ball {
    return { id: this.nextId++, x, y, vx, vy, r: BALL_R, stuck: false, stuckOffset: 0, paddle: 0, fire: this.fireT > 0, captive: false, trail: [], spin: 0 };
  }

  private serve() {
    const s = this.state;
    s.balls = [];
    const p = s.paddles[0];
    for (let i = 0; i < s.rules.balls; i++) {
      const b = this.newBall(p.x, p.y - BALL_R - 1, 0, 0);
      b.stuck = true;
      b.stuckOffset = s.rules.balls > 1 ? (i === 0 ? -p.w * 0.25 : p.w * 0.25) : (this.r() - 0.5) * p.w * 0.3;
      s.balls.push(b);
    }
    // captive balls sit inside their bricks
    for (const br of s.bricks) {
      if (br.alive && br.kind === 'captive') {
        const cb = this.newBall(br.x + br.w / 2, br.y + br.h / 2, 0, 0);
        cb.captive = true;
        s.balls.push(cb);
      }
    }
  }

  private launch() {
    const s = this.state;
    let any = false;
    for (const b of s.balls) {
      if (!b.stuck) continue;
      const p = s.paddles[b.paddle] ?? s.paddles[0];
      const off = clamp(b.stuckOffset / (p.w / 2), -1, 1);
      const ang = (off * 0.5 + (this.r() - 0.5) * 0.25) * (Math.PI / 4);
      const sp = this.ballSpeed;
      b.vx = Math.sin(ang) * sp;
      b.vy = -Math.cos(ang) * sp;
      b.stuck = false;
      any = true;
    }
    if (any) {
      this.sfx('launch', s.paddles[0].x);
      this.pose('swing', 0.35);
    }
    return any;
  }

  // ------------------------------------------------------------------ main update
  update(dt: number, input: InputState) {
    const s = this.state;
    dt = Math.min(dt, 0.1);
    s.phaseT += dt;
    s.shake = Math.max(0, s.shake - dt * 2.5);
    s.heroPoseT -= dt;
    if (s.heroPoseT <= 0 && s.heroPose !== 'idle') {
      s.heroPose = s.phase === 'gameOver' ? 'defeat' : 'idle';
    }
    for (const a of s.announcements) a.t += dt;
    s.announcements = s.announcements.filter((a) => a.t < a.dur);
    this.updateParticles(dt);

    switch (s.phase) {
      case 'paused':
      case 'bossIntro':
      case 'intro':
        return;
      case 'gameOver':
      case 'victory':
        this.movePaddles(dt, input);
        return;
      case 'levelClear':
        this.movePaddles(dt, input);
        if (s.demo && s.phaseT > 3) this.nextLevel();
        return;
      case 'lifeLost':
        if (s.phaseT > 1.6) {
          if (s.lives <= 0) {
            this.setPhase('gameOver');
            this.pose('defeat', 999);
            this.emit({ type: 'gameOver' });
            this.emit({ type: 'music', track: 'gameover' });
          } else {
            this.resetPaddles();
            this.serve();
            this.setPhase('ready');
            this.readyAuto = s.demo ? 0.9 : 3.2;
          }
        }
        return;
      case 'ready':
        this.movePaddles(dt, input);
        this.stickBalls();
        this.readyAuto -= dt;
        if (input.action || this.readyAuto <= 0) {
          if (this.launch()) this.setPhase('playing');
        }
        return;
      case 'playing':
        break;
    }

    // playing: fixed sub-steps
    s.elapsed += dt;
    s.runTime += dt;
    if (input.action) {
      if (!this.launch()) this.fireLaser();
    } else if (input.fireHeld && s.paddles[0].laser > 0) {
      this.fireLaser();
    }
    this.acc += dt;
    let steps = 0;
    while (this.acc >= FIXED_DT && steps < MAX_STEPS) {
      this.step(FIXED_DT, input);
      this.acc -= FIXED_DT;
      steps++;
      if (s.phase !== 'playing') break;
    }
    if (steps >= MAX_STEPS) this.acc = 0;
    // ball trails (per frame, not per step)
    for (const b of s.balls) {
      if (b.stuck || b.captive) {
        b.trail.length = 0;
        continue;
      }
      b.trail.push({ x: b.x, y: b.y });
      if (b.trail.length > 14) b.trail.shift();
    }
    this.frameTimers(dt);
  }

  private frameTimers(dt: number) {
    const s = this.state;
    if (s.comboT > 0) {
      s.comboT -= dt;
    }
    // speed multiplier relaxes back to 1 (slow / fast capsules, ice, jelly)
    s.speedMul += (1 - s.speedMul) * Math.min(1, dt * 0.05);
    this.expandT = Math.max(0, this.expandT - dt);
    this.shrinkT = Math.max(0, this.shrinkT - dt);
    if (this.fireT > 0) {
      this.fireT -= dt;
      if (this.fireT <= 0) for (const b of s.balls) b.fire = false;
    }
    this.laserCd -= dt;
    for (const p of s.paddles) {
      p.laser = Math.max(0, p.laser - dt);
      p.catch = Math.max(0, p.catch - dt);
      p.magnet = Math.max(0, p.magnet - dt);
      p.stun = Math.max(0, p.stun - dt);
      p.flash = Math.max(0, p.flash - dt * 3);
      p.squash = Math.max(0, p.squash - dt * 5);
    }
    const w = this.paddleWidth();
    s.paddles.forEach((p, i) => (p.targetW = i === 0 ? w : w * 0.8));
    for (const b of s.bricks) b.flash = Math.max(0, b.flash - dt * 4);
    // time attack clock
    if (s.rules.timeLimit && s.timeLeft > 0) {
      s.timeLeft -= dt;
      if (s.timeLeft <= 10 && s.timeLeft + dt > 10) this.announce('hud.hurry', 'big', undefined, 1.5);
      if (s.timeLeft <= 0) {
        s.timeLeft = 30;
        this.announce('hud.timeUp', 'big');
        this.loseLife();
      }
    }
    // survival waves
    if (s.rules.endless) {
      this.waveT += dt;
      this.survivalAcc += dt * 25 * this.diff.scoreMul;
      if (this.survivalAcc >= 1) {
        s.score += Math.floor(this.survivalAcc);
        this.survivalAcc -= Math.floor(this.survivalAcc);
      }
      if (this.waveT > 45) {
        this.waveT = 0;
        s.level++;
        const def = levelDef(s.level);
        s.levelDef = { ...def, map: s.levelDef.map };
        s.scene = def.scene;
        this.announce('hud.wave', 'big', { n: s.level });
        this.emit({ type: 'wave', level: s.level });
        this.emit({ type: 'music', track: s.level % 3 === 0 ? 'survival' : def.music });
        this.sfx('levelUp');
        this.gainStats(levelReward(s.level, false, this.diff, s.lives, 45));
      }
    }
    // Arkanoid enemies
    if (s.rules.enemies && !s.boss) {
      this.enemyT -= dt * this.diff.enemyRate;
      if (this.enemyT <= 0 && s.enemies.length < 3 && s.phase === 'playing') {
        this.enemyT = 9 + this.r() * 6;
        this.spawnEnemy(s.levelDef.critters[Math.floor(this.r() * s.levelDef.critters.length)]);
      }
    }
  }

  private spawnEnemy(kind: CritterId, x?: number, y = -30) {
    const s = this.state;
    s.enemies.push({
      id: this.nextId++,
      kind,
      x: x ?? 120 + this.r() * (FIELD_W - 240),
      y,
      vx: (this.r() - 0.5) * 120,
      vy: 50 + this.r() * 40,
      r: 26,
      t: this.r() * 10,
      alive: true,
    });
  }

  private stickBalls() {
    const s = this.state;
    for (const b of s.balls) {
      if (!b.stuck) continue;
      const p = s.paddles[b.paddle] ?? s.paddles[0];
      b.stuckOffset = clamp(b.stuckOffset, -p.w / 2 + 6, p.w / 2 - 6);
      b.x = p.x + b.stuckOffset;
      b.y = p.y - b.r - 1;
    }
  }

  private movePaddles(dt: number, input: InputState) {
    const s = this.state;
    const p0 = s.paddles[0];
    if (!p0) return;
    const stunMul = p0.stun > 0 ? 0.35 : 1;
    const maxV = 1500 * this.paddleSpeedMul * stunMul;
    let vx = 0;
    if (input.pointerX !== null) {
      const dx = input.pointerX - p0.x;
      vx = clamp(dx / Math.max(dt, 1e-3), -4200 * stunMul, 4200 * stunMul);
    } else {
      const dir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
      const target = dir * maxV;
      const accel = dir === 0 ? 14000 : 9000;
      const dv = target - p0.vx;
      vx = p0.vx + clamp(dv, -accel * dt, accel * dt);
    }
    if (p0.stun > 0) vx += Math.sin(s.runTime * 23) * 140; // dazed wobble
    for (const p of s.paddles) {
      p.w += (p.targetW - p.w) * Math.min(1, dt * 10);
      p.vx = vx;
      p.x += vx * dt;
      const half = p.w / 2;
      const maxX = s.warpOpen ? FIELD_W - half + p.w * 0.9 : FIELD_W - half;
      if (p.x < half) {
        p.x = half;
        p.vx = 0;
      }
      if (p.x > maxX) {
        p.x = maxX;
        p.vx = 0;
      }
    }
    if (s.warpOpen && p0.x + p0.w / 2 > FIELD_W + p0.w * 0.4 && s.phase === 'playing') {
      this.sfx('warp');
      s.score += Math.round(10000 * this.diff.scoreMul);
      this.announce('hud.warp', 'big');
      this.clearLevel();
    }
    if (Math.abs(vx) > 900 && s.heroPose === 'idle') this.pose('run', 0.2);
  }

  // ------------------------------------------------------------------ fixed step
  private step(h: number, input: InputState) {
    const s = this.state;
    this.movePaddles(h, input);
    this.stickBalls();
    // swaying and descending bricks
    if (s.rules.descend) this.descendWall(h);
    for (const b of s.bricks) {
      if (b.sway && b.alive) b.x = b.sway.baseX + Math.sin(s.elapsed * b.sway.speed + b.sway.phase) * b.sway.amp;
    }
    const sp = this.ballSpeed;
    for (const ball of s.balls) {
      if (ball.stuck || ball.captive) continue;
      this.stepBall(ball, h, sp);
    }
    // remove lost balls
    const before = s.balls.length;
    s.balls = s.balls.filter((b) => b.y < FIELD_H + 60);
    if (s.balls.length < before && !s.balls.some((b) => !b.captive)) {
      this.loseLife();
      return;
    }
    this.stepCapsules(h);
    this.stepLasers(h);
    this.stepEnemies(h);
    if (s.boss) this.stepBoss(s.boss, h);
    this.stepChain(h);
    if (s.phase === 'playing' && !s.rules.endless) {
      if (!s.boss && this.destructibleCount() === 0) this.clearLevel();
    }
  }

  private descendWall(h: number) {
    const s = this.state;
    const v = s.rules.descend * (0.7 + 0.3 * this.diff.ballSpeed) * (s.rules.endless ? 1 + (s.level - 1) * 0.04 : 1);
    const dy = v * h;
    s.descend += dy;
    this.descendAcc += dy;
    let lowest = 0;
    for (const b of s.bricks) {
      if (!b.alive) continue;
      b.y += dy;
      if (b.kind !== 'gold') lowest = Math.max(lowest, b.y + b.h);
    }
    for (const ball of s.balls) if (ball.captive) ball.y += dy;
    if (this.descendAcc >= BRICK_H) {
      this.descendAcc -= BRICK_H;
      const row = randomRow((s.level * 977 + Math.floor(s.descend)) | 0);
      for (let cx = 0; cx < BRICK_COLS; cx++) {
        const ch = row[cx];
        if (ch === '.') continue;
        const b = this.makeBrick(ch, cx * BRICK_W, BRICK_TOP - BRICK_H + this.descendAcc, 0, s.level);
        if (b) s.bricks.push(b);
      }
      s.bricks = s.bricks.filter((b) => b.alive);
    }
    if (lowest > PADDLE_Y - 30) {
      this.announce('hud.wallCrash', 'big');
      s.shake = 1;
      // clear the bottom of the wall so play can continue
      for (const b of s.bricks) if (b.alive && b.y + b.h > PADDLE_Y - 330) this.destroyBrick(b, null, false);
      this.loseLife();
    }
  }

  private stepBall(ball: Ball, h: number, speed: number) {
    const s = this.state;
    // keep the speed on target (smoothly, so slow/fast capsules ease in)
    const cur = Math.hypot(ball.vx, ball.vy) || 1;
    const target = cur + (speed - cur) * Math.min(1, h * 3);
    ball.vx *= target / cur;
    ball.vy *= target / cur;
    // magnet bends the ball towards the paddle on its way down
    const p0 = s.paddles[0];
    if (p0.magnet > 0 && ball.vy > 0 && ball.y > FIELD_H * 0.45) ball.vx += clamp(p0.x - ball.x, -200, 200) * 3 * h;
    ball.spin *= 1 - h * 2;

    // --- X axis
    ball.x += ball.vx * h;
    if (ball.x < ball.r) {
      ball.x = ball.r;
      ball.vx = Math.abs(ball.vx);
      this.wallHit(ball);
    } else if (ball.x > FIELD_W - ball.r) {
      ball.x = FIELD_W - ball.r;
      ball.vx = -Math.abs(ball.vx);
      this.wallHit(ball);
    }
    this.collideRects(ball, 'x');
    // --- Y axis
    ball.y += ball.vy * h;
    if (ball.y < ball.r) {
      ball.y = ball.r;
      ball.vy = Math.abs(ball.vy);
      this.wallHit(ball);
      if (s.rules.shrinkOnCeiling && !s.ceilingHit) {
        s.ceilingHit = true;
        this.announce('hud.ceiling', 'small');
        this.sfx('powerdown');
      }
    }
    this.collideRects(ball, 'y');
    this.collidePaddles(ball);
    this.collideEnemies(ball);
    this.collideProjectiles(ball);
    // shield barrier
    if (s.shield > 0 && ball.vy > 0 && ball.y + ball.r > FIELD_H - 12) {
      ball.y = FIELD_H - 12 - ball.r;
      ball.vy = -Math.abs(ball.vy);
      s.shield--;
      this.sfx('shield', ball.x);
      this.burst(ball.x, FIELD_H - 12, 12, '#7df9ff', 'spark');
    }
    // never let the ball go (almost) horizontal: keep at least ~17° from horizontal
    const sp = Math.hypot(ball.vx, ball.vy);
    const minVy = sp * 0.3;
    if (Math.abs(ball.vy) < minVy) {
      ball.vy = (ball.vy >= 0 ? 1 : -1) * minVy;
      ball.vx = Math.sign(ball.vx || 1) * Math.sqrt(Math.max(0, sp * sp - minVy * minVy));
    }
  }

  private wallHit(ball: Ball) {
    this.sfx('wall', ball.x, 1, 0.5);
  }

  /** Axis-separated circle vs rectangle resolution for bricks and the boss. */
  private collideRects(ball: Ball, axis: 'x' | 'y') {
    const s = this.state;
    const r = ball.r;
    let hit = false;
    for (const b of s.bricks) {
      if (!b.alive) continue;
      // broad phase
      if (ball.x + r < b.x || ball.x - r > b.x + b.w || ball.y + r < b.y || ball.y - r > b.y + b.h) continue;
      const cx = clamp(ball.x, b.x, b.x + b.w);
      const cy = clamp(ball.y, b.y, b.y + b.h);
      const dx = ball.x - cx;
      const dy = ball.y - cy;
      if (dx * dx + dy * dy >= r * r) continue;
      const pierce = ball.fire && b.kind !== 'gold' && b.kind !== 'metal';
      if (!hit && !pierce) {
        if (axis === 'x') {
          const off = Math.abs(dy);
          const reach = Math.sqrt(Math.max(0, r * r - off * off));
          if (ball.vx > 0) ball.x = b.x - reach - 0.01;
          else ball.x = b.x + b.w + reach + 0.01;
          ball.vx = -ball.vx;
        } else {
          const off = Math.abs(dx);
          const reach = Math.sqrt(Math.max(0, r * r - off * off));
          if (ball.vy > 0) ball.y = b.y - reach - 0.01;
          else ball.y = b.y + b.h + reach + 0.01;
          ball.vy = -ball.vy;
        }
        hit = true;
      }
      this.hitBrick(b, ball);
    }
    const boss = s.boss;
    if (boss && boss.state !== 'defeat' && boss.state !== 'enter') {
      const bx = boss.x - boss.w / 2;
      const by = boss.y;
      if (!(ball.x + r < bx || ball.x - r > bx + boss.w || ball.y + r < by || ball.y - r > by + boss.h)) {
        const cx = clamp(ball.x, bx, bx + boss.w);
        const cy = clamp(ball.y, by, by + boss.h);
        const dx = ball.x - cx;
        const dy = ball.y - cy;
        if (dx * dx + dy * dy < r * r) {
          if (axis === 'x') {
            ball.x = ball.vx > 0 ? bx - r - 0.01 : bx + boss.w + r + 0.01;
            ball.vx = -ball.vx + boss.vx * 0.2;
          } else {
            ball.y = ball.vy > 0 ? by - r - 0.01 : by + boss.h + r + 0.01;
            ball.vy = -ball.vy;
          }
          this.hitBoss(boss, bossDamage(s.stats.strength, ball.fire), ball.x, ball.y);
        }
      }
    }
  }

  private collidePaddles(ball: Ball) {
    const s = this.state;
    if (ball.vy <= 0) return;
    for (let i = 0; i < s.paddles.length; i++) {
      const p = s.paddles[i];
      const left = p.x - p.w / 2;
      const right = p.x + p.w / 2;
      if (ball.x + ball.r < left || ball.x - ball.r > right) continue;
      if (ball.y + ball.r < p.y || ball.y - ball.r > p.y + p.h) continue;
      // one-way: only from above (the upper paddle in "double" lets balls through from below)
      if (ball.y > p.y + p.h * 0.6) continue;
      const off = clamp((ball.x - p.x) / (p.w / 2), -1, 1);
      const maxAng = (62 - this.diff.aimAssist * 20) * (Math.PI / 180);
      let ang = off * maxAng + clamp(p.vx / 4000, -0.14, 0.14);
      ang = clamp(ang, -maxAng, maxAng);
      const sp = Math.hypot(ball.vx, ball.vy);
      ball.vx = Math.sin(ang) * sp;
      ball.vy = -Math.cos(ang) * sp;
      ball.y = p.y - ball.r - 0.5;
      ball.spin = p.vx / 600;
      p.squash = 1;
      s.hits++;
      if (s.rules.classicSpeedups && (s.hits === 4 || s.hits === 12)) s.speedMul *= 1.12;
      if (s.combo >= 5) this.announce('hud.comboEnd', 'combo', { n: s.combo }, 1.2);
      s.combo = 0;
      if (p.catch > 0) {
        ball.stuck = true;
        ball.paddle = i;
        ball.stuckOffset = ball.x - p.x;
        ball.vx = ball.vy = 0;
        this.sfx('catch', ball.x);
        if (s.phase === 'playing' && s.balls.every((b) => b.stuck || b.captive)) {
          this.readyAuto = 2.5;
        }
      } else {
        this.sfx('paddle', ball.x, 1 + off * 0.12);
      }
      this.pose('swing', 0.3);
      return;
    }
  }

  private collideEnemies(ball: Ball) {
    const s = this.state;
    for (const e of s.enemies) {
      if (!e.alive) continue;
      const dx = ball.x - e.x;
      const dy = ball.y - e.y;
      const rr = ball.r + e.r;
      if (dx * dx + dy * dy < rr * rr) {
        const d = Math.hypot(dx, dy) || 1;
        const nx = dx / d;
        const ny = dy / d;
        const dot = ball.vx * nx + ball.vy * ny;
        if (dot < 0) {
          ball.vx -= 2 * dot * nx;
          ball.vy -= 2 * dot * ny;
        }
        this.popEnemy(e);
      }
    }
  }

  private collideProjectiles(ball: Ball) {
    const boss = this.state.boss;
    if (!boss) return;
    for (const p of boss.projectiles) {
      const dx = ball.x - p.x;
      const dy = ball.y - p.y;
      const rr = ball.r + p.r;
      if (dx * dx + dy * dy < rr * rr) {
        p.vy = -Math.abs(p.vy) - 200;
        p.vx += dx * 4;
        this.state.score += 50;
        this.burst(p.x, p.y, 6, '#fff', 'star');
        this.sfx('enemyPop', p.x, 1.4, 0.6);
      }
    }
  }

  // ------------------------------------------------------------------ bricks
  private hitBrick(b: Brick, ball: Ball | null, laser = false) {
    const s = this.state;
    b.flash = 1;
    if (b.kind === 'gold') {
      this.sfx('brickGold', b.x + b.w / 2);
      this.burst(ball?.x ?? b.x + b.w / 2, ball?.y ?? b.y + b.h, 3, '#ffe27a', 'spark');
      return;
    }
    let dmg = brickDamage(s.stats.strength, !!ball?.fire);
    if (laser) dmg = b.kind === 'metal' ? 1 : Math.max(1, dmg - 1);
    b.hp -= dmg;
    if (b.hp > 0) {
      this.sfx(b.kind === 'metal' ? 'brickMetal' : 'brickTough', b.x + b.w / 2, 1 + (b.maxHp - b.hp) * 0.08);
      this.burst(b.x + b.w / 2, b.y + b.h / 2, 4, b.kind === 'metal' ? '#d8e0ea' : b.color, 'shard');
      return;
    }
    this.destroyBrick(b, ball, true);
  }

  private destroyBrick(b: Brick, ball: Ball | null, scored: boolean) {
    const s = this.state;
    if (!b.alive) return;
    b.alive = false;
    const cx = b.x + b.w / 2;
    const cy = b.y + b.h / 2;
    if (scored) {
      s.combo++;
      s.comboT = 2;
      s.bricksBroken++;
      const mul = 1 + Math.min(3, Math.floor(s.combo / 5) * 0.5);
      const pts = Math.round(b.points * mul * this.diff.scoreMul);
      s.score += pts;
      if (s.combo > 0 && s.combo % 10 === 0) {
        this.announce('hud.combo', 'combo', { n: s.combo }, 1.4);
        this.sfx('combo', cx);
        this.pose('cheer', 0.8);
        this.emit({ type: 'intensity', value: Math.min(1, 0.3 + s.combo / 40) });
      }
      this.floatText(cx, cy, String(pts), mul > 1 ? '#ffe066' : '#ffffff');
      // classic: first contact with orange / red rows speeds the ball up
      if (s.rules.classicSpeedups && b.row <= 5 && b.row >= 2) {
        const key = b.row <= 3 ? 'red' : 'orange';
        if (!this.classicFlags[key]) {
          this.classicFlags[key] = true;
          s.speedMul *= 1.12;
        }
      }
    }
    const pitch = 1 + Math.min(1.2, s.combo * 0.045);
    switch (b.kind) {
      case 'explosive':
        this.sfx('explode', cx);
        s.shake = Math.min(1, s.shake + 0.5);
        this.burst(cx, cy, 26, '#ff9b3d', 'spark');
        this.burst(cx, cy, 8, '#555', 'smoke');
        for (const o of s.bricks) {
          if (!o.alive || o === b) continue;
          if (Math.abs(o.x + o.w / 2 - cx) < BRICK_W * 1.6 && Math.abs(o.y + o.h / 2 - cy) < BRICK_H * 1.6 && o.kind !== 'gold') {
            this.chain.push({ brick: o, t: 0.09 });
          }
        }
        break;
      case 'ice':
        this.sfx('ice', cx);
        s.speedMul *= 0.9;
        this.burst(cx, cy, 14, '#d4f6ff', 'shard');
        break;
      case 'jelly':
        this.sfx('jelly', cx);
        s.speedMul *= 1.08;
        this.burst(cx, cy, 12, b.color, 'bubble');
        break;
      case 'metal':
        this.sfx('brickMetal', cx, 0.7);
        this.burst(cx, cy, 14, '#e6edf5', 'shard');
        break;
      case 'captive': {
        const cb = s.balls.find((x) => x.captive && Math.abs(x.x - cx) < b.w && Math.abs(x.y - cy) < b.h * 1.5);
        if (cb) {
          cb.captive = false;
          const sp = this.ballSpeed;
          cb.vx = (this.r() - 0.5) * sp;
          cb.vy = sp * 0.8;
          this.announce('hud.captiveFree', 'small');
        }
        this.sfx('extraLife', cx, 1.2, 0.6);
        this.burst(cx, cy, 16, '#bfefff', 'shard');
        break;
      }
      default:
        this.sfx('brick', cx, pitch);
        this.burst(cx, cy, 12, b.color, 'shard');
    }
    // capsule drop
    if (s.rules.capsules && scored) {
      const drop = b.drop ?? (this.r() < this.diff.capsuleChance && s.capsules.length < 3 ? this.pickCapsule(false) : undefined);
      if (drop) s.capsules.push({ id: this.nextId++, kind: drop, x: cx, y: cy, vy: 190 + this.r() * 40, spin: 0 });
    }
    void ball;
  }

  private stepChain(h: number) {
    if (!this.chain.length) return;
    for (const c of this.chain) c.t -= h;
    const ready = this.chain.filter((c) => c.t <= 0);
    this.chain = this.chain.filter((c) => c.t > 0);
    for (const c of ready) this.destroyBrick(c.brick, null, true);
  }

  private pickCapsule(gift: boolean): PowerUpKind {
    if (!gift && this.r() < this.diff.badCapsuleShare) return BAD_CAPSULES[Math.floor(this.r() * BAD_CAPSULES.length)];
    const total = GOOD_WEIGHTS.reduce((a, b) => a + b, 0);
    let x = this.r() * total;
    for (let i = 0; i < GOOD_CAPSULES.length; i++) {
      x -= GOOD_WEIGHTS[i];
      if (x <= 0) return GOOD_CAPSULES[i];
    }
    return 'expand';
  }

  // ------------------------------------------------------------------ capsules / lasers / enemies
  private stepCapsules(h: number) {
    const s = this.state;
    for (const c of s.capsules) {
      c.y += c.vy * h;
      c.spin += h * 4;
      for (const p of s.paddles) {
        if (c.y + 14 > p.y && c.y - 14 < p.y + p.h && Math.abs(c.x - p.x) < p.w / 2 + 22) {
          this.applyCapsule(c.kind, c.x);
          c.y = FIELD_H + 100;
          break;
        }
      }
    }
    s.capsules = s.capsules.filter((c) => c.y < FIELD_H + 40);
  }

  applyCapsule(kind: PowerUpKind, x = FIELD_W / 2) {
    const s = this.state;
    const p = s.paddles[0];
    s.score += Math.round(250 * this.diff.scoreMul);
    this.emit({ type: 'capsule', kind });
    const bad = kind === 'shrink' || kind === 'fast';
    this.sfx(bad ? 'powerdown' : 'powerup', x);
    this.pose(bad ? 'hit' : 'cheer', 0.7);
    this.announce(`power.${kind}`, 'small', undefined, 1.6);
    this.burst(x, p.y, 18, bad ? '#ff5a5a' : '#7dff9a', 'star');
    switch (kind) {
      case 'expand':
        this.expandT = 25;
        this.shrinkT = 0;
        break;
      case 'shrink':
        this.shrinkT = 15;
        this.expandT = 0;
        break;
      case 'catch':
        for (const q of s.paddles) q.catch = 20;
        break;
      case 'laser':
        for (const q of s.paddles) q.laser = 15;
        break;
      case 'slow':
        s.speedMul = Math.max(0.55, s.speedMul * 0.7);
        break;
      case 'fast':
        s.speedMul = Math.min(1.6, s.speedMul * 1.25);
        break;
      case 'multi': {
        const live = s.balls.filter((b) => !b.captive);
        const src = live.find((b) => !b.stuck) ?? live[0];
        if (!src) break;
        if (src.stuck) this.launch();
        const sp = this.ballSpeed;
        for (let i = 0; i < 2 && s.balls.length < MAX_BALLS; i++) {
          const a = Math.atan2(src.vy || -1, src.vx) + (i === 0 ? 0.45 : -0.45);
          const nb = this.newBall(src.x, src.y, Math.cos(a) * sp, Math.sin(a) * sp);
          if (nb.vy > -50) nb.vy = -sp * 0.6;
          s.balls.push(nb);
        }
        break;
      }
      case 'fire':
        this.fireT = 10;
        for (const b of s.balls) b.fire = true;
        break;
      case 'life':
        s.lives++;
        this.sfx('extraLife', x);
        break;
      case 'warp':
        s.warpOpen = true;
        break;
      case 'magnet':
        for (const q of s.paddles) q.magnet = 15;
        break;
      case 'shield':
        s.shield = 3;
        break;
    }
  }

  private fireLaser() {
    const s = this.state;
    if (this.laserCd > 0) return;
    let fired = false;
    for (const p of s.paddles) {
      if (p.laser <= 0) continue;
      s.lasers.push({ x: p.x - p.w / 2 + 12, y: p.y - 4, vy: -1500 }, { x: p.x + p.w / 2 - 12, y: p.y - 4, vy: -1500 });
      fired = true;
    }
    if (fired) {
      this.laserCd = 0.22;
      this.sfx('laser', s.paddles[0].x);
    }
  }

  private stepLasers(h: number) {
    const s = this.state;
    for (const l of s.lasers) {
      l.y += l.vy * h;
      for (const b of s.bricks) {
        if (b.alive && l.x > b.x && l.x < b.x + b.w && l.y > b.y && l.y < b.y + b.h) {
          this.hitBrick(b, null, true);
          l.y = -100;
          break;
        }
      }
      for (const e of s.enemies) {
        if (e.alive && Math.abs(l.x - e.x) < e.r && Math.abs(l.y - e.y) < e.r) {
          this.popEnemy(e);
          l.y = -100;
        }
      }
      const boss = s.boss;
      if (boss && boss.state !== 'defeat' && boss.state !== 'enter' && Math.abs(l.x - boss.x) < boss.w / 2 && l.y > boss.y && l.y < boss.y + boss.h) {
        this.hitBoss(boss, bossDamage(s.stats.strength, false) * 0.4, l.x, l.y);
        l.y = -100;
      }
    }
    s.lasers = s.lasers.filter((l) => l.y > -20);
  }

  private stepEnemies(h: number) {
    const s = this.state;
    for (const e of s.enemies) {
      e.t += h;
      e.x += (e.vx + Math.sin(e.t * 1.7) * 110) * h;
      e.y += e.vy * h * (e.y < BRICK_TOP ? 2 : 1);
      if (e.x < e.r) e.vx = Math.abs(e.vx);
      if (e.x > FIELD_W - e.r) e.vx = -Math.abs(e.vx);
      // bump off bricks by drifting sideways
      for (const p of s.paddles) {
        if (Math.abs(e.x - p.x) < p.w / 2 + e.r && Math.abs(e.y - (p.y + p.h / 2)) < e.r + p.h / 2) this.popEnemy(e);
      }
      if (e.y > FIELD_H + 40) e.alive = false;
    }
    s.enemies = s.enemies.filter((e) => e.alive);
  }

  private popEnemy(e: Enemy) {
    const s = this.state;
    if (!e.alive) return;
    e.alive = false;
    s.score += Math.round(150 * this.diff.scoreMul);
    this.floatText(e.x, e.y, '150', '#9dffb0');
    this.burst(e.x, e.y, 14, '#ffffff', e.kind === 'parrot' || e.kind === 'duck' ? 'feather' : 'star');
    this.sfx('enemyPop', e.x);
  }

  // ------------------------------------------------------------------ boss
  private stepBoss(boss: Boss, h: number) {
    const s = this.state;
    const spec = BOSS_SPECS[boss.id];
    boss.stateT += h;
    boss.flash = Math.max(0, boss.flash - h * 3);
    if (boss.state === 'enter') {
      if (boss.stateT > 1.2) this.bossState(boss, 'idle');
    } else if (boss.state === 'defeat') {
      if (boss.stateT > 2.6 && s.phase === 'playing') {
        s.boss = null;
        this.clearLevel();
        return;
      }
    } else {
      if (boss.state === 'hurt' && boss.stateT > 0.35) this.bossState(boss, 'idle');
      if (boss.state === 'dizzy' && boss.stateT > 2.2) this.bossState(boss, 'idle');
      if (boss.state === 'enrage' && boss.stateT > 1.2) this.bossState(boss, 'idle');
      if (boss.state === 'attack' && boss.stateT > 0.5) this.bossState(boss, 'idle');
      const speedMul = (1 + boss.phase * 0.35) * (boss.state === 'dizzy' ? 0.2 : 1);
      boss.x += boss.vx * speedMul * h;
      const half = boss.w / 2 + 10;
      if (boss.x < half) {
        boss.x = half;
        boss.vx = Math.abs(spec.speed);
      } else if (boss.x > FIELD_W - half) {
        boss.x = FIELD_W - half;
        boss.vx = -Math.abs(spec.speed);
      }
      if (this.r() < h * 0.4) boss.vx = -boss.vx; // change of mind
      if (boss.state !== 'dizzy') {
        boss.attackCd -= h * this.diff.bossAggro * (1 + boss.phase * 0.3);
        if (boss.attackCd <= 0) {
          boss.attackCd = spec.cd * (0.7 + this.r() * 0.6);
          this.bossAttack(boss);
        }
      }
      // megaboss summons minions in phase 2+
      if (boss.id === 'kongo' && boss.phase >= 1 && s.enemies.length < 2 && this.r() < h * 0.25) {
        this.spawnEnemy(this.r() < 0.5 ? 'parrot' : 'frog', boss.x, boss.y + boss.h);
      }
    }
    // projectiles
    for (const pr of boss.projectiles) {
      const grav = pr.kind === 'coconut' ? 900 : pr.kind === 'book' ? 600 : pr.kind === 'yarn' ? 500 : 380;
      pr.vy += grav * h;
      if (pr.kind === 'banana') pr.vx += Math.sin(pr.rot * 0.5) * 500 * h;
      if (pr.kind === 'note') pr.vx = Math.sin(pr.rot * 2) * 220;
      pr.x += pr.vx * h;
      pr.y += pr.vy * h;
      pr.rot += h * 8;
      if (pr.kind === 'yarn' && (pr.x < pr.r || pr.x > FIELD_W - pr.r)) pr.vx = -pr.vx;
      for (const p of s.paddles) {
        if (pr.y + pr.r > p.y && pr.y - pr.r < p.y + p.h && Math.abs(pr.x - p.x) < p.w / 2 + pr.r) {
          p.stun = stunTime(s.stats.stamina);
          p.flash = 1;
          s.shake = Math.min(1, s.shake + 0.4);
          this.sfx('stun', pr.x);
          this.pose('dizzy', p.stun);
          this.burst(pr.x, pr.y, 10, '#fff2a8', 'star');
          pr.y = FIELD_H + 200;
          break;
        }
      }
    }
    boss.projectiles = boss.projectiles.filter((p) => p.y < FIELD_H + 50 && p.y > -300);
  }

  private bossState(boss: Boss, st: Boss['state']) {
    boss.state = st;
    boss.stateT = 0;
  }

  private bossAttack(boss: Boss) {
    const s = this.state;
    const spec = BOSS_SPECS[boss.id];
    this.bossState(boss, 'attack');
    const p = s.paddles[0];
    const count = 1 + boss.phase + (this.diff.bossAggro > 1.5 ? 1 : 0);
    for (let i = 0; i < count; i++) {
      const kind = spec.projectile[Math.floor(this.r() * spec.projectile.length)];
      const sx = boss.x + (this.r() - 0.5) * boss.w * 0.6;
      const sy = boss.y + boss.h * 0.55;
      const tx = p.x + (this.r() - 0.5) * 240 * (i + 1);
      const t = kind === 'coconut' ? 1.1 : 1.5;
      const grav = kind === 'coconut' ? 900 : kind === 'book' ? 600 : kind === 'yarn' ? 500 : 380;
      const vy = (p.y - sy - 0.5 * grav * t * t) / t;
      s.boss!.projectiles.push({ x: sx, y: sy, vx: (tx - sx) / t, vy, r: kind === 'coconut' ? 22 : 16, rot: this.r() * 6, kind });
    }
    this.sfx('bossThrow', boss.x);
  }

  private hitBoss(boss: Boss, dmg: number, x: number, y: number) {
    const s = this.state;
    if (boss.state === 'defeat') return;
    boss.hp -= dmg;
    boss.flash = 1;
    s.score += Math.round(200 * this.diff.scoreMul);
    s.shake = Math.min(1, s.shake + 0.25);
    this.floatText(x, y, '200', '#ffb3b3');
    this.burst(x, y, 10, '#ffd0d0', 'star');
    this.sfx('bossHit', x);
    const now = s.elapsed;
    this.bossHits = this.bossHits.filter((t) => now - t < 2.2);
    this.bossHits.push(now);
    if (boss.hp <= 0) {
      boss.hp = 0;
      this.bossState(boss, 'defeat');
      boss.projectiles = [];
      s.score += Math.round(10000 * (1 + ['bruno', 'purrsula', 'hootsworth', 'kongo'].indexOf(boss.id)) * this.diff.scoreMul);
      this.sfx('bossDefeat', boss.x);
      this.announce(`boss.${boss.id}.defeat`, 'boss', undefined, 2.5);
      this.emit({ type: 'bossDefeated', boss: boss.id });
      this.emit({ type: 'intensity', value: 0 });
      s.shake = 1;
      s.slowMo = 1.2;
      this.pose('victory', 2.5);
      for (let i = 0; i < 4; i++) this.burst(boss.x + (this.r() - 0.5) * boss.w, boss.y + this.r() * boss.h, 24, ['#ffd23f', '#ff5ea8', '#5ef0ff', '#9dff6b'][i], 'confetti');
      for (const b of s.bricks) if (b.alive) this.chain.push({ brick: b, t: 0.3 + this.r() * 1.2 });
      for (const b of s.balls) b.fire = false;
      return;
    }
    const spec = BOSS_SPECS[boss.id];
    const phaseNow = Math.min(spec.phases - 1, Math.floor((1 - boss.hp / boss.maxHp) * spec.phases));
    if (phaseNow > boss.phase) {
      boss.phase = phaseNow;
      this.bossState(boss, 'enrage');
      this.sfx('bossRoar', boss.x);
      this.announce(`boss.${boss.id}.enrage`, 'boss', undefined, 2);
      this.emit({ type: 'intensity', value: 0.6 + boss.phase * 0.2 });
      s.shake = 1;
    } else if (this.bossHits.length >= 3 && boss.state !== 'dizzy') {
      this.bossHits = [];
      this.bossState(boss, 'dizzy');
      this.announce('boss.dizzy', 'small');
    } else if (boss.state === 'idle' || boss.state === 'attack') {
      this.bossState(boss, 'hurt');
    }
  }

  // ------------------------------------------------------------------ life / level flow
  private loseLife() {
    const s = this.state;
    if (s.phase !== 'playing') return;
    s.shake = 0.8;
    this.pose('sad', 1.6);
    if (!s.rules.livesLost) {
      // zen: just serve again
      this.sfx('powerdown');
      this.announce('hud.zenOops', 'small');
      this.resetPaddles();
      this.serve();
      this.setPhase('ready');
      this.readyAuto = 1.2;
      return;
    }
    s.lives--;
    this.sfx('lifeLost');
    this.expandT = this.shrinkT = this.fireT = 0;
    s.capsules = [];
    s.lasers = [];
    s.balls = s.balls.filter((b) => b.captive);
    if (s.boss) s.boss.projectiles = [];
    this.setPhase('lifeLost');
  }

  private gainStats(g: { xp: number; stamina: number; strength: number }) {
    const st: PlayerStats = this.state.stats;
    const oldRank = st.rank;
    st.xp += g.xp;
    st.stamina += g.stamina;
    st.strength += g.strength;
    st.rank = rankFor(st.xp);
    this.state.gained = g;
    if (st.rank > oldRank) {
      this.announce('hud.rankUp', 'big', { rank: `rank.${st.rank}` }, 2.5);
      this.sfx('levelUp');
    }
  }

  private clearLevel() {
    const s = this.state;
    if (s.phase !== 'playing') return;
    const boss = !!s.levelDef.boss && s.rules.bosses;
    const bonus = Math.round((1000 + Math.max(0, 150 - s.elapsed) * 20 + (s.rules.timeLimit ? s.timeLeft * 100 : 0)) * this.diff.scoreMul);
    s.score += bonus;
    this.gainStats(levelReward(s.level, boss, this.diff, s.lives, s.elapsed));
    s.balls = [];
    s.capsules = [];
    s.lasers = [];
    s.enemies = [];
    this.pose('victory', 3);
    this.sfx('levelClear');
    for (let i = 0; i < 3; i++) this.burst(200 + i * 300, 500, 30, ['#ffd23f', '#ff5ea8', '#5ef0ff'][i], 'confetti');
    if (s.level >= LEVEL_COUNT && !s.rules.endless) {
      this.setPhase('victory');
      this.emit({ type: 'victory' });
      this.emit({ type: 'music', track: 'victory' });
      return;
    }
    this.setPhase('levelClear');
    this.emit({ type: 'levelClear', level: s.level });
    void bonus;
  }

  /** Continue after the level-clear card. */
  nextLevel() {
    if (this.state.phase !== 'levelClear') return;
    this.startLevel(this.state.level + 1);
  }

  setPaused(on: boolean) {
    const s = this.state;
    if (on && (s.phase === 'playing' || s.phase === 'ready')) {
      this.resumeTo = s.phase;
      s.phase = 'paused';
    } else if (!on && s.phase === 'paused') {
      s.phase = this.resumeTo;
    }
  }

  // ------------------------------------------------------------------ particles
  private burst(x: number, y: number, n: number, color: string, kind: ParticleKind) {
    const s = this.state;
    for (let i = 0; i < n && s.particles.length < PARTICLE_CAP; i++) {
      const a = this.r() * Math.PI * 2;
      const sp = (kind === 'smoke' ? 40 : 120) + this.r() * (kind === 'confetti' ? 520 : 320);
      const life = kind === 'confetti' ? 1.6 + this.r() : kind === 'smoke' ? 1 + this.r() * 0.6 : 0.45 + this.r() * 0.5;
      s.particles.push({
        x,
        y,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp - (kind === 'confetti' ? 300 : 60),
        life,
        maxLife: life,
        color,
        size: kind === 'shard' ? 5 + this.r() * 7 : kind === 'smoke' ? 14 + this.r() * 14 : 3 + this.r() * 5,
        rot: this.r() * 6.28,
        vr: (this.r() - 0.5) * 14,
        kind,
        gravity: kind === 'smoke' ? -40 : kind === 'bubble' ? -120 : kind === 'feather' || kind === 'leaf' ? 120 : 900,
      });
    }
  }

  private floatText(x: number, y: number, text: string, color: string) {
    const s = this.state;
    if (s.particles.length >= PARTICLE_CAP) return;
    s.particles.push({ x, y, vx: 0, vy: -90, life: 0.9, maxLife: 0.9, color, size: 22, rot: 0, vr: 0, kind: 'text', text, gravity: 0 });
  }

  private updateParticles(dt: number) {
    const s = this.state;
    for (const p of s.particles) {
      p.life -= dt;
      p.vy += p.gravity * dt;
      if (p.kind === 'confetti' || p.kind === 'feather' || p.kind === 'leaf') {
        p.vx *= 1 - dt * 1.8;
        p.vy = Math.min(p.vy, 260);
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.rot += p.vr * dt;
    }
    s.particles = s.particles.filter((p) => p.life > 0);
  }
}

/** Default palette for colour slots a..h (themes can override when drawing). */
export const DEFAULT_SLOT_COLORS = ['#ff4d5e', '#ff9f43', '#ffd93d', '#4cd964', '#3ec7ff', '#4f7cff', '#a66bff', '#ff6bcb'];
export function slotColor(slot: number): string {
  return DEFAULT_SLOT_COLORS[((slot % 8) + 8) % 8];
}

export type { Capsule, Paddle };
