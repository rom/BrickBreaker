// Tiny i18n layer: flat key -> string tables, {param} interpolation,
// English fallback, and extra tables merged in from feature modules
// (cut-scene subtitles, song titles) that export { en, sv } objects.
import type { Lang } from '../game/types';
import { en } from './en';
import { sv } from './sv';

type Table = Record<string, string>;

const tables: Record<Lang, Table> = { en: { ...en }, sv: { ...sv } };

// Feature string tables (each exports an object { en: {...}, sv: {...} }).
const extra = import.meta.glob(['./cutscenes.ts', './music.ts'], { eager: true }) as Record<string, Record<string, unknown>>;
for (const mod of Object.values(extra)) {
  for (const value of Object.values(mod)) {
    const v = value as Partial<Record<Lang, Table>>;
    if (v && typeof v === 'object' && v.en && v.sv) {
      Object.assign(tables.en, v.en);
      Object.assign(tables.sv, v.sv);
    }
  }
}

export const LANGS: { id: Lang; name: string }[] = [
  { id: 'en', name: 'English' },
  { id: 'sv', name: 'Svenska' },
];

let current: Lang = 'en';
const listeners = new Set<() => void>();

export function setLang(l: Lang) {
  if (l !== 'en' && l !== 'sv') return;
  current = l;
  document.documentElement.lang = l;
  listeners.forEach((fn) => fn());
}
export function getLang(): Lang {
  return current;
}
export function onLangChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** The browser's first preferred language that the game has, if any. */
export function browserLang(): Lang | undefined {
  const langs = typeof navigator !== 'undefined' ? navigator.languages ?? [navigator.language] : [];
  return langs.map((l) => String(l).slice(0, 2).toLowerCase()).find((l): l is Lang => l === 'en' || l === 'sv');
}

/** Pick a language from the browser, else English. */
export function detectLang(): Lang {
  return browserLang() ?? 'en';
}

export function has(key: string, lang: Lang = current): boolean {
  return key in tables[lang] || key in tables.en;
}

export function t(key: string, params?: Record<string, string | number>, lang: Lang = current): string {
  let s = tables[lang][key] ?? tables.en[key] ?? key;
  if (params) {
    s = s.replace(/\{(\w+)\}/g, (m, k: string) => {
      if (!(k in params)) return m;
      const v = params[k];
      // parameters may themselves be translation keys (e.g. rank.3)
      return typeof v === 'string' && (tables[lang][v] ?? tables.en[v]) ? (tables[lang][v] ?? tables.en[v]) : String(v);
    });
  }
  return s;
}

/** For tests: all keys of a language table. */
export function keys(lang: Lang): string[] {
  return Object.keys(tables[lang]);
}

export function fmtNumber(n: number): string {
  return Math.round(n).toLocaleString(current === 'sv' ? 'sv-SE' : 'en-US');
}
