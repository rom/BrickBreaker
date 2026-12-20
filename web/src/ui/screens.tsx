// Title, new-game setup, HUD and the in-game panels (pause, level clear,
// game over / victory with top-10 name entry).
import { useEffect, useRef, useState } from 'preact/hooks';
import { levelDef } from '../game/levels';
import { LEVEL_COUNT, isBossLevel } from '../game/rules';
import type { Settings } from '../game/settings';
import { keyLabel } from '../game/settings';
import type { Difficulty, GameState, HeroId, Lang, Variant, ViewMode } from '../game/types';
import { DIFFICULTIES, HEROES, VARIANTS } from '../game/types';
import { fmtNumber, t } from '../i18n';
import { computeLayout } from '../render/layout';
import { drawPortrait } from '../render/characters';
import { getCutscene } from '../render/cutscenes';
import { ArtCanvas, LangFlags, Panel, useMenuNav } from './common';

// ------------------------------------------------------------------ title
export function TitleScreen(props: {
  lang: Lang;
  onLang: (l: Lang) => void;
  onPlay: () => void;
  onDemo: () => void;
  onScores: () => void;
  onSettings: () => void;
  onHelp: () => void;
  onQuit?: () => void;
  onFullscreen: () => void;
  careerXp: number;
  version: string;
  hero: HeroId;
  settings: Settings;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useMenuNav(ref);
  const cs = getCutscene('heroSelect');
  return (
    <>
      <ArtCanvas
        maxDpr={props.settings.quality === 'low' ? 1 : 2}
        draw={(ctx, w, h, time) => cs.draw(ctx, w, h, time % cs.duration, { hero: props.hero, level: 1, score: 0, t, reduceMotion: props.settings.reduceMotion, quality: props.settings.quality })}
      />
      <div class="title-screen" ref={ref}>
        <div class="logo">
          BRICK
          <br />
          BREAKER
          <small>{t('app.tagline')}</small>
        </div>
        <div class="menu">
          <button class="btn gold" onClick={props.onPlay}>
            ▶ {t('menu.play')}
          </button>
          <button class="btn secondary" onClick={props.onScores}>
            🏆 {t('menu.highscores')}
          </button>
          <div class="row center" style={{ flexWrap: 'nowrap' }}>
            <button class="btn secondary small" style={{ flex: 1 }} onClick={props.onSettings}>
              ⚙ {t('menu.settings')}
            </button>
            <button class="btn secondary small" style={{ flex: 1 }} onClick={props.onHelp}>
              ? {t('menu.help')}
            </button>
          </div>
          <button class="btn ghost small" onClick={props.onDemo}>
            🎬 {t('menu.demo')}
          </button>
          {props.onQuit && (
            <button class="btn ghost small" onClick={props.onQuit}>
              ⏏ {t('menu.quitArcade')}
            </button>
          )}
        </div>
        <div class="footer-note">
          <div class="attract">{t('menu.attract')}</div>
          {props.careerXp > 0 && <div>{t('menu.lifetime', { xp: fmtNumber(props.careerXp) })}</div>}
          <div>{t('app.version', { v: props.version })}</div>
        </div>
      </div>
      <div class="topbar">
        <LangFlags lang={props.lang} onLang={props.onLang} />
        <button class="btn icon ghost" title={t('menu.fullscreen')} aria-label={t('menu.fullscreen')} onClick={props.onFullscreen}>
          ⛶
        </button>
      </div>
    </>
  );
}

// ------------------------------------------------------------------ setup
export interface SetupChoice {
  hero: HeroId;
  variant: Variant;
  difficulty: Difficulty;
  level: number;
  view: ViewMode;
}

export function SetupScreen(props: { initial: SetupChoice; maxLevel: number; onStart: (c: SetupChoice) => void; onBack: () => void; settings: Settings }) {
  const [c, setC] = useState<SetupChoice>(props.initial);
  const set = (p: Partial<SetupChoice>) => setC({ ...c, ...p });
  const maxLevel = c.variant === 'survival' ? 1 : Math.max(1, Math.min(LEVEL_COUNT, props.maxLevel));
  const level = Math.min(c.level, maxLevel);
  const def = levelDef(level);
  return (
    <Panel title={t('setup.title')} onClose={props.onBack}>
      <div class="scroll setup-grid">
        <div>
          <h3>{t('setup.hero')}</h3>
          <div class="cards">
            {HEROES.map((h) => (
              <button class={`card hero-card ${c.hero === h ? 'on' : ''}`} onClick={() => set({ hero: h })} aria-pressed={c.hero === h}>
                <div class="portrait">
                  <ArtCanvas
                    maxDpr={1.5}
                    draw={(ctx, w, hh, time) => drawPortrait(ctx, h, w / 2, hh / 2, Math.min(w, hh), { pose: c.hero === h ? 'cheer' : 'idle', t: time + HEROES.indexOf(h), tint: props.settings.heroTint || undefined })}
                  />
                </div>
                <b>{t(`hero.${h}`)}</b>
                <small>{t(`hero.${h}.desc`)}</small>
              </button>
            ))}
          </div>
        </div>
        <div>
          <h3>{t('setup.variant')}</h3>
          <div class="cards">
            {VARIANTS.map((v) => (
              <button class={`card ${c.variant === v ? 'on' : ''}`} onClick={() => set({ variant: v })} aria-pressed={c.variant === v}>
                <b>{t(`variant.${v}`)}</b>
                <small>{t(`variant.${v}.desc`)}</small>
              </button>
            ))}
          </div>
        </div>
        <div>
          <h3>{t('setup.difficulty')}</h3>
          <div class="row">
            {DIFFICULTIES.map((d) => (
              <button class={`chip ${c.difficulty === d ? 'on' : ''}`} onClick={() => set({ difficulty: d })} aria-pressed={c.difficulty === d}>
                {t(`difficulty.${d}`)}
              </button>
            ))}
          </div>
          <p>
            <small>{t(`difficulty.${c.difficulty}.desc`)}</small>
          </p>
        </div>
        {c.variant !== 'survival' && (
          <div>
            <h3>{t('setup.level')}</h3>
            <div class="level-pick">
              <button class="chip" onClick={() => set({ level: Math.max(1, level - 1) })} aria-label="-">
                −
              </button>
              <input type="range" min={1} max={maxLevel} value={level} onInput={(e) => set({ level: Number((e.target as HTMLInputElement).value) })} disabled={maxLevel <= 1} />
              <button class="chip" onClick={() => set({ level: Math.min(maxLevel, level + 1) })} aria-label="+">
                +
              </button>
            </div>
            <p>
              <b>
                {level}. {t(def.name)}
              </b>{' '}
              <span class="badge">{t(`scene.${def.scene}`)}</span> {isBossLevel(level) && <span class="badge boss">{t(`boss.${def.boss}.name`)}</span>}
              {maxLevel < LEVEL_COUNT && (
                <>
                  {' '}
                  <small>({t('setup.levelLocked')})</small>
                </>
              )}
            </p>
          </div>
        )}
        <div class="row">
          <h3 style={{ margin: 0 }}>{t('setup.view')}</h3>
          <button class={`chip ${c.view === '2d' ? 'on' : ''}`} onClick={() => set({ view: '2d' })}>
            {t('menu.view2d')}
          </button>
          <button class={`chip ${c.view === '3d' ? 'on' : ''}`} onClick={() => set({ view: '3d' })}>
            {t('menu.view3d')}
          </button>
          <span class="spacer" />
          <button class="btn gold" onClick={() => props.onStart({ ...c, level })}>
            {t('menu.start')}
          </button>
        </div>
      </div>
    </Panel>
  );
}

// ------------------------------------------------------------------ HUD
export function Hud(props: { s: GameState; fps: number; settings: Settings; best: number; onPause: () => void; nowPlaying: string | null; exitHint: boolean }) {
  const { s } = props;
  const [vw, setVw] = useState({ w: window.innerWidth, h: window.innerHeight });
  useEffect(() => {
    const on = () => setVw({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  const L = computeLayout(vw.w, vw.h);
  const hearts = s.rules.livesLost ? (s.lives > 6 ? `♥ ×${s.lives}` : '♥'.repeat(Math.max(0, s.lives))) : '∞';
  const nextRankXp = [0, 500, 1500, 3500, 7000, 12000, 20000, 32000, 50000, 75000, 110000, 160000];
  const cur = nextRankXp[s.stats.rank] ?? 0;
  const nxt = nextRankXp[s.stats.rank + 1] ?? cur + 1;
  const rankPct = Math.min(100, ((s.stats.xp - cur) / (nxt - cur)) * 100);
  const items = [
    <div class="hud-item">
      <span class="hud-label">{t('hud.score')}</span>
      <span class="hud-value">{fmtNumber(s.score)}</span>
    </div>,
    <div class="hud-item">
      <span class="hud-label">{t('hud.lives')}</span>
      <span class="hearts">{hearts}</span>
    </div>,
    <div class="hud-item">
      <span class="hud-label">{s.rules.endless ? t('level.endless', { n: s.level }) : t('hud.levelN', { n: s.level })}</span>
      <span class="hud-value small">{s.rules.endless ? t(`scene.${s.scene}`) : t(s.levelDef.name)}</span>
    </div>,
  ];
  if (s.rules.timeLimit) {
    items.push(
      <div class="hud-item">
        <span class="hud-label">{t('hud.time')}</span>
        <span class="hud-value" style={{ color: s.timeLeft < 10 ? '#ff4d6d' : undefined }}>
          {Math.max(0, Math.ceil(s.timeLeft))}
        </span>
      </div>,
    );
  }
  const statItems = [
    <div class="hud-item">
      <span class="hud-label">{t('hud.rank')}</span>
      <span class="hud-value small">{t(`rank.${s.stats.rank}`)}</span>
      <div class="statbar">
        <i style={{ width: `${rankPct}%` }} />
      </div>
    </div>,
    <div class="hud-item">
      <span class="hud-label">
        {t('hud.xp')} · {t('hud.stamina')} · {t('hud.strength')}
      </span>
      <span class="hud-value small">
        {fmtNumber(s.stats.xp)} · {s.stats.stamina} · {s.stats.strength}
      </span>
    </div>,
    <div class="hud-item">
      <span class="hud-label">{t('hud.best')}</span>
      <span class="hud-value small">{fmtNumber(Math.max(props.best, s.score))}</span>
    </div>,
  ];
  const annTop = L.oy + L.field.h * 0.4;
  const pauseSize = Math.max(40, Math.min(90, vw.h * 0.06));
  return (
    <div class="hud">
      {L.landscape && L.left.w > 120 ? (
        <>
          <div class="hud-box" style={{ left: `${L.left.x}px`, top: `${L.left.y}px`, width: `${L.left.w}px` }}>
            {items}
          </div>
          <div class="hud-box" style={{ left: `${L.right.x}px`, top: `${L.right.y}px`, width: `${Math.max(0, L.right.w - pauseSize - 10)}px` }}>
            {statItems}
          </div>
        </>
      ) : (
        <div class="hud-box portrait" style={{ left: `${L.top.x}px`, top: `${L.top.y}px`, width: `${L.top.w - pauseSize - 8}px`, height: `${L.top.h}px` }}>
          {items.slice(0, 3)}
        </div>
      )}
      {!s.demo && (
        <button class="btn icon ghost pause-btn" style={{ right: `${8}px`, top: `${8}px`, width: `${pauseSize}px`, height: `${pauseSize}px` }} aria-label={t('action.pause')} onClick={props.onPause}>
          ⏸
        </button>
      )}
      <div class="announce-wrap" style={{ top: `${annTop}px` }}>
        {s.announcements.map((a) => (
          <div key={a.id} class={`announce ${a.style}`} style={{ animationDuration: `${a.dur}s` }}>
            {t(a.key, a.params)}
          </div>
        ))}
      </div>
      {s.phase === 'ready' && !s.demo && (
        <div class="hint" style={{ top: `${L.oy + L.field.h * 0.7}px` }}>
          {t('hud.launch', { key: keyLabel(props.settings.keys.launch[0]) })}
        </div>
      )}
      {s.demo && (
        <div class="demo-banner">
          {t('hud.demo')}
          <small>{t('hud.demoHint')}</small>
        </div>
      )}
      {props.nowPlaying && <div class="toast" key={props.nowPlaying}>{t('hud.nowPlaying', { title: props.nowPlaying })}</div>}
      {props.exitHint && <div class="exit-hint">{t('arcade.holdEsc')}</div>}
      {props.settings.showFps && <div class="fps">{t('hud.fps', { n: props.fps })}</div>}
    </div>
  );
}

// ------------------------------------------------------------------ in-game panels
export function PausePanel(props: { onResume: () => void; onRestart: () => void; onSettings: () => void; onHelp: () => void; onMenu: () => void; onQuit?: () => void; view: ViewMode; onView: () => void }) {
  return (
    <Panel title={t('hud.paused')} narrow onClose={props.onResume}>
      <div class="menu" style={{ alignSelf: 'stretch', margin: 0 }}>
        <button class="btn gold" onClick={props.onResume}>
          ▶ {t('menu.resume')}
        </button>
        <button class="btn secondary small" onClick={props.onView}>
          {props.view === '2d' ? t('menu.view3d') : t('menu.view2d')}
        </button>
        <button class="btn secondary small" onClick={props.onRestart}>
          ↺ {t('menu.restart')}
        </button>
        <div class="row" style={{ flexWrap: 'nowrap' }}>
          <button class="btn secondary small" style={{ flex: 1 }} onClick={props.onSettings}>
            ⚙ {t('menu.settings')}
          </button>
          <button class="btn secondary small" style={{ flex: 1 }} onClick={props.onHelp}>
            ? {t('menu.help')}
          </button>
        </div>
        <button class="btn ghost small" onClick={props.onMenu}>
          ⌂ {t('menu.mainMenu')}
        </button>
        {props.onQuit && (
          <button class="btn ghost small" onClick={props.onQuit}>
            ⏏ {t('menu.quitArcade')}
          </button>
        )}
      </div>
    </Panel>
  );
}

export function LevelClearPanel(props: { s: GameState; boss: boolean; onContinue: () => void }) {
  const g = props.s.gained;
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <Panel title={props.boss ? t('result.bossDown') : t('result.levelClear')} narrow>
      <p style={{ textAlign: 'center' }}>
        {t('result.score', { n: fmtNumber(props.s.score) })} · {t('result.time', { s: Math.round(props.s.elapsed) })}
      </p>
      {g && (
        <>
          <p style={{ textAlign: 'center' }}>{t('result.gained')}</p>
          <div class="result-stats">
            <div>
              <b>{t('result.xp', { n: g.xp })}</b>
              {t('hud.xp')}
            </div>
            <div>
              <b>+{g.stamina}</b>
              {t('hud.stamina')}
            </div>
            <div>
              <b>+{g.strength}</b>
              {t('hud.strength')}
            </div>
          </div>
          <p style={{ textAlign: 'center' }}>
            {t('hud.rank')}: <b>{t(`rank.${props.s.stats.rank}`)}</b>
          </p>
        </>
      )}
      <div class="row center">
        <button class="btn gold" ref={ref} onClick={props.onContinue}>
          {t('menu.next')} ▶
        </button>
      </div>
    </Panel>
  );
}

export function EndPanel(props: {
  victory: boolean;
  s: GameState;
  qualifies: boolean | null;
  defaultName: string;
  onSubmit: (name: string) => Promise<string>;
  onMenu: () => void;
  onAgain: () => void;
}) {
  const [name, setName] = useState(props.defaultName);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (props.qualifies) inputRef.current?.focus();
  }, [props.qualifies]);
  const submit = async () => {
    const n = name.trim();
    if (!n || busy) return;
    setBusy(true);
    setMsg(await props.onSubmit(n));
  };
  return (
    <Panel title={props.victory ? t('result.victory') : t('result.gameOver')} narrow>
      {props.victory && <p style={{ textAlign: 'center' }}>{t('result.victoryText')}</p>}
      <p style={{ textAlign: 'center', fontSize: '1.4em' }}>
        <b>{fmtNumber(props.s.score)}</b>
      </p>
      <p style={{ textAlign: 'center' }}>
        {t('result.reached', { n: props.s.level })} · {t(`rank.${props.s.stats.rank}`)}
      </p>
      {props.qualifies && !msg && (
        <>
          <p style={{ textAlign: 'center', color: 'var(--gold)' }}>{t('result.newHigh')}</p>
          <input
            ref={inputRef}
            class="name-input"
            maxLength={16}
            value={name}
            placeholder={t('result.enterName')}
            aria-label={t('result.enterName')}
            onInput={(e) => setName((e.target as HTMLInputElement).value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Enter') void submit();
            }}
          />
          <div class="row center" style={{ marginTop: '1em' }}>
            <button class="btn gold" onClick={() => void submit()} disabled={busy || !name.trim()}>
              {t('result.submit')}
            </button>
          </div>
        </>
      )}
      {props.qualifies === false && <p style={{ textAlign: 'center' }}>{t('result.notTop')}</p>}
      {msg && <p style={{ textAlign: 'center', color: 'var(--ok)' }}>{msg}</p>}
      <div class="row center" style={{ marginTop: '1em' }}>
        <button class="btn secondary small" onClick={props.onAgain}>
          ↺ {t('menu.play')}
        </button>
        <button class="btn ghost small" onClick={props.onMenu}>
          ⌂ {t('menu.mainMenu')}
        </button>
      </div>
    </Panel>
  );
}

/** Full-screen film sequence with a skip button. */
export function CutscenePlayer(props: { id: Parameters<typeof getCutscene>[0]; hero: HeroId; boss?: import('../game/types').BossId; level: number; score: number; settings: Settings; onDone: () => void }) {
  const cs = getCutscene(props.id);
  const done = useRef(false);
  const finish = () => {
    if (done.current) return;
    done.current = true;
    props.onDone();
  };
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (['Space', 'Enter', 'Escape', 'KeyS'].includes(e.code)) {
        e.preventDefault();
        finish();
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  useMenuNav(ref);
  return (
    <div class="cutscene" ref={ref} onPointerDown={(e) => e.stopPropagation()}>
      <ArtCanvas
        maxDpr={props.settings.quality === 'low' ? 1 : 2}
        draw={(ctx, w, h, time) => {
          if (time >= cs.duration) {
            finish();
            return;
          }
          cs.draw(ctx, w, h, time, { hero: props.hero, boss: props.boss, level: props.level, score: props.score, t, reduceMotion: props.settings.reduceMotion, quality: props.settings.quality });
        }}
      />
      <button class="btn ghost small skip" onClick={finish}>
        {t('menu.skip')}
      </button>
    </div>
  );
}
