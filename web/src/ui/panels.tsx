// Top-10 list, settings and the built-in online help.
import { useEffect, useState } from 'preact/hooks';
import { BAD_CAPSULES, CAPSULE_COLOR, CAPSULE_LETTER } from '../game/capsules';
import { DIFFICULTY } from '../game/rules';
import type { Action, Settings } from '../game/settings';
import { ACTIONS, DEFAULT_KEYS, THEMES, keyLabel } from '../game/settings';
import type { BrickKind, Lang } from '../game/types';
import { DIFFICULTIES, POWERUPS, VARIANTS } from '../game/types';
import { fmtNumber, getLang, t } from '../i18n';
import type { ScoreEntry } from '../net/api';
import { fetchScores } from '../net/api';
import { framed } from '../net/arcade';
import { LangFlags, Panel } from './common';

// ------------------------------------------------------------------ top 10
export function ScoresPanel(props: { onClose: () => void; highlight?: { name: string; score: number } | null; initialVariant?: string; initialDifficulty?: string }) {
  const [variant, setVariant] = useState(props.initialVariant ?? 'all');
  const [difficulty, setDifficulty] = useState(props.initialDifficulty ?? 'all');
  const [data, setData] = useState<{ entries: ScoreEntry[]; local: boolean } | null>(null);
  useEffect(() => {
    let live = true;
    setData(null);
    void fetchScores(variant, difficulty).then((d) => live && setData(d));
    return () => {
      live = false;
    };
  }, [variant, difficulty]);
  const dateFmt = new Intl.DateTimeFormat(getLang() === 'sv' ? 'sv-SE' : 'en-GB', { dateStyle: 'medium' });
  return (
    <Panel title={t('scores.title')} onClose={props.onClose}>
      <div class="tabs">
        <button class={`chip ${variant === 'all' ? 'on' : ''}`} onClick={() => setVariant('all')}>
          {t('scores.all')}
        </button>
        {VARIANTS.map((v) => (
          <button class={`chip ${variant === v ? 'on' : ''}`} onClick={() => setVariant(v)}>
            {t(`variant.${v}`)}
          </button>
        ))}
      </div>
      <div class="tabs">
        <button class={`chip ${difficulty === 'all' ? 'on' : ''}`} onClick={() => setDifficulty('all')}>
          {t('scores.all')}
        </button>
        {DIFFICULTIES.map((d) => (
          <button class={`chip ${difficulty === d ? 'on' : ''}`} onClick={() => setDifficulty(d)}>
            {t(`difficulty.${d}`)}
          </button>
        ))}
      </div>
      <div class="scroll">
        {!data && <p style={{ textAlign: 'center' }}>{t('scores.loading')}</p>}
        {data && data.entries.length === 0 && <p style={{ textAlign: 'center' }}>{t('scores.empty')}</p>}
        {data && data.entries.length > 0 && (
          <table class="scores">
            <thead>
              <tr>
                <th>{t('scores.rank')}</th>
                <th>{t('scores.name')}</th>
                <th style={{ textAlign: 'right' }}>{t('scores.score')}</th>
                <th style={{ textAlign: 'right' }}>{t('scores.level')}</th>
                <th>{t('scores.variant')}</th>
                <th>{t('scores.difficulty')}</th>
                <th>{t('scores.date')}</th>
              </tr>
            </thead>
            <tbody>
              {data.entries.map((e, i) => (
                <tr class={props.highlight && props.highlight.name === e.name && props.highlight.score === e.score ? 'me' : ''}>
                  <td>{i + 1}</td>
                  <td>{e.name}</td>
                  <td class="num">{fmtNumber(e.score)}</td>
                  <td class="num">{e.level}</td>
                  <td>{t(`variant.${e.variant}`)}</td>
                  <td>{t(`difficulty.${e.difficulty}`)}</td>
                  <td>{e.date ? dateFmt.format(new Date(e.date)) : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {data?.local && <p style={{ textAlign: 'center' }}>{t('scores.local')}</p>}
      </div>
    </Panel>
  );
}

// ------------------------------------------------------------------ settings
type Tab = 'general' | 'controls' | 'look' | 'sound';

export function SettingsPanel(props: { settings: Settings; onChange: (s: Settings) => void; onClose: () => void; onResetProgress: () => void; onResetAll: () => void }) {
  const [tab, setTab] = useState<Tab>('general');
  const [listening, setListening] = useState<{ a: Action; i: 0 | 1 } | null>(null);
  const s = props.settings;
  const set = (p: Partial<Settings>) => props.onChange({ ...s, ...p });
  useEffect(() => {
    if (!listening) return;
    const key = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.code !== 'Escape') {
        const keys = structuredClone(s.keys);
        // a key can only do one thing: remove it elsewhere
        for (const a of ACTIONS) for (const i of [0, 1] as const) if (keys[a][i] === e.code) keys[a][i] = '';
        keys[listening.a][listening.i] = e.code;
        set({ keys });
      }
      setListening(null);
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [listening, s]);
  const toggle = (k: keyof Settings) => <input type="checkbox" class="switch" checked={!!s[k]} onChange={(e) => set({ [k]: (e.target as HTMLInputElement).checked } as Partial<Settings>)} />;
  const range = (k: 'master' | 'music' | 'sfx' | 'paddleSpeed', min = 0, max = 1, step = 0.05) => (
    <input type="range" min={min} max={max} step={step} value={s[k]} onInput={(e) => set({ [k]: Number((e.target as HTMLInputElement).value) } as Partial<Settings>)} />
  );
  return (
    <Panel title={t('settings.title')} onClose={listening ? undefined : props.onClose}>
      <div class="tabs">
        {(['general', 'controls', 'look', 'sound'] as Tab[]).map((x) => (
          <button class={`chip ${tab === x ? 'on' : ''}`} onClick={() => setTab(x)}>
            {t(`settings.tab.${x}`)}
          </button>
        ))}
      </div>
      <div class="scroll">
        {tab === 'general' && (
          <div class="settings-grid">
            <label>{t('settings.language')}</label>
            <div class="row">
              <LangFlags lang={s.lang} onLang={(l: Lang) => set({ lang: l })} />
            </div>
            <label>{t('settings.difficulty')}</label>
            <select value={s.difficulty} onChange={(e) => set({ difficulty: (e.target as HTMLSelectElement).value as Settings['difficulty'] })}>
              {DIFFICULTIES.map((d) => (
                <option value={d}>{t(`difficulty.${d}`)}</option>
              ))}
            </select>
            <label>{t('settings.variant')}</label>
            <select value={s.variant} onChange={(e) => set({ variant: (e.target as HTMLSelectElement).value as Settings['variant'] })}>
              {VARIANTS.map((v) => (
                <option value={v}>{t(`variant.${v}`)}</option>
              ))}
            </select>
            <label>{t('settings.view')}</label>
            <div class="row">
              <button class={`chip ${s.view === '2d' ? 'on' : ''}`} onClick={() => set({ view: '2d' })}>
                2D
              </button>
              <button class={`chip ${s.view === '3d' ? 'on' : ''}`} onClick={() => set({ view: '3d' })}>
                3D
              </button>
            </div>
            <label>{t('settings.cutscenes')}</label>
            {toggle('cutscenes')}
            <label>{t('settings.demoIdle')}</label>
            {toggle('demoIdle')}
            <label>{t('settings.showFps')}</label>
            {toggle('showFps')}
            <span />
            <div class="row">
              <button class="btn ghost small" onClick={() => confirm(t('settings.resetConfirm')) && props.onResetProgress()}>
                {t('settings.resetProgress')}
              </button>
              <button class="btn ghost small" onClick={() => confirm(t('settings.resetConfirm')) && props.onResetAll()}>
                {t('settings.resetAll')}
              </button>
            </div>
          </div>
        )}
        {tab === 'controls' && (
          <div class="settings-grid">
            {ACTIONS.map((a) => (
              <>
                <label>{t(`action.${a}`)}</label>
                <div class="row">
                  {([0, 1] as const).map((i) => (
                    <button class={`chip keycap ${listening?.a === a && listening.i === i ? 'listening' : ''}`} onClick={() => setListening({ a, i })}>
                      {listening?.a === a && listening.i === i ? '…' : keyLabel(s.keys[a][i])}
                    </button>
                  ))}
                </div>
              </>
            ))}
            {listening && (
              <>
                <span />
                <p>{t('settings.pressKey')}</p>
              </>
            )}
            <label>{t('settings.paddleSpeed')}</label>
            {range('paddleSpeed', 0.4, 2, 0.05)}
            <label>{t('settings.mouse')}</label>
            {toggle('mouse')}
            <span />
            <div>
              <button class="btn ghost small" onClick={() => set({ keys: structuredClone(DEFAULT_KEYS) })}>
                {t('settings.resetKeys')}
              </button>
            </div>
          </div>
        )}
        {tab === 'look' && (
          <div class="settings-grid">
            <label>{t('settings.theme')}</label>
            <div class="row">
              {THEMES.map((th) => (
                <button class={`chip ${s.theme === th.id ? 'on' : ''}`} onClick={() => set({ theme: th.id })}>
                  {t(`theme.${th.id}`)}
                  <span class="theme-swatch">
                    {th.bricks.slice(0, 5).map((c) => (
                      <i style={{ background: c }} />
                    ))}
                  </span>
                </button>
              ))}
            </div>
            <label>{t('settings.ballColor')}</label>
            <ColorPick value={s.ballColor} onChange={(v) => set({ ballColor: v })} />
            <label>{t('settings.paddleColor')}</label>
            <ColorPick value={s.paddleColor} onChange={(v) => set({ paddleColor: v })} />
            <label>{t('settings.heroTint')}</label>
            <ColorPick value={s.heroTint} onChange={(v) => set({ heroTint: v })} />
            <label>{t('settings.quality')}</label>
            <div class="row">
              {(['low', 'medium', 'high', 'ultra'] as const).map((q) => (
                <button class={`chip ${s.quality === q ? 'on' : ''}`} onClick={() => set({ quality: q })}>
                  {t(`settings.quality.${q}`)}
                </button>
              ))}
            </div>
            <label>{t('settings.colorBlind')}</label>
            {toggle('colorBlind')}
            <label>{t('settings.reduceMotion')}</label>
            {toggle('reduceMotion')}
            <label>{t('settings.shake')}</label>
            {toggle('shake')}
          </div>
        )}
        {tab === 'sound' && (
          <div class="settings-grid">
            <label>{t('settings.master')}</label>
            {range('master')}
            <label>{t('settings.music')}</label>
            {range('music')}
            <label>{t('settings.sfx')}</label>
            {range('sfx')}
            <label>{t('settings.mute')}</label>
            {toggle('muted')}
          </div>
        )}
        <p style={{ textAlign: 'center' }}>
          <small>{t('settings.saved')}</small>
        </p>
      </div>
    </Panel>
  );
}

function ColorPick({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <div class="row">
      <button class={`chip ${value === '' ? 'on' : ''}`} onClick={() => onChange('')}>
        {t('settings.theme')}
      </button>
      <input type="color" value={value || '#ffffff'} onInput={(e) => onChange((e.target as HTMLInputElement).value)} aria-label={t('settings.custom')} />
    </div>
  );
}

// ------------------------------------------------------------------ help
type HelpTab = 'howto' | 'controls' | 'variants' | 'difficulty' | 'bricks' | 'bosses' | 'about';

const BRICK_SWATCH: Record<BrickKind, string> = {
  normal: 'linear-gradient(#ff9aa4,#ff4d5e 50%,#a02030)',
  tough: 'linear-gradient(#7aa8ff,#3e6ae0 50%,#1d3a8a)',
  metal: 'linear-gradient(#ffffff,#b9c3cf 45%,#6d7987)',
  gold: 'linear-gradient(#fff6c2,#f2c230 45%,#a8740c)',
  explosive: 'repeating-linear-gradient(45deg,#d92b2b 0 8px,#ffd23f 8px 12px)',
  ice: 'linear-gradient(rgba(240,252,255,.95),rgba(150,220,255,.7),rgba(80,160,230,.75))',
  jelly: 'linear-gradient(#b6ffb0,#4cd964 50%,#2a8a3a)',
  gift: 'linear-gradient(90deg,#ff6bcb 40%,#fff4b0 40% 60%,#ff6bcb 60%)',
  captive: 'radial-gradient(circle,#fff 25%,rgba(190,240,255,.35) 30%)',
};

export function HelpPanel(props: { settings: Settings; onClose: () => void; version: string }) {
  const [tab, setTab] = useState<HelpTab>('howto');
  const k = props.settings.keys;
  const kl = (a: Action) => keyLabel(k[a][0]);
  return (
    <Panel title={t('help.title')} onClose={props.onClose}>
      <div class="tabs">
        {(['howto', 'controls', 'variants', 'difficulty', 'bricks', 'bosses', 'about'] as HelpTab[]).map((x) => (
          <button class={`chip ${tab === x ? 'on' : ''}`} onClick={() => setTab(x)}>
            {t(`help.tab.${x}`)}
          </button>
        ))}
      </div>
      <div class="scroll" tabIndex={0}>
        {tab === 'howto' && [1, 2, 3, 4, 5, 6].map((i) => <p>{t(`help.howto.${i}`)}</p>)}
        {tab === 'controls' && (
          <>
            <p>{t('help.controls.keys', { left: kl('left'), right: kl('right'), launch: kl('launch'), pause: kl('pause'), view: kl('view'), mute: kl('mute'), fullscreen: kl('fullscreen'), help: kl('help') })}</p>
            <p>{t('help.controls.mouse')}</p>
            <p>{t('help.controls.touch')}</p>
            <p>{t('help.controls.pad')}</p>
            {framed && <p>{t('help.controls.arcade')}</p>}
            {!framed && <p style={{ opacity: 0.8 }}>{t('help.controls.arcade')}</p>}
          </>
        )}
        {tab === 'variants' &&
          VARIANTS.map((v) => (
            <>
              <h3>{t(`variant.${v}`)}</h3>
              <p>{t(`variant.${v}.desc`)}</p>
            </>
          ))}
        {tab === 'difficulty' && (
          <>
            <p>{t('help.difficulty.intro')}</p>
            <table class="scores">
              <thead>
                <tr>
                  <th>{t('scores.difficulty')}</th>
                  <th style={{ textAlign: 'right' }}>⚡</th>
                  <th style={{ textAlign: 'right' }}>▬</th>
                  <th style={{ textAlign: 'right' }}>♥</th>
                  <th style={{ textAlign: 'right' }}>×</th>
                </tr>
              </thead>
              <tbody>
                {DIFFICULTIES.map((d) => (
                  <tr>
                    <td>
                      <b>{t(`difficulty.${d}`)}</b>
                      <br />
                      <small>{t(`difficulty.${d}.desc`)}</small>
                    </td>
                    <td class="num">{Math.round(DIFFICULTY[d].ballSpeed * 100)}%</td>
                    <td class="num">{Math.round(DIFFICULTY[d].paddleWidth * 100)}%</td>
                    <td class="num">{DIFFICULTY[d].lives}</td>
                    <td class="num">×{DIFFICULTY[d].scoreMul}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
        {tab === 'bricks' && (
          <>
            <h3>{t('help.tab.bricks')}</h3>
            <div class="legend">
              {(Object.keys(BRICK_SWATCH) as BrickKind[]).map((b) => (
                <div>
                  <span class="swatch" style={{ background: BRICK_SWATCH[b] }} />
                  <span>{t(`brick.${b}`)}</span>
                </div>
              ))}
            </div>
            <h3>{t('help.powerups')}</h3>
            <div class="legend">
              {POWERUPS.map((p) => (
                <div>
                  <span class="pill" style={{ background: CAPSULE_COLOR[p], backgroundImage: BAD_CAPSULES.has(p) ? 'repeating-linear-gradient(90deg,rgba(0,0,0,.25) 0 5px,transparent 5px 12px)' : undefined }}>
                    {CAPSULE_LETTER[p]}
                  </span>
                  <span>
                    <b>{t(`power.${p}`)}</b> {t(`power.${p}.desc`)}
                  </span>
                </div>
              ))}
            </div>
          </>
        )}
        {tab === 'bosses' && (
          <>
            {[1, 2, 3].map((i) => (
              <p>{t(`help.bosses.${i}`)}</p>
            ))}
            {(['bruno', 'purrsula', 'hootsworth', 'kongo'] as const).map((b, i) => (
              <p>
                <b>
                  {(i + 1) * 10}. {t(`boss.${b}.name`)}
                </b>{' '}
                – {t(`boss.${b}.title`)}
              </p>
            ))}
            <h3>{t('hud.xp')} · {t('hud.stamina')} · {t('hud.strength')}</h3>
            <p>{t('help.progress.1')}</p>
            <p>{t('help.progress.2')}</p>
          </>
        )}
        {tab === 'about' && (
          <>
            <p>{t('help.about.1')}</p>
            <p>{t('help.about.2')}</p>
            <p>{t('app.version', { v: props.version })}</p>
          </>
        )}
      </div>
    </Panel>
  );
}
