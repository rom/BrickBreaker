// Persistent settings, themes and the player profile (localStorage).
import { detectLang, t } from '../i18n';
import type { Difficulty, HeroId, Lang, RenderOptions, Theme, Variant, ViewMode } from './types';
import { DIFFICULTIES, HEROES, VARIANTS } from './types';

export type Action = 'left' | 'right' | 'launch' | 'pause' | 'view' | 'mute' | 'fullscreen' | 'help';
export const ACTIONS: Action[] = ['left', 'right', 'launch', 'pause', 'view', 'mute', 'fullscreen', 'help'];

/** Each action has a primary and an alternative key (KeyboardEvent.code). */
export const DEFAULT_KEYS: Record<Action, [string, string]> = {
  left: ['ArrowLeft', 'KeyA'],
  right: ['ArrowRight', 'KeyD'],
  launch: ['Space', 'ArrowUp'],
  pause: ['KeyP', 'Escape'],
  view: ['KeyV', ''],
  mute: ['KeyM', ''],
  fullscreen: ['KeyF', ''],
  help: ['KeyH', 'F1'],
};

export interface Settings {
  lang: Lang;
  view: ViewMode;
  difficulty: Difficulty;
  variant: Variant;
  hero: HeroId;
  quality: RenderOptions['quality'];
  cutscenes: boolean;
  demoIdle: boolean;
  showFps: boolean;
  reduceMotion: boolean;
  shake: boolean;
  colorBlind: boolean;
  theme: string;
  ballColor: string; // '' = theme default
  paddleColor: string;
  heroTint: string;
  master: number;
  music: number;
  sfx: number;
  muted: boolean;
  paddleSpeed: number;
  mouse: boolean;
  keys: Record<Action, [string, string]>;
}

export const THEMES: Theme[] = [
  {
    id: 'neon',
    accent: '#ff3df0',
    accent2: '#3df5ff',
    frame: '#2b1352',
    hudBg: 'rgba(18,8,40,0.72)',
    text: '#ffffff',
    bricks: ['#ff4d5e', '#ff9f43', '#ffd93d', '#4cd964', '#3ec7ff', '#4f7cff', '#a66bff', '#ff6bcb'],
    ball: '#ffffff',
    paddle: '#ff3df0',
  },
  {
    id: 'retro',
    accent: '#c8c8c8',
    accent2: '#ffcc33',
    frame: '#3a3a3a',
    hudBg: 'rgba(0,0,0,0.8)',
    text: '#e8e8e8',
    bricks: ['#c84848', '#c66c3a', '#a2a22a', '#48a048', '#48a0a0', '#4848c8', '#9048c8', '#c848a0'],
    ball: '#e8e8e8',
    paddle: '#42a2c8',
  },
  {
    id: 'candy',
    accent: '#ff7eb6',
    accent2: '#7ee8ff',
    frame: '#ffb3d1',
    hudBg: 'rgba(120,40,90,0.65)',
    text: '#fff7fb',
    bricks: ['#ff8fab', '#ffb86b', '#fff07a', '#9cf59c', '#8ee3ff', '#a5b4ff', '#d3a6ff', '#ffa6e1'],
    ball: '#fffbe0',
    paddle: '#ff7eb6',
  },
  {
    id: 'forest',
    accent: '#9bd36a',
    accent2: '#ffcf6b',
    frame: '#4a3420',
    hudBg: 'rgba(25,35,18,0.75)',
    text: '#f5f0dc',
    bricks: ['#c0503a', '#d98b3a', '#e0c050', '#6fae4a', '#4aa08a', '#4a78a0', '#8a6aa8', '#c07090'],
    ball: '#fff4d6',
    paddle: '#9bd36a',
  },
  {
    id: 'ocean',
    accent: '#00c2d1',
    accent2: '#ffe066',
    frame: '#0b3554',
    hudBg: 'rgba(4,24,48,0.72)',
    text: '#e8fbff',
    bricks: ['#ff6b6b', '#ffa94d', '#ffe066', '#63e6be', '#4dd4ff', '#4c6ef5', '#9775fa', '#f783ac'],
    ball: '#ffffff',
    paddle: '#00c2d1',
  },
  {
    id: 'contrast',
    accent: '#ffff00',
    accent2: '#00ffff',
    frame: '#000000',
    hudBg: 'rgba(0,0,0,0.92)',
    text: '#ffffff',
    bricks: ['#ff0000', '#ff8800', '#ffff00', '#00ff00', '#00ffff', '#0066ff', '#cc00ff', '#ff00aa'],
    ball: '#ffffff',
    paddle: '#ffff00',
  },
];

export function themeById(id: string): Theme {
  return THEMES.find((t) => t.id === id) ?? THEMES[0];
}

/** The theme with the player's colour overrides applied. */
export function effectiveTheme(s: Settings): Theme {
  const base = themeById(s.theme);
  return { ...base, ball: s.ballColor || base.ball, paddle: s.paddleColor || base.paddle };
}

export function defaultSettings(): Settings {
  return {
    lang: detectLang(),
    view: '2d',
    difficulty: 'normal',
    variant: 'arkanoid',
    hero: 'rocco',
    quality: 'high',
    cutscenes: true,
    demoIdle: true,
    showFps: false,
    reduceMotion: false,
    shake: true,
    colorBlind: false,
    theme: 'neon',
    ballColor: '',
    paddleColor: '',
    heroTint: '',
    master: 0.8,
    music: 0.6,
    sfx: 0.8,
    muted: false,
    paddleSpeed: 1,
    mouse: true,
    keys: structuredClone(DEFAULT_KEYS),
  };
}

