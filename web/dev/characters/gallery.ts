// Dev harness: ?id=rocco&mode=poses|big|small|portraits|cutscene&t=0.3&cs=intro
import { drawCharacter, drawCharacterEx, drawPortrait, characterHeight, carryHandsY } from '../../src/render/characters';
import type { CharacterId, Pose } from '../../src/game/types';

const q = new URLSearchParams(location.search);
const mode = q.get('mode') ?? 'poses';
const ids = (q.get('id') ?? 'rocco').split(',') as CharacterId[];
const T = parseFloat(q.get('t') ?? '0.3');
const POSES: Pose[] = ['idle', 'walk', 'run', 'cheer', 'sad', 'hit', 'throw', 'taunt', 'talk', 'dance', 'dizzy', 'victory', 'defeat', 'swing', 'fly', 'carry'];
const cv = document.getElementById('c') as HTMLCanvasElement;
const ctx = cv.getContext('2d')!;
const W = parseInt(q.get('w') ?? '1600');
const H = parseInt(q.get('h') ?? '1000');
cv.width = W; cv.height = H;
function bg(): void {
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, '#6a83b8'); g.addColorStop(1, '#c6b4d8');
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
}
async function main(): Promise<void> {
  bg();
  if (mode === 'poses') {
    const id = ids[0];
    const s = parseFloat(q.get('s') ?? '0.8');
    const cols = 6;
    const cw = W / cols;
    const rh = (characterHeight(id) * s) + 70;
    POSES.forEach((p, i) => {
      const x = (i % cols) * cw + cw / 2;
      const y = Math.floor(i / cols) * rh + rh - 20;
      ctx.fillStyle = 'rgba(0,0,0,.6)'; ctx.font = '14px sans-serif'; ctx.fillText(p, x - cw / 2 + 6, y - rh + 40);
      drawCharacter(ctx, id, x, y, { pose: p, t: T + i * 0.37, scale: s, facing: i % 7 === 6 ? -1 : 1, speed: p === 'carry' ? 0.8 : undefined });
      if (p === 'carry') { ctx.fillStyle = '#e44'; ctx.fillRect(x - 50, y + carryHandsY(id as never, s) - 10, 100, 10); }
    });
  } else if (mode === 'big') {
    const p = (q.get('pose') ?? 'idle') as Pose;
    const s = parseFloat(q.get('s') ?? '2.2');
    const ex = { hairball: parseFloat(q.get('hb') ?? '0'), noGlasses: q.get('ng') === '1', noProp: q.get('np') === '1', noCrown: q.get('nc') === '1' };
    ids.forEach((id, i) => drawCharacterEx(ctx, id, (i + 0.5) * W / ids.length, characterHeight(id) === 60 ? H / 2 : H - 40, { pose: p, t: T, scale: s, flash: parseFloat(q.get('flash') ?? '0'), speed: parseFloat(q.get('speed') ?? '0') }, ex));
  } else if (mode === 'small') {
    const s = parseFloat(q.get('s') ?? '0.35');
    ids.forEach((id, j) => POSES.forEach((p, i) => drawCharacter(ctx, id, 40 + i * 95, 110 + j * 120, { pose: p, t: T + i * 0.37, scale: s, speed: 0.6 })));
  } else if (mode === 'portraits') {
    const sz = parseFloat(q.get('size') ?? '220');
    ids.forEach((id, i) => {
      const x = 20 + (i % 6) * (sz + 20) + sz / 2, y = 20 + Math.floor(i / 6) * (sz + 20) + sz / 2;
      ctx.fillStyle = '#20183a'; ctx.fillRect(x - sz / 2, y - sz / 2, sz, sz);
      drawPortrait(ctx, id, x, y, sz, { pose: (q.get('pose') ?? 'talk') as Pose, t: T });
    });
  } else if (mode === 'sweep') {
    // draw every cutscene for every hero/boss; report missing keys, errors and timing
    const { getCutscene } = await import('../../src/render/cutscenes');
    const i18n = await import('../../src/i18n');
    const ids = ['intro', 'bossIntro', 'bossDefeat', 'victory', 'gameOver', 'levelClear', 'heroSelect'] as const;
    const missing = new Set<string>();
    let n = 0;
    for (const lang of ['en', 'sv'] as const) for (const hero of ['rocco', 'pip', 'hedda', 'olle'] as const) for (const boss of ['bruno', 'purrsula', 'hootsworth', 'kongo'] as const) for (const id of ids) {
      const cs = getCutscene(id);
      const cc = { hero, boss, level: 3, score: 999, reduceMotion: n % 3 === 0, quality: 'high' as const, t: (k: string, p?: Record<string, string | number>) => { if (!i18n.has(k, lang)) missing.add(lang + ':' + k); return i18n.t(k, p, lang); } };
      for (const s of cs.subtitles(cc)) cc.t(s.key);
      if (lang === 'en' && (hero === 'rocco' || id === 'bossIntro' || id === 'bossDefeat')) for (const tt of [0.3, cs.duration * 0.5, cs.duration * 0.9]) { cs.draw(ctx, W, H, tt, cc); n++; }
      else cs.subtitles(cc).forEach((s) => cc.t(s.key));
    }
    const timing: string[] = [];
    for (const id of ids) {
      const cs = getCutscene(id);
      const cc = { hero: 'olle' as const, boss: 'kongo' as const, level: 3, score: 999, reduceMotion: false, quality: (q.get('quality') ?? 'high') as 'high', t: (k: string, p?: Record<string, string | number>) => i18n.t(k, p, 'en') };
      cs.draw(ctx, W, H, 1, cc);
      const a = performance.now();
      for (let i = 0; i < 20; i++) { cs.draw(ctx, W, H, (i / 20) * cs.duration, cc); ctx.getImageData(0, 0, 1, 1); }
      timing.push(id + ' ' + ((performance.now() - a) / 20).toFixed(1) + 'ms');
    }
    const bg = await import('../../src/render/backgrounds');
    for (const sc of ['arcade', 'jungle'] as const) {
      bg.drawBackground(ctx, sc, Math.round(W * 1.08), Math.round(H * 1.04), 0, { quality: 'high', reduceMotion: false });
      const a = performance.now();
      for (let i = 0; i < 20; i++) bg.drawBackground(ctx, sc, Math.round(W * 1.08), Math.round(H * 1.04), i * 0.1, { quality: 'high', reduceMotion: false, energy: 0.5 }); ctx.getImageData(0, 0, 1, 1);
      timing.push('bg-' + sc + ' ' + ((performance.now() - a) / 20).toFixed(1) + 'ms');
    }
    const { drawCharacter } = await import('../../src/render/characters');
    {
      const a = performance.now();
      for (let i = 0; i < 20; i++) for (const id of ['rocco', 'pip', 'hedda', 'olle', 'bruno', 'purrsula', 'hootsworth', 'kongo'] as const) { drawCharacter(ctx, id, 300, 600, { pose: 'dance', t: i * 0.1, scale: 1.1 }); ctx.getImageData(0, 0, 1, 1); }
      timing.push('8 chars@1.1 ' + ((performance.now() - a) / 20).toFixed(1) + 'ms');
    }
    const { drawCharacterEx } = await import('../../src/render/characters');
    for (const ml of [1, 0]) {
      const a = performance.now();
      for (let i = 0; i < 20; i++) for (const id of ['rocco', 'pip', 'hedda', 'olle', 'bruno', 'purrsula', 'hootsworth', 'kongo'] as const) { drawCharacterEx(ctx, id, 300, 600, { pose: 'dance', t: i * 0.1, scale: 1.1 }, { maxLod: ml }); ctx.getImageData(0, 0, 1, 1); }
      timing.push('8 chars lod' + ml + ' ' + ((performance.now() - a) / 20).toFixed(1) + 'ms');
    }
    (window as any).__err = missing.size ? 'MISSING ' + [...missing].join(',') : '';
    console.log('frames ' + n + ' | ' + timing.join(', '));
  } else if (mode === 'cutscene') {
    const { getCutscene } = await import('../../src/render/cutscenes');
    const i18n = await import('../../src/i18n');
    const lang = (q.get('lang') ?? 'en') as 'en' | 'sv';
    const cs = getCutscene((q.get('cs') ?? 'intro') as never);
    const cc = { hero: (q.get('hero') ?? 'rocco') as never, boss: (q.get('boss') ?? 'bruno') as never, level: 10, score: 123450, reduceMotion: false, quality: 'high' as const,
      t: (k: string, p?: Record<string, string | number>) => i18n.t(k, p, lang) };
    if (q.get('reduce') === '1') (cc as { reduceMotion: boolean }).reduceMotion = true;
    const play = q.get('play') === '1';
    if (play) { const t0 = performance.now(); const f = () => { cs.draw(ctx, W, H, ((performance.now() - t0) / 1000) % cs.duration, cc); requestAnimationFrame(f); }; f(); }
    else cs.draw(ctx, W, H, T, cc);
  }
  (window as any).__done = true;
}
main().catch((e) => { (window as any).__err = String(e && e.stack || e); (window as any).__done = true; });
