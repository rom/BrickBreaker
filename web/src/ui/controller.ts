// GameController: owns the render loop, the active renderer (2D or 3D),
// the engine instance, input, the demo autopilot and audio routing.
import { audio, trackTitleKey } from '../audio/audio';
import { AutoPilot } from '../game/ai';
import { Game } from '../game/engine';
import type { GameEvent, GameOptions } from '../game/engine';
import { InputManager } from '../game/input';
import type { Action, Settings } from '../game/settings';
import { effectiveTheme } from '../game/settings';
import type { GameState, RenderOptions, Renderer, ViewMode } from '../game/types';
import { FIELD_W, HEROES, VARIANTS } from '../game/types';
import { t } from '../i18n';
import { Renderer2D } from '../render/renderer2d';

export interface ControllerHooks {
  /** HUD refresh (throttled) */
  onTick(s: GameState, fps: number): void;
  onEvent(e: GameEvent): void;
  onAction(a: Action): void;
  onRendererError?(err: unknown): void;
}

export class GameController {
  game: Game | null = null;
  renderer: Renderer | null = null;
  input: InputManager;
  private host: HTMLElement;
  private raf = 0;
  private last = 0;
  private time = 0;
  private pilot: AutoPilot | null = null;
  private hudAcc = 0;
  private fpsAcc = 0;
  private fpsFrames = 0;
  fps = 60;
  private resizeObs: ResizeObserver;
  private view: ViewMode = '2d';
  private switching = false;
  running = false;
  /** UI overlays (pause menu, cards) stop the simulation but keep drawing */
  frozen = false;

  constructor(
    host: HTMLElement,
    private settings: () => Settings,
    private hooks: ControllerHooks,
  ) {
    this.host = host;
    this.input = new InputManager(
      settings,
      (a) => this.hooks.onAction(a),
      (x) => (this.renderer ? this.renderer.clientToFieldX(x) : FIELD_W / 2),
      () => this.game?.state.paddles[0]?.x ?? FIELD_W / 2,
    );
    this.input.attachSurface(host);
    this.resizeObs = new ResizeObserver(() => this.resize());
    this.resizeObs.observe(host);
    document.addEventListener('visibilitychange', this.onVisibility);
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    this.resizeObs.disconnect();
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.input.destroy();
    this.renderer?.destroy();
  }

  private onVisibility = () => {
    if (document.hidden) {
      audio.suspend();
      if (this.game && !this.game.state.demo) this.hooks.onAction('pause');
    } else if (!this.settings().muted) {
      audio.resume();
    }
  };

  private dpr(): number {
    const q = this.settings().quality;
    const d = window.devicePixelRatio || 1;
    return q === 'low' ? 1 : q === 'medium' ? Math.min(d, 1.5) : q === 'high' ? Math.min(d, 2) : Math.min(d, 3);
  }

  resize() {
    if (!this.renderer) return;
    const r = this.host.getBoundingClientRect();
    this.renderer.resize(r.width, r.height, this.dpr());
  }

  async setView(view: ViewMode) {
    if (this.renderer && this.view === view) return;
    if (this.switching) return;
    this.switching = true;
    try {
      let next: Renderer;
      if (view === '3d') {
        try {
          const mod = await import('../render/renderer3d');
          next = new mod.Renderer3D(this.host);
        } catch (err) {
          this.hooks.onRendererError?.(err);
          next = new Renderer2D(this.host);
          view = '2d';
        }
      } else {
        next = new Renderer2D(this.host);
      }
      this.renderer?.destroy();
      this.renderer = next;
      this.view = view;
      this.resize();
    } finally {
      this.switching = false;
    }
  }

  get currentView(): ViewMode {
    return this.view;
  }

  start(opts: GameOptions) {
    this.game = new Game(opts);
    this.pilot = opts.demo ? new AutoPilot(0.2) : null;
    this.input.enabled = !opts.demo;
    this.frozen = false;
    this.flushEvents();
    if (!this.running) {
      this.running = true;
      this.last = performance.now();
      this.raf = requestAnimationFrame(this.frame);
    }
  }

  /** A random demo game. */
  /** attract mode; `pin` fixes the otherwise random choices (deep links) */
  startDemo(s: Settings, pin: Partial<Pick<GameOptions, 'variant' | 'hero' | 'startLevel'>> = {}) {
    const r = Math.random();
    const variants = VARIANTS.filter((v) => v !== 'zen');
    this.start({
      variant: pin.variant ?? variants[Math.floor(r * variants.length)],
      difficulty: 'normal',
      hero: pin.hero ?? HEROES[Math.floor(Math.random() * HEROES.length)],
      startLevel: pin.startLevel ?? 1 + Math.floor(Math.random() * 40),
      demo: true,
      skipCutscenes: true,
      paddleSpeed: s.paddleSpeed,
    });
  }

  stop() {
    this.running = false;
    cancelAnimationFrame(this.raf);
    this.game = null;
    this.pilot = null;
  }

  private flushEvents() {
    const g = this.game;
    if (!g) return;
    const evs = g.events.splice(0, g.events.length);
    for (const e of evs) {
      switch (e.type) {
        case 'sfx':
          audio.sfx(e.name, { pan: e.pan, pitch: e.pitch, volume: e.volume });
          break;
        case 'music':
          audio.playMusic(e.track, { fade: 1.2 });
          break;
        case 'intensity':
          audio.setMusicIntensity(e.value);
          break;
      }
      this.hooks.onEvent(e);
    }
  }

  renderOptions(): RenderOptions {
    const s = this.settings();
    return {
      theme: effectiveTheme(s),
      quality: s.quality,
      showFps: s.showFps,
      reduceMotion: s.reduceMotion,
      colorBlind: s.colorBlind,
      heroTint: s.heroTint,
      t,
    };
  }

  private frame = (now: number) => {
    if (!this.running) return;
    this.raf = requestAnimationFrame(this.frame);
    const dt = Math.min(0.1, Math.max(0, (now - this.last) / 1000));
    this.last = now;
    this.time += dt;
    // fps
    this.fpsAcc += dt;
    this.fpsFrames++;
    if (this.fpsAcc >= 0.5) {
      this.fps = Math.round(this.fpsFrames / this.fpsAcc);
      this.fpsAcc = 0;
      this.fpsFrames = 0;
    }
    const g = this.game;
    if (!g || !this.renderer) return;
    const s = g.state;
    let input = this.input.read();
    if (this.pilot) input = this.pilot.input(s, this.time);
    if (!this.frozen) {
      const slow = s.slowMo > 0 ? 0.35 : 1;
      s.slowMo = Math.max(0, s.slowMo - dt);
      g.update(dt * slow, input);
    }
    if (!this.settings().shake) s.shake = 0;
    this.flushEvents();
    try {
      this.renderer.render(s, this.time, this.renderOptions());
    } catch (err) {
      this.hooks.onRendererError?.(err);
      if (this.view === '3d') void this.setView('2d');
    }
    this.hudAcc += dt;
    if (this.hudAcc >= 1 / 15) {
      this.hudAcc = 0;
      this.hooks.onTick(s, this.fps);
    }
  };

  /** Title of the song playing now (for the "now playing" toast). */
  static songTitle(track: string): string {
    return t(trackTitleKey(track));
  }
}
