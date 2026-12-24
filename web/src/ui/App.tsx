// Top-level application: screens, overlays, cut-scene flow, settings,
// arcade-launcher integration and the demo (attract) mode.
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { audio } from '../audio/audio';
import type { GameEvent } from '../game/engine';
import { LEVEL_COUNT } from '../game/rules';
import type { Action, Profile, Settings } from '../game/settings';
import { defaultSettings, loadProfile, loadSettings, resetProfile, saveProfile, saveSettings } from '../game/settings';
import type { BossId, GameState, HeroId, Lang } from '../game/types';
import { DIFFICULTIES, HEROES, VARIANTS } from '../game/types';
import { browserLang, detectLang, onLangChange, setLang, t } from '../i18n';
import type { ServerConfig } from '../net/api';
import { fetchConfig, qualifies, submitScore } from '../net/api';
import { canQuit, framed, quitToLauncher } from '../net/arcade';
import { GameController } from './controller';
import { LangFlags } from './common';
import { HelpPanel, ScoresPanel, SettingsPanel } from './panels';
import type { SetupChoice } from './screens';
import { CutscenePlayer, EndPanel, Hud, LevelClearPanel, PausePanel, SetupScreen, TitleScreen } from './screens';

type Screen = 'title' | 'setup' | 'game';
type Overlay = null | 'pause' | 'settings' | 'help' | 'scores' | 'levelClear' | 'end';
interface Cut {
  id: 'intro' | 'bossIntro' | 'bossDefeat' | 'victory' | 'gameOver' | 'levelClear';
  boss?: BossId;
  then: () => void;
}

const VERSION = (import.meta.env.VITE_VERSION as string | undefined) ?? 'dev';
const params = new URLSearchParams(window.location.search);

function paramOverrides(): Partial<Settings> {
  const o: Partial<Settings> = {};
  const lang = params.get('lang');
  if (lang === 'en' || lang === 'sv') o.lang = lang;
  const v = params.get('variant');
  if (v && (VARIANTS as string[]).includes(v)) o.variant = v as Settings['variant'];
  const d = params.get('difficulty');
  if (d && (DIFFICULTIES as string[]).includes(d)) o.difficulty = d as Settings['difficulty'];
  const h = params.get('hero');
  if (h && (HEROES as string[]).includes(h)) o.hero = h as HeroId;
  const view = params.get('view');
  if (view === '2d' || view === '3d') o.view = view;
  return o;
}

