// Shared contracts for BrickBreaker. Every module (engine, renderers,
// characters, scenes, audio, UI) depends only on these types, so each part
// can evolve on its own. Coordinates are in "field units": the playfield is
// FIELD_W x FIELD_H with y pointing down; (0,0) is the inner top-left corner.

export const FIELD_W = 1000;
export const FIELD_H = 1200;
export const PADDLE_Y = 1088; // top edge of the paddle; the hero carries it overhead below this line
export const BRICK_COLS = 14;
export const BRICK_W = FIELD_W / BRICK_COLS; // cell width (brick is drawn with a small gap)
export const BRICK_H = 36;
export const BRICK_TOP = 150; // y of the first brick row
export const BALL_R = 11;

export interface Pt {
  x: number;
  y: number;
}

export type Lang = 'en' | 'sv';

export type Difficulty = 'superEasy' | 'easy' | 'normal' | 'hard' | 'superHard' | 'insane';
export const DIFFICULTIES: Difficulty[] = ['superEasy', 'easy', 'normal', 'hard', 'superHard', 'insane'];

/** Game variants (rulesets) the player picks on the start screen. */
export type Variant =
  | 'arkanoid' // capsules, enemies, silver & gold bricks
  | 'classic' // Breakout 1976: 8 colour rows, speed-ups, paddle shrinks at the ceiling
  | 'progressive' // Super Breakout: the wall creeps down
  | 'cavity' // Super Breakout: captive balls trapped in cavities
  | 'double' // Super Breakout: two paddles, two balls
  | 'timeAttack' // clear each level against the clock
  | 'zen' // no lives lost, no clock, just vibes
  | 'survival'; // endless rows push down; how long can you last?
export const VARIANTS: Variant[] = ['arkanoid', 'classic', 'progressive', 'cavity', 'double', 'timeAttack', 'zen', 'survival'];

export type SceneId = 'arcade' | 'gameRoom' | 'livingRoom' | 'amusementPark' | 'beach' | 'woods' | 'jungle';
export const SCENES: SceneId[] = ['arcade', 'gameRoom', 'livingRoom', 'amusementPark', 'beach', 'woods', 'jungle'];

export type ViewMode = '2d' | '3d';

// ---------------------------------------------------------------------------
// Characters
// ---------------------------------------------------------------------------

/** Playable heroes: anthropomorphic animals who ride the paddle. */
export type HeroId = 'rocco' | 'pip' | 'hedda' | 'olle';
export const HEROES: HeroId[] = ['rocco', 'pip', 'hedda', 'olle'];
// rocco  – Rocco the Raccoon: hoodie, backwards cap, sneakers; arcade wizard
// pip    – Pip the Penguin: bow tie, tiny waistcoat, overly formal
// hedda  – Hedda the Hedgehog: roller skates, punk jacket, spiky attitude
// olle   – Olle the Moose: knitted sweater, glasses, gentle giant

/** Bosses: one every ten levels, Kongo is the level-40 megaboss. */
export type BossId = 'bruno' | 'purrsula' | 'hootsworth' | 'kongo';
export const BOSSES: BossId[] = ['bruno', 'purrsula', 'hootsworth', 'kongo'];
// bruno      – Bruno the Bulldog: arcade bouncer, sunglasses, black suit (L10, game room)
// purrsula   – Countess Purrsula: Persian cat ringmaster, top hat, monocle (L20, amusement park)
// hootsworth – Professor Hootsworth: owl in tweed, mortarboard, pointer (L30, woods)
// kongo      – King Kongo: gorilla tycoon, crown, bathrobe, gold chains (L40, jungle)

/** Small critters: Arkanoid-style drifting enemies and background extras. */
export type CritterId = 'bee' | 'bat' | 'crab' | 'parrot' | 'squirrel' | 'frog' | 'duck' | 'snail';

export type CharacterId = HeroId | BossId | CritterId;

export type Pose =
  | 'idle'
  | 'walk'
  | 'run'
  | 'cheer'
  | 'sad'
  | 'hit'
  | 'throw'
  | 'taunt'
  | 'talk'
  | 'dance'
  | 'dizzy'
  | 'victory'
  | 'defeat'
  | 'swing'
  | 'fly'
  /** arms raised, holding the paddle overhead like a waiter's tray; legs walk/run by opts.speed */
  | 'carry';

export interface CharacterDrawOpts {
  pose: Pose;
  /** seconds; drives every animation (breathing, blinking, limbs) */
  t: number;
  /** 1 = facing right, -1 = facing left */
  facing?: 1 | -1;
  /** 1 => ~200px tall for humanoids (critters ~ 60px) */
  scale?: number;
  /** 0..1, overrides lip-sync while talking */
  mouthOpen?: number;
  /** eye direction, -1..1 */
  lookX?: number;
  lookY?: number;
  /** 0..1 red flash when hurt */
  flash?: number;
  /** optional outfit tint (player colour customisation) */
  tint?: string;
  /** 0..1 locomotion speed for walk / run / carry cycles (0 = standing still) */
  speed?: number;
}