const SETTINGS_KEY = 'brickbreaker.settings.v1';
const PROFILE_KEY = 'brickbreaker.profile.v1';

function storage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

/** Load settings, validating every field so a corrupt store cannot break the game. */
export function loadSettings(overrides: Partial<Settings> = {}): Settings {
  const d = defaultSettings();
  let raw: Record<string, unknown> = {};
  try {
    raw = JSON.parse(storage()?.getItem(SETTINGS_KEY) ?? '{}') ?? {};
  } catch {
    raw = {};
  }
  const s: Settings = { ...d, ...overrides };
  const pick = <K extends keyof Settings>(k: K, ok: (v: unknown) => boolean) => {
    if (k in raw && ok(raw[k])) (s as unknown as Record<string, unknown>)[k] = raw[k];
  };
  const isBool = (v: unknown) => typeof v === 'boolean';
  const isNum01 = (v: unknown) => typeof v === 'number' && v >= 0 && v <= 1;
  const isColor = (v: unknown) => typeof v === 'string' && (v === '' || /^#[0-9a-f]{6}$/i.test(v));
  pick('lang', (v) => v === 'en' || v === 'sv');
  pick('view', (v) => v === '2d' || v === '3d');
  pick('difficulty', (v) => DIFFICULTIES.includes(v as Difficulty));
  pick('variant', (v) => VARIANTS.includes(v as Variant));
  pick('hero', (v) => HEROES.includes(v as HeroId));
  pick('quality', (v) => ['low', 'medium', 'high', 'ultra'].includes(v as string));
  for (const k of ['cutscenes', 'demoIdle', 'showFps', 'reduceMotion', 'shake', 'colorBlind', 'muted', 'mouse'] as const) pick(k, isBool);
  pick('theme', (v) => THEMES.some((t) => t.id === v));
  for (const k of ['ballColor', 'paddleColor', 'heroTint'] as const) pick(k, isColor);
  for (const k of ['master', 'music', 'sfx'] as const) pick(k, isNum01);
  pick('paddleSpeed', (v) => typeof v === 'number' && v >= 0.4 && v <= 2);
  const keys = raw.keys as Record<string, unknown> | undefined;
  if (keys && typeof keys === 'object') {
    for (const a of ACTIONS) {
      const k = keys[a];
      if (Array.isArray(k) && k.length === 2 && k.every((x) => typeof x === 'string' && x.length < 32)) s.keys[a] = [k[0], k[1]];
    }
  }
  return s;
}

export function saveSettings(s: Settings) {
  try {
    storage()?.setItem(SETTINGS_KEY, JSON.stringify(s));
  } catch {
    /* storage full or blocked */
  }
}

export function actionForCode(s: Settings, code: string): Action | null {
  for (const a of ACTIONS) if (s.keys[a][0] === code || s.keys[a][1] === code) return a;
  return null;
}

/** Human-readable key name. */
export function keyLabel(code: string): string {
  if (!code) return '—';
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  const map: Record<string, string> = {
    ArrowLeft: '←',
    ArrowRight: '→',
    ArrowUp: '↑',
    ArrowDown: '↓',
    Space: t('key.space'),
    Escape: 'Esc',
    Enter: 'Enter',
    ShiftLeft: 'L-Shift',
    ShiftRight: 'R-Shift',
    ControlLeft: 'L-Ctrl',
    ControlRight: 'R-Ctrl',
  };
  return map[code] ?? code;
}

// ---------------------------------------------------------------- profile

export interface Profile {
  /** highest level reached per variant (unlocks the level picker) */
  reached: Partial<Record<Variant, number>>;
  careerXp: number;
  gamesPlayed: number;
  lastName: string;
  bestScore: number;
}

export function loadProfile(): Profile {
  const d: Profile = { reached: {}, careerXp: 0, gamesPlayed: 0, lastName: '', bestScore: 0 };
  try {
    const raw = JSON.parse(storage()?.getItem(PROFILE_KEY) ?? '{}') ?? {};
    if (raw.reached && typeof raw.reached === 'object') {
      for (const v of VARIANTS) if (typeof raw.reached[v] === 'number') d.reached[v] = Math.max(1, Math.min(999, Math.floor(raw.reached[v])));
    }
    if (typeof raw.careerXp === 'number' && raw.careerXp >= 0) d.careerXp = Math.floor(raw.careerXp);
    if (typeof raw.gamesPlayed === 'number' && raw.gamesPlayed >= 0) d.gamesPlayed = Math.floor(raw.gamesPlayed);
    if (typeof raw.lastName === 'string') d.lastName = raw.lastName.slice(0, 16);
    if (typeof raw.bestScore === 'number' && raw.bestScore >= 0) d.bestScore = Math.floor(raw.bestScore);
  } catch {
    /* corrupt → defaults */
  }
  return d;
}

export function saveProfile(p: Profile) {
  try {
    storage()?.setItem(PROFILE_KEY, JSON.stringify(p));
  } catch {
    /* ignore */
  }
}

export function resetProfile() {
  try {
    storage()?.removeItem(PROFILE_KEY);
  } catch {
    /* ignore */
  }
}
