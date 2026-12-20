// Server API client with a localStorage fallback, so the game also works
// from a plain static host or when the server is unreachable.
import type { Difficulty, HeroId, Lang, Variant, ViewMode } from '../game/types';

export interface ServerConfig {
  defaultLanguage?: Lang;
  defaultDifficulty?: Difficulty;
  defaultVariant?: Variant;
  defaultView?: ViewMode;
  demoIdleSeconds?: number;
  launcherUrl?: string;
  version?: string;
  unlockAllLevels?: boolean;
  maxScores?: number;
}

export interface ScoreEntry {
  name: string;
  score: number;
  level: number;
  variant: Variant;
  difficulty: Difficulty;
  hero: HeroId;
  date: string;
  durationMs?: number;
}

export interface SubmitResult {
  accepted: boolean;
  rank: number;
  entries: ScoreEntry[];
  offline?: boolean;
}

const LOCAL_KEY = 'brickbreaker.localScores.v1';
const TIMEOUT = 5000;

async function getJSON<T>(url: string): Promise<T> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT);
  try {
    const r = await fetch(url, { signal: ctl.signal, headers: { Accept: 'application/json' }, credentials: 'same-origin' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return (await r.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchConfig(): Promise<ServerConfig> {
  try {
    return await getJSON<ServerConfig>('api/config');
  } catch {
    return {};
  }
}

function localAll(): ScoreEntry[] {
  try {
    const v = JSON.parse(localStorage.getItem(LOCAL_KEY) ?? '[]');
    return Array.isArray(v) ? (v as ScoreEntry[]).filter((e) => e && typeof e.score === 'number' && typeof e.name === 'string') : [];
  } catch {
    return [];
  }
}

function localFiltered(variant: string, difficulty: string): ScoreEntry[] {
  return localAll()
    .filter((e) => (variant === 'all' || e.variant === variant) && (difficulty === 'all' || e.difficulty === difficulty))
    .sort((a, b) => b.score - a.score)
    .slice(0, 10);
}

export async function fetchScores(variant = 'all', difficulty = 'all'): Promise<{ entries: ScoreEntry[]; local: boolean }> {
  try {
    const q = new URLSearchParams({ variant, difficulty });
    const r = await getJSON<{ entries: ScoreEntry[] }>(`api/highscores?${q}`);
    return { entries: Array.isArray(r.entries) ? r.entries : [], local: false };
  } catch {
    return { entries: localFiltered(variant, difficulty), local: true };
  }
}

/** Would this score make the top 10 for its table? */
export async function qualifies(score: number, variant: string, difficulty: string): Promise<boolean> {
  if (score <= 0) return false;
  const { entries } = await fetchScores(variant, difficulty);
  return entries.length < 10 || score > entries[entries.length - 1].score;
}

export async function submitScore(e: Omit<ScoreEntry, 'date'> & { bricks: number }): Promise<SubmitResult> {
  const local = () => {
    const all = localAll();
    const entry: ScoreEntry = { ...e, date: new Date().toISOString() };
    all.push(entry);
    all.sort((a, b) => b.score - a.score);
    try {
      localStorage.setItem(LOCAL_KEY, JSON.stringify(all.slice(0, 200)));
    } catch {
      /* ignore */
    }
    const table = localFiltered(e.variant, e.difficulty);
    const rank = table.indexOf(entry) + 1;
    return { accepted: true, rank, entries: table, offline: true };
  };
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), TIMEOUT);
    // The arcade launcher's bridge watches this POST to detect the end of a round.
    const r = await fetch('api/highscores', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(e),
      signal: ctl.signal,
      credentials: 'same-origin',
    });
    clearTimeout(timer);
    if (r.status === 404 || r.status >= 500) return local();
    const res = (await r.json()) as SubmitResult;
    return { accepted: !!res.accepted, rank: res.rank ?? 0, entries: res.entries ?? [] };
  } catch {
    return local();
  }
}
