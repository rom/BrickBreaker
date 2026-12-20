import { describe, expect, it } from 'vitest';
import { LEVEL_COUNT } from '../../game/rules';
import { ACTIONS, THEMES } from '../../game/settings';
import { BOSSES, DIFFICULTIES, HEROES, POWERUPS, SCENES, VARIANTS } from '../../game/types';
import { en } from '../en';
import { sv } from '../sv';
import { keys, t } from '../index';

describe('i18n', () => {
  it('English and Swedish have exactly the same keys', () => {
    const a = Object.keys(en).sort();
    const b = Object.keys(sv).sort();
    expect(a.filter((k) => !b.includes(k))).toEqual([]);
    expect(b.filter((k) => !a.includes(k))).toEqual([]);
    expect(keys('en').filter((k) => !keys('sv').includes(k))).toEqual([]);
  });
  it('placeholders match between languages', () => {
    const ph = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join(',');
    for (const k of Object.keys(en)) expect(ph(sv[k]), k).toBe(ph(en[k]));
  });
  it('every game concept has a name in both languages', () => {
    const need = [
      ...VARIANTS.flatMap((v) => [`variant.${v}`, `variant.${v}.desc`]),
      ...DIFFICULTIES.flatMap((d) => [`difficulty.${d}`, `difficulty.${d}.desc`]),
      ...HEROES.flatMap((h) => [`hero.${h}`, `hero.${h}.desc`]),
      ...BOSSES.flatMap((b) => [`boss.${b}.name`, `boss.${b}.title`, `boss.${b}.defeat`, `boss.${b}.enrage`]),
      ...SCENES.map((s) => `scene.${s}`),
      ...POWERUPS.flatMap((p) => [`power.${p}`, `power.${p}.desc`]),
      ...ACTIONS.map((a) => `action.${a}`),
      ...THEMES.map((th) => `theme.${th.id}`),
      ...Array.from({ length: LEVEL_COUNT }, (_, i) => `level.${i + 1}`),
      ...Array.from({ length: 12 }, (_, i) => `rank.${i}`),
    ];
    for (const k of need) {
      expect(en[k], k).toBeTruthy();
      expect(sv[k], k).toBeTruthy();
    }
  });
  it('interpolates parameters and nested keys', () => {
    expect(t('hud.levelN', { n: 7 }, 'en')).toBe('Level 7');
    expect(t('hud.levelN', { n: 7 }, 'sv')).toBe('Nivå 7');
    expect(t('hud.rankUp', { rank: 'rank.1' }, 'sv')).toBe('Ny rang: Paddelvalp!');
    expect(t('no.such.key')).toBe('no.such.key');
  });
});