export function App() {
  const [settings, setSettingsState] = useState<Settings>(() => {
    const fresh = !localStorage.getItem('brickbreaker.settings.v1');
    const s = loadSettings();
    if (fresh) s.lang = detectLang();
    return { ...s, ...paramOverrides() };
  });
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const [lang, setLangState] = useState<Lang>(settings.lang);
  const [profile, setProfile] = useState<Profile>(() => loadProfile());
  const [config, setConfig] = useState<ServerConfig>({});
  const [screen, setScreen] = useState<Screen>('title');
  const [overlay, setOverlay] = useState<Overlay>(null);
  const [cut, setCut] = useState<Cut | null>(null);
  const [hud, setHud] = useState<{ s: GameState; fps: number } | null>(null);
  const [nowPlaying, setNowPlaying] = useState<string | null>(null);
  const [endInfo, setEndInfo] = useState<{ victory: boolean; qualifies: boolean | null } | null>(null);
  const [exitHint, setExitHint] = useState(false);
  const [lastSetup, setLastSetup] = useState<SetupChoice | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const ctlRef = useRef<GameController | null>(null);
  const overlayRef = useRef<Overlay>(null);
  overlayRef.current = overlay;
  const screenRef = useRef<Screen>('title');
  screenRef.current = screen;
  const cutRef = useRef<Cut | null>(null);
  cutRef.current = cut;
  const pendingBossDefeat = useRef<BossId | null>(null);

  // ---------------------------------------------------------------- settings
  const updateSettings = useCallback((s: Settings) => {
    setSettingsState(s);
    saveSettings(s);
    if (s.lang !== lang) {
      setLang(s.lang);
    }
    audio.setVolumes({ master: s.master, music: s.music, sfx: s.sfx });
    audio.setMuted(s.muted);
    const ctl = ctlRef.current;
    if (ctl && ctl.currentView !== s.view && screenRef.current === 'game') void ctl.setView(s.view);
    ctl?.resize();
  }, [lang]);

  const changeLang = (l: Lang) => {
    audio.unlock();
    audio.sfx('menuSelect');
    updateSettings({ ...settingsRef.current, lang: l });
  };

  useEffect(() => {
    setLang(settings.lang);
    const off = onLangChange(() => setLangState(settings.lang));
    return () => {
      off();
    };
  }, [settings.lang]);

  // server defaults (only for fields the player has never chosen)
  useEffect(() => {
    void fetchConfig().then((c) => {
      setConfig(c);
      if (!localStorage.getItem('brickbreaker.settings.v1')) {
        const s = { ...settingsRef.current };
        if (c.defaultLanguage && !params.get('lang') && !browserLang()) s.lang = c.defaultLanguage;
        if (c.defaultDifficulty) s.difficulty = c.defaultDifficulty;
        if (c.defaultVariant) s.variant = c.defaultVariant;
        if (c.defaultView) s.view = c.defaultView;
        setSettingsState({ ...s, ...paramOverrides() });
      }
    });
  }, []);

  // ---------------------------------------------------------------- controller
  useEffect(() => {
    const ctl = new GameController(stageRef.current!, () => settingsRef.current, {
      onTick: (s, fps) => setHud({ s, fps }),
      onEvent: (e) => handleEvent(e),
      onAction: (a) => handleAction(a),
      onRendererError: (err) => console.warn('renderer problem, falling back to 2D', err),
    });
    ctlRef.current = ctl;
    audio.setVolumes({ master: settings.master, music: settings.music, sfx: settings.sfx });
    audio.setMuted(settings.muted);
    // unlock audio on the first gesture (browser autoplay rules)
    const unlock = () => {
      audio.unlock();
      if (screenRef.current === 'title' && !audio.currentTrack) audio.playMusic('title');
    };
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('keydown', unlock);
    // deep links: ?demo=1 or ?autostart=1
    if (params.get('demo') === '1') void startDemo(true);
    else if (params.get('autostart') === '1') {
      const lvl = Number(params.get('level') ?? '1');
      void startGame({ hero: settings.hero, variant: settings.variant, difficulty: settings.difficulty, view: settings.view, level: Number.isFinite(lvl) ? Math.max(1, Math.min(LEVEL_COUNT, lvl)) : 1 }, false);
    }
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
      ctl.destroy();
    };
  }, []);

  // ---------------------------------------------------------------- demo / attract mode
  useEffect(() => {
    const id = window.setInterval(() => {
      const ctl = ctlRef.current;
      if (!ctl) return;
      const idle = (performance.now() - ctl.input.lastActivity) / 1000;
      const limit = config.demoIdleSeconds ?? 30;
      if (screenRef.current === 'title' && !overlayRef.current && settingsRef.current.demoIdle && limit > 0 && idle > limit) void startDemo();
    }, 1000);
    return () => clearInterval(id);
  }, [config]);

  // any input during the demo returns to the title
  useEffect(() => {
    const anyKey = () => {
      const g = ctlRef.current?.game;
      if (g?.state.demo && screenRef.current === 'game') backToTitle();
    };
    window.addEventListener('keydown', anyKey);
    window.addEventListener('pointerdown', anyKey);
    return () => {
      window.removeEventListener('keydown', anyKey);
      window.removeEventListener('pointerdown', anyKey);
    };
  }, []);

  // ---------------------------------------------------------------- flow
  /** `fromLink`: a ?demo=1 deep link, whose variant/hero/level/view params pin the demo */
  async function startDemo(fromLink = false) {
    const ctl = ctlRef.current!;
    setOverlay(null);
    setCut(null);
    setScreen('game');
    const o = fromLink ? paramOverrides() : {};
    const lvl = Number(params.get('level'));
    await ctl.setView(o.view ?? (Math.random() < 0.35 ? '3d' : settingsRef.current.view));
    ctl.startDemo(settingsRef.current, {
      variant: o.variant,
      hero: o.hero,
      startLevel: fromLink && Number.isInteger(lvl) && lvl >= 1 && lvl <= 40 ? lvl : undefined,
    });
  }

  function backToTitle() {
    const ctl = ctlRef.current!;
    ctl.stop();
    setHud(null);
    setOverlay(null);
    setCut(null);
    setEndInfo(null);
    setScreen('title');
    ctl.input.lastActivity = performance.now();
    audio.playMusic('title', { fade: 1 });
  }

  async function startGame(c: SetupChoice, withIntro = true) {
    const ctl = ctlRef.current!;
    const s = settingsRef.current;
    audio.unlock();
    setLastSetup(c);
    updateSettings({ ...s, hero: c.hero, variant: c.variant, difficulty: c.difficulty, view: c.view });
    const go = async () => {
      setScreen('game');
      setOverlay(null);
      setEndInfo(null);
      await ctl.setView(c.view);
      ctl.start({ variant: c.variant, difficulty: c.difficulty, hero: c.hero, startLevel: c.level, skipCutscenes: !settingsRef.current.cutscenes, paddleSpeed: s.paddleSpeed });
      const p = { ...profile, gamesPlayed: profile.gamesPlayed + 1 };
      setProfile(p);
      saveProfile(p);
    };
    if (withIntro && s.cutscenes && c.level === 1) {
      setScreen('game');
      setCut({ id: 'intro', then: () => void go() });
      audio.playMusic('cutscene', { fade: 0.8 });
    } else {
      await go();
    }
  }

  function playCut(id: Cut['id'], then: () => void, boss?: BossId) {
    if (!settingsRef.current.cutscenes) {
      then();
      return;
    }
    const ctl = ctlRef.current!;
    ctl.frozen = true;
    setCut({
      id,
      boss,
      then: () => {
        ctl.frozen = false;
        then();
      },
    });
  }

  function handleEvent(e: GameEvent) {
    const ctl = ctlRef.current!;
    const g = ctl.game;
    if (!g) return;
    const s = g.state;
    switch (e.type) {
      case 'music': {
        if (!s.demo && e.track.startsWith('level-')) {
          const title = GameController.songTitle(e.track);
          setNowPlaying(title);
        }
        break;
      }
      case 'bossIntro':
        if (s.demo) {
          g.beginPlay();
          break;
        }
        audio.playMusic('cutscene', { fade: 0.6 });
        playCut(
          'bossIntro',
          () => {
            g.beginPlay();
            audio.playMusic(s.levelDef.music, { fade: 0.6 });
          },
          e.boss,
        );
        break;
      case 'bossDefeated':
        pendingBossDefeat.current = e.boss;
        break;
      case 'levelStart': {
        if (s.demo) break;
        const reached = Math.max(profile.reached[s.variant] ?? 1, e.level);
        const p = loadProfile();
        p.reached[s.variant] = Math.max(p.reached[s.variant] ?? 1, reached);
        saveProfile(p);
        setProfile(p);
        break;
      }
      case 'levelClear': {
        if (s.demo) break;
        const p = loadProfile();
        p.careerXp += s.gained?.xp ?? 0;
        p.reached[s.variant] = Math.max(p.reached[s.variant] ?? 1, s.level + 1);
        saveProfile(p);
        setProfile(p);
        const boss = pendingBossDefeat.current;
        pendingBossDefeat.current = null;
        const show = () => {
          ctl.frozen = true;
          setOverlay('levelClear');
        };
        if (boss) playCut('bossDefeat', show, boss);
        else show();
        break;
      }
      case 'gameOver':
        if (s.demo) {
          window.setTimeout(() => ctlRef.current?.game?.state.demo && void startDemo(), 2500);
          break;
        }
        window.setTimeout(() => playCut('gameOver', () => void finishRun(false)), 1200);
        break;
      case 'victory':
        if (s.demo) {
          window.setTimeout(() => void startDemo(), 3000);
          break;
        }
        playCut('bossDefeat', () => playCut('victory', () => void finishRun(true)), 'kongo');
        break;
    }
  }

  async function finishRun(victory: boolean) {
    const ctl = ctlRef.current!;
    const s = ctl.game?.state;
    if (!s) return;
    ctl.frozen = true;
    const p = loadProfile();
    p.bestScore = Math.max(p.bestScore, s.score);
    saveProfile(p);
    setProfile(p);
    setEndInfo({ victory, qualifies: null });
    setOverlay('end');
    const q = await qualifies(s.score, s.variant, s.difficulty);
    setEndInfo({ victory, qualifies: q });
  }

  async function submit(name: string): Promise<string> {
    const s = ctlRef.current?.game?.state;
    if (!s) return '';
    const p = loadProfile();
    p.lastName = name;
    saveProfile(p);
    setProfile(p);
    const res = await submitScore({ name, score: s.score, level: s.level, variant: s.variant, difficulty: s.difficulty, hero: s.hero, durationMs: Math.round(s.runTime * 1000), bricks: s.bricksBroken });
    if (res.offline) return t('result.offline');
    return res.accepted && res.rank > 0 ? t('result.saved', { rank: res.rank }) : t('result.notTop');
  }

  // ---------------------------------------------------------------- actions (keyboard / pad)
  function togglePause() {
    const ctl = ctlRef.current!;
    const g = ctl.game;
    if (!g || g.state.demo || cutRef.current) return;
    const ov = overlayRef.current;
    if (ov === 'pause') {
      setOverlay(null);
      g.setPaused(false);
      ctl.frozen = false;
      audio.resume();
    } else if (!ov && (g.state.phase === 'playing' || g.state.phase === 'ready')) {
      g.setPaused(true);
      ctl.frozen = true;
      setOverlay('pause');
    }
  }

  function resume() {
    const ctl = ctlRef.current!;
    ctl.game?.setPaused(false);
    ctl.frozen = false;
    setOverlay(null);
  }

  function toggleView() {
    const ctl = ctlRef.current!;
    const next = ctl.currentView === '2d' ? '3d' : '2d';
    updateSettings({ ...settingsRef.current, view: next });
    void ctl.setView(next);
  }

  function toggleFullscreen() {
    try {
      if (document.fullscreenElement) void document.exitFullscreen();
      else void document.documentElement.requestFullscreen?.({ navigationUI: 'hide' });
    } catch {
      /* not allowed */
    }
  }

  function handleAction(a: Action) {
    const ctl = ctlRef.current;
    if (!ctl) return;
    switch (a) {
      case 'pause':
        if (screenRef.current === 'game') togglePause();
        break;
      case 'view':
        if (screenRef.current === 'game') toggleView();
        break;
      case 'mute':
        updateSettings({ ...settingsRef.current, muted: !settingsRef.current.muted });
        break;
      case 'fullscreen':
        toggleFullscreen();
        break;
      case 'help':
        if (screenRef.current === 'game' && ctl.game && !ctl.game.state.demo && !overlayRef.current) {
          ctl.game.setPaused(true);
          ctl.frozen = true;
        }
        setOverlay(overlayRef.current === 'help' ? null : 'help');
        break;
      case 'launch':
        audio.unlock();
        break;
    }
  }

  function quit() {
    if (framed) {
      setExitHint(true);
      window.setTimeout(() => setExitHint(false), 4000);
    }
    quitToLauncher(config.launcherUrl);
  }

  const closeOverlay = () => {
    const ctl = ctlRef.current!;
    if (screenRef.current === 'game' && ctl.game && !ctl.game.state.demo) {
      const ph = ctl.game.state.phase;
      if (ph === 'paused') {
        setOverlay('pause');
        return;
      }
    }
    setOverlay(null);
    if (ctl.game?.state.phase !== 'paused') ctl.frozen = false;
  };

  const maxLevel = config.unlockAllLevels ? LEVEL_COUNT : Math.max(1, ...Object.values(profile.reached).map((x) => x ?? 1));
  const quitAvailable = canQuit(config.launcherUrl);
  const gs = hud?.s;
  void lang;

  return (
    <div class="app">
      <div class="stage" ref={stageRef} />
      {screen === 'game' && gs && !cut && (
        <Hud s={gs} fps={hud!.fps} settings={settings} best={profile.bestScore} onPause={togglePause} nowPlaying={nowPlaying} exitHint={exitHint} covered={!!overlay} />
      )}
      {!cut && (screen !== 'game' || overlay) && <LangFlags corner lang={settings.lang} onLang={changeLang} />}
      {screen === 'title' && !cut && (
        <TitleScreen
          onPlay={() => {
            audio.unlock();
            audio.sfx('menuSelect');
            setScreen('setup');
          }}
          onDemo={() => void startDemo()}
          onScores={() => setOverlay('scores')}
          onSettings={() => setOverlay('settings')}
          onHelp={() => setOverlay('help')}
          onQuit={quitAvailable ? quit : undefined}
          onFullscreen={toggleFullscreen}
          careerXp={profile.careerXp}
          version={config.version ?? VERSION}
          hero={settings.hero}
          settings={settings}
        />
      )}
      {screen === 'setup' && (
        <>
          <TitleBackdrop />
          <SetupScreen
            initial={lastSetup ?? { hero: settings.hero, variant: settings.variant, difficulty: settings.difficulty, level: 1, view: settings.view }}
            maxLevel={maxLevel}
            settings={settings}
            onBack={() => setScreen('title')}
            onStart={(c) => void startGame(c)}
          />
        </>
      )}
      {overlay === 'pause' && (
        <PausePanel
          onResume={resume}
          onRestart={() => {
            const ctl = ctlRef.current!;
            const g = ctl.game;
            if (!g) return;
            ctl.start({ variant: g.state.variant, difficulty: g.state.difficulty, hero: g.state.hero, startLevel: g.state.level, skipCutscenes: true, paddleSpeed: settings.paddleSpeed });
            setOverlay(null);
          }}
          onSettings={() => setOverlay('settings')}
          onHelp={() => setOverlay('help')}
          onMenu={backToTitle}
          onQuit={quitAvailable ? quit : undefined}
          view={ctlRef.current?.currentView ?? '2d'}
          onView={toggleView}
        />
      )}
      {overlay === 'levelClear' && gs && (
        <LevelClearPanel
          s={ctlRef.current!.game!.state}
          boss={!!ctlRef.current!.game!.state.levelDef.boss}
          onContinue={() => {
            const ctl = ctlRef.current!;
            setOverlay(null);
            ctl.frozen = false;
            ctl.game?.nextLevel();
          }}
        />
      )}
      {overlay === 'end' && endInfo && ctlRef.current?.game && (
        <EndPanel
          victory={endInfo.victory}
          s={ctlRef.current.game.state}
          qualifies={endInfo.qualifies}
          defaultName={profile.lastName}
          onSubmit={submit}
          onMenu={backToTitle}
          onAgain={() => {
            setOverlay(null);
            setScreen('setup');
            ctlRef.current?.stop();
            setHud(null);
          }}
        />
      )}
      {overlay === 'scores' && <ScoresPanel onClose={closeOverlay} />}
      {overlay === 'settings' && (
        <SettingsPanel
          settings={settings}
          onChange={updateSettings}
          onClose={closeOverlay}
          onResetProgress={() => {
            resetProfile();
            setProfile(loadProfile());
          }}
          onResetAll={() => updateSettings({ ...defaultSettings(), lang: settings.lang })}
        />
      )}
      {overlay === 'help' && <HelpPanel settings={settings} onClose={closeOverlay} version={config.version ?? VERSION} />}
      {cut && (
        <CutscenePlayer
          id={cut.id}
          hero={ctlRef.current?.game?.state.hero ?? settings.hero}
          boss={cut.boss}
          level={ctlRef.current?.game?.state.level ?? 1}
          score={ctlRef.current?.game?.state.score ?? 0}
          settings={settings}
          onDone={() => {
            const then = cut.then;
            setCut(null);
            then();
          }}
        />
      )}
    </div>
  );
}

function TitleBackdrop() {
  return <div class="stage" style={{ background: 'radial-gradient(ellipse at 50% 40%, #3a1670, #0b0618 70%)' }} />;
}
