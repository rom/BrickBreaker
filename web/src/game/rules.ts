// Rulesets (variants), difficulty presets and the progression maths.
import type { Difficulty, DifficultyDef, PlayerStats, RuleSet, Variant } from './types';

export const DIFFICULTY: Record<Difficulty, DifficultyDef> = {
  superEasy: { id: 'superEasy', ballSpeed: 0.62, paddleWidth: 1.55, lives: 9, capsuleChance: 0.3, badCapsuleShare: 0.02, bossHp: 0.5, bossAggro: 0.45, scoreMul: 0.5, aimAssist: 0.6, enemyRate: 0.3 },
  easy: { id: 'easy', ballSpeed: 0.78, paddleWidth: 1.25, lives: 5, capsuleChance: 0.22, badCapsuleShare: 0.08, bossHp: 0.75, bossAggro: 0.7, scoreMul: 0.75, aimAssist: 0.35, enemyRate: 0.6 },
  normal: { id: 'normal', ballSpeed: 1, paddleWidth: 1, lives: 3, capsuleChance: 0.16, badCapsuleShare: 0.16, bossHp: 1, bossAggro: 1, scoreMul: 1, aimAssist: 0.15, enemyRate: 1 },
  hard: { id: 'hard', ballSpeed: 1.17, paddleWidth: 0.88, lives: 3, capsuleChance: 0.12, badCapsuleShare: 0.24, bossHp: 1.3, bossAggro: 1.3, scoreMul: 1.5, aimAssist: 0, enemyRate: 1.4 },
  superHard: { id: 'superHard', ballSpeed: 1.32, paddleWidth: 0.78, lives: 2, capsuleChance: 0.1, badCapsuleShare: 0.3, bossHp: 1.6, bossAggro: 1.6, scoreMul: 2, aimAssist: 0, enemyRate: 1.8 },
  insane: { id: 'insane', ballSpeed: 1.5, paddleWidth: 0.66, lives: 1, capsuleChance: 0.08, badCapsuleShare: 0.4, bossHp: 2, bossAggro: 2.1, scoreMul: 3, aimAssist: 0, enemyRate: 2.4 },
};

const BASE: RuleSet = {
  variant: 'arkanoid',
  capsules: true,
  enemies: true,
  bosses: true,
  livesLost: true,
  timeLimit: 0,
  descend: 0,
  balls: 1,
  paddles: 1,
  classicSpeedups: false,
  shrinkOnCeiling: false,
  captiveBalls: false,
  endless: false,
};

export function rulesFor(variant: Variant): RuleSet {
  switch (variant) {
    case 'arkanoid':
      return { ...BASE };
    case 'classic':
      return { ...BASE, variant, capsules: false, enemies: false, classicSpeedups: true, shrinkOnCeiling: true };
    case 'progressive':
      return { ...BASE, variant, enemies: false, descend: 7 };
    case 'cavity':
      return { ...BASE, variant, enemies: false, captiveBalls: true };
    case 'double':
      return { ...BASE, variant, enemies: false, balls: 2, paddles: 2 };
    case 'timeAttack':
      return { ...BASE, variant, enemies: false, timeLimit: 100 };
    case 'zen':
      return { ...BASE, variant, enemies: false, livesLost: false };
    case 'survival':
      return { ...BASE, variant, bosses: false, descend: 11, endless: true };
  }
}

/** Number of levels in the campaign (survival is endless). */
export const LEVEL_COUNT = 40;

export function isBossLevel(level: number): boolean {
  return level % 10 === 0 && level <= LEVEL_COUNT;
}

export function baseStats(): PlayerStats {
  return { xp: 0, rank: 0, stamina: 10, strength: 10 };
}

/** XP needed for each rank; ranks are named in i18n under rank.N. */
export const RANK_XP = [0, 500, 1500, 3500, 7000, 12000, 20000, 32000, 50000, 75000, 110000, 160000];

export function rankFor(xp: number): number {
  let r = 0;
  for (let i = 0; i < RANK_XP.length; i++) if (xp >= RANK_XP[i]) r = i;
  return r;
}

/** Reward for clearing a level. Bosses give more of everything. */
export function levelReward(level: number, boss: boolean, diff: DifficultyDef, livesLeft: number, seconds: number) {
  const speedBonus = Math.max(0, 120 - seconds) * 2;
  const xp = Math.round((100 + level * 40 + speedBonus + livesLeft * 25) * (boss ? 3 : 1) * (0.5 + diff.scoreMul / 2));
  return { xp, stamina: boss ? 3 : 1, strength: boss ? 3 : 1 };
}

/** Damage the ball does to bricks: strength makes tough bricks crumble sooner. */
export function brickDamage(strength: number, fire: boolean): number {
  return (fire ? 3 : 1) + Math.floor(Math.max(0, strength - 10) / 12);
}

/** Damage to a boss per hit. */
export function bossDamage(strength: number, fire: boolean): number {
  return (fire ? 2 : 1) * (1 + Math.max(0, strength - 10) * 0.04);
}

/** Stamina shortens stuns and widens the paddle a little. */
export function stunTime(stamina: number): number {
  return Math.max(0.35, 1.6 * (10 / Math.max(10, stamina)));
}
export function staminaWidth(stamina: number): number {
  return 1 + Math.min(0.25, Math.max(0, stamina - 10) * 0.006);
}