// ---------------------------------------------------------------------------
// Bricks, balls, paddle, capsules
// ---------------------------------------------------------------------------

export type BrickKind =
  | 'normal'
  | 'tough' // 2-3 hits, cracks
  | 'metal' // silver: many hits
  | 'gold' // indestructible
  | 'explosive' // blows up neighbours
  | 'ice' // shatters, slows the ball a bit
  | 'jelly' // wobbly, speeds the ball up
  | 'gift' // always drops a capsule
  | 'captive'; // cavity variant: holds a captive ball

export interface Brick {
  id: number;
  x: number;
  y: number;
  w: number;
  h: number;
  kind: BrickKind;
  hp: number;
  maxHp: number;
  color: string;
  /** 0..1, set to 1 on hit and decays */
  flash: number;
  alive: boolean;
  /** horizontal sway (moving bricks), current offset already applied to x */
  sway?: { amp: number; speed: number; baseX: number; phase: number };
  drop?: PowerUpKind;
  points: number;
  /** classic Breakout row index (0 = top), drives speed-ups */
  row: number;
}

export interface Ball {
  id: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  /** stuck on the paddle (serve / catch) */
  stuck: boolean;
  stuckOffset: number;
  /** paddle index the ball is stuck to */
  paddle: number;
  fire: boolean;
  /** captive (cavity) ball still locked in its brick */
  captive: boolean;
  trail: Pt[];
  spin: number;
}

export interface Paddle {
  x: number; // centre
  y: number; // top
  w: number;
  h: number;
  targetW: number;
  vx: number;
  laser: number; // seconds left
  catch: number;
  magnet: number;
  stun: number; // seconds the paddle is dazed (boss projectile)
  flash: number;
  /** squash & stretch when the ball hits */
  squash: number;
}

export type PowerUpKind =
  | 'expand'
  | 'shrink'
  | 'catch'
  | 'laser'
  | 'slow'
  | 'fast'
  | 'multi'
  | 'fire'
  | 'life'
  | 'warp'
  | 'magnet'
  | 'shield';
export const POWERUPS: PowerUpKind[] = ['expand', 'shrink', 'catch', 'laser', 'slow', 'fast', 'multi', 'fire', 'life', 'warp', 'magnet', 'shield'];

export interface Capsule {
  id: number;
  kind: PowerUpKind;
  x: number;
  y: number;
  vy: number;
  spin: number;
}

export interface Laser {
  x: number;
  y: number;
  vy: number;
}

export interface Enemy {
  id: number;
  kind: CritterId;
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  t: number;
  alive: boolean;
}

export type BossState = 'enter' | 'idle' | 'attack' | 'hurt' | 'dizzy' | 'enrage' | 'defeat';

export interface Projectile {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  rot: number;
  kind: 'pin' | 'yarn' | 'book' | 'banana' | 'coconut' | 'note';
}

export interface Boss {
  id: BossId;
  x: number; // centre
  y: number; // top of the hit box
  w: number;
  h: number;
  hp: number;
  maxHp: number;
  phase: number; // 0,1,2 (megaboss has 3)
  state: BossState;
  stateT: number;
  vx: number;
  flash: number;
  attackCd: number;
  projectiles: Projectile[];
}

export type ParticleKind = 'spark' | 'shard' | 'confetti' | 'star' | 'smoke' | 'text' | 'feather' | 'leaf' | 'bubble';

export interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  color: string;
  size: number;
  rot: number;
  vr: number;
  kind: ParticleKind;
  text?: string;
  gravity: number;
}

// ---------------------------------------------------------------------------
// Levels and rules
// ---------------------------------------------------------------------------

export interface LevelDef {
  number: number; // 1-based
  name: string; // i18n key under levels.*
  scene: SceneId;
  /** brick map rows: one char per column; see levels.ts for the legend */
  map: string[];
  boss?: BossId;
  /** music track id passed to the audio engine */
  music: string;
  /** base ball speed multiplier for this level */
  speed: number;
  /** critters for arkanoid enemies */
  critters: CritterId[];
}

export interface DifficultyDef {
  id: Difficulty;
  ballSpeed: number; // multiplier
  paddleWidth: number; // multiplier
  lives: number;
  capsuleChance: number; // probability a brick drops a capsule
  badCapsuleShare: number; // share of shrink / fast capsules
  bossHp: number; // multiplier
  bossAggro: number; // multiplier on attack rate
  scoreMul: number;
  aimAssist: number; // 0..1 how much the paddle angle is softened
  enemyRate: number;
}

