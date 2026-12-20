import { describe, expect, it } from 'vitest';
import { AutoPilot, predictX } from '../ai';
import { Game } from '../engine';
import { levelDef } from '../levels';
import { DIFFICULTY, LEVEL_COUNT, isBossLevel, rulesFor } from '../rules';
import { BRICK_COLS, DIFFICULTIES, FIELD_H, FIELD_W, VARIANTS } from '../types';

function run(game: Game, seconds: number, pilot = new AutoPilot(0)) {
  const dt = 1 / 60;
  for (let t = 0; t < seconds; t += dt) {
    const s = game.state;
    if (s.phase === 'gameOver' || s.phase === 'victory') break;
    if (s.phase === 'levelClear') game.nextLevel();
    if (s.phase === 'bossIntro') game.beginPlay();
    game.update(dt, pilot.input(s, t));
    game.events.length = 0;
  }
}

describe('levels', () => {
  it('has 40 well-formed levels with bosses every 10th', () => {
    for (let n = 1; n <= LEVEL_COUNT; n++) {
      const d = levelDef(n);
      expect(d.map.every((r) => r.length === BRICK_COLS)).toBe(true);
      expect(!!d.boss).toBe(isBossLevel(n));
      if (!d.boss) expect(d.map.join('').replace(/[.G]/g, '').length).toBeGreaterThan(8);
    }
    expect(levelDef(40).boss).toBe('kongo');
    expect(levelDef(10).boss).toBe('bruno');
  });
  it('generates endless waves beyond 40', () => {
    expect(levelDef(55).map.length).toBeGreaterThan(5);
  });
});

describe('engine', () => {
  it('keeps balls inside the field and never horizontal', () => {
    const g = new Game({ variant: 'arkanoid', difficulty: 'normal', hero: 'rocco', seed: 1, demo: true });
    const pilot = new AutoPilot(0);
    for (let i = 0; i < 60 * 40; i++) {
      g.update(1 / 60, pilot.input(g.state, i / 60));
      for (const b of g.state.balls) {
        if (b.captive) continue;
        expect(b.x).toBeGreaterThanOrEqual(b.r - 0.01);
        expect(b.x).toBeLessThanOrEqual(FIELD_W - b.r + 0.01);
        if (!b.stuck) expect(Math.abs(b.vy)).toBeGreaterThan(Math.hypot(b.vx, b.vy) * 0.29);
      }
      if (g.state.phase === 'levelClear') g.nextLevel();
    }
  });

  it('every variant and difficulty runs without errors', () => {
    for (const variant of VARIANTS) {
      for (const difficulty of DIFFICULTIES) {
        const g = new Game({ variant, difficulty, hero: 'pip', seed: 7, demo: true });
        run(g, 20);
        expect(Number.isFinite(g.state.score)).toBe(true);
        expect(g.state.balls.every((b) => b.y < FIELD_H + 100)).toBe(true);
      }
    }
  });

  it('the autopilot clears the first level on super easy', () => {
    const g = new Game({ variant: 'arkanoid', difficulty: 'superEasy', hero: 'olle', seed: 3, demo: true });
    run(g, 240);
    expect(g.state.level).toBeGreaterThan(1);
    expect(g.state.stats.xp).toBeGreaterThan(0);
    expect(g.state.stats.stamina).toBeGreaterThan(10);
    expect(g.state.stats.strength).toBeGreaterThan(10);
  });

  it('bosses can be beaten', () => {
    for (const lvl of [10, 20, 30, 40]) {
      const g = new Game({ variant: 'arkanoid', difficulty: 'superEasy', hero: 'hedda', seed: lvl, demo: true, startLevel: lvl });
      expect(g.state.boss).not.toBeNull();
      run(g, 420);
      expect(g.state.level > lvl || g.state.phase === 'victory').toBe(true);
    }
  });

  it('zen never loses lives', () => {
    const g = new Game({ variant: 'zen', difficulty: 'insane', hero: 'rocco', seed: 5 });
    const idle = { left: false, right: false, pointerX: 0, action: true, fireHeld: false };
    for (let i = 0; i < 60 * 30; i++) g.update(1 / 60, idle);
    expect(g.state.lives).toBe(99);
    expect(g.state.phase).not.toBe('gameOver');
  });

  it('a player who does nothing loses on insane', () => {
    const g = new Game({ variant: 'classic', difficulty: 'insane', hero: 'rocco', seed: 5 });
    const idle = { left: false, right: false, pointerX: 0, action: true, fireHeld: false };
    for (let i = 0; i < 60 * 60 && g.state.phase !== 'gameOver'; i++) g.update(1 / 60, idle);
    expect(g.state.phase).toBe('gameOver');
  });

  it('rules and difficulties are consistent', () => {
    expect(rulesFor('double').paddles).toBe(2);
    expect(rulesFor('survival').endless).toBe(true);
    expect(DIFFICULTY.insane.ballSpeed).toBeGreaterThan(DIFFICULTY.superEasy.ballSpeed);
  });

  it('predicts wall bounces', () => {
    expect(predictX(100, 1000, 1, 10)).toBeCloseTo(FIELD_W - 10 - (100 - 10 + 1000 - (FIELD_W - 20)));
    expect(predictX(500, 0, 3, 10)).toBe(500);
  });
});