export interface RuleSet {
  variant: Variant;
  capsules: boolean;
  enemies: boolean;
  bosses: boolean;
  livesLost: boolean;
  timeLimit: number; // seconds per level, 0 = none
  descend: number; // px per second the wall descends (progressive / survival)
  balls: number; // balls at serve
  paddles: number; // 1 or 2 (double)
  classicSpeedups: boolean;
  shrinkOnCeiling: boolean;
  captiveBalls: boolean;
  endless: boolean;
}

/** XP, stamina and strength grow with every level won. */
export interface PlayerStats {
  xp: number;
  rank: number; // derived from xp
  stamina: number; // shrugs off boss stuns, + paddle width
  strength: number; // extra brick & boss damage
}

export type Phase = 'intro' | 'ready' | 'playing' | 'paused' | 'lifeLost' | 'levelClear' | 'bossIntro' | 'gameOver' | 'victory';

export interface Announcement {
  id?: number;
  key: string; // i18n key
  params?: Record<string, string | number>;
  t: number; // seconds since shown
  dur: number;
  style: 'big' | 'small' | 'boss' | 'combo';
}

export interface GameState {
  level: number;
  levelDef: LevelDef;
  scene: SceneId;
  variant: Variant;
  difficulty: Difficulty;
  rules: RuleSet;
  hero: HeroId;
  heroPose: Pose;
  heroPoseT: number;
  bricks: Brick[];
  balls: Ball[];
  paddles: Paddle[];
  capsules: Capsule[];
  lasers: Laser[];
  enemies: Enemy[];
  boss: Boss | null;
  particles: Particle[];
  announcements: Announcement[];
  score: number;
  lives: number;
  combo: number;
  comboT: number;
  timeLeft: number;
  /** seconds in the current level */
  elapsed: number;
  /** wall clock of the whole run */
  runTime: number;
  phase: Phase;
  phaseT: number;
  stats: PlayerStats;
  /** stats gained on the last level clear (for the result card) */
  gained: { xp: number; stamina: number; strength: number } | null;
  shake: number;
  shield: number; // hits left on the bottom barrier
  slowMo: number;
  /** offset of the descending wall */
  descend: number;
  demo: boolean;
  bricksBroken: number;
  /** total in-level time scaling of the ball */
  speedMul: number;
  ceilingHit: boolean;
  /** classic speed-up counter */
  hits: number;
  warpOpen: boolean;
  seed: number;
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

export interface Theme {
  id: string;
  /** frame & HUD accent colours */
  accent: string;
  accent2: string;
  frame: string;
  hudBg: string;
  text: string;
  /** brick palette, one per map colour slot (a..h) */
  bricks: string[];
  ball: string;
  paddle: string;
}

export interface RenderOptions {
  theme: Theme;
  quality: 'low' | 'medium' | 'high' | 'ultra';
  showFps: boolean;
  reduceMotion: boolean;
  colorBlind: boolean;
  /** player-chosen outfit colour for the hero ('' = default) */
  heroTint?: string;
  /** translator for any text a renderer draws */
  t: (key: string, params?: Record<string, string | number>) => string;
}

/** Both the 2D canvas renderer and the 3D three.js renderer implement this. */
export interface Renderer {
  readonly mode: ViewMode;
  /** css pixel size of the drawing area and device pixel ratio */
  resize(width: number, height: number, dpr: number): void;
  render(state: GameState, time: number, opts: RenderOptions): void;
  /** map a client (css px) x coordinate to field x, for mouse / touch */
  clientToFieldX(clientX: number): number;
  destroy(): void;
}

// ---------------------------------------------------------------------------
// Audio
// ---------------------------------------------------------------------------

export type SfxName =
  | 'paddle'
  | 'wall'
  | 'brick'
  | 'brickTough'
  | 'brickMetal'
  | 'brickGold'
  | 'explode'
  | 'ice'
  | 'jelly'
  | 'capsule'
  | 'powerup'
  | 'powerdown'
  | 'laser'
  | 'enemyPop'
  | 'lifeLost'
  | 'extraLife'
  | 'levelClear'
  | 'gameOver'
  | 'victory'
  | 'bossHit'
  | 'bossRoar'
  | 'bossDefeat'
  | 'bossThrow'
  | 'stun'
  | 'catch'
  | 'launch'
  | 'warp'
  | 'combo'
  | 'countdown'
  | 'go'
  | 'menuMove'
  | 'menuSelect'
  | 'menuBack'
  | 'levelUp'
  | 'shield';

/** Music track ids: 'title', 'level-1' ... 'level-40', 'boss', 'megaboss', 'victory', 'gameover', 'cutscene', 'survival' */
export type TrackId = string;
