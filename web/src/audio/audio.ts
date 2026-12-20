// BrickBreaker audio engine: lazily created Web Audio graph, procedural music
// (see songs.ts / music.ts) and synthesised sound effects (sfx.ts).
//
//   sfx voices ─► panner ─► sfxBus ─────────────────────────┐
//   track players ─► musicBus ─► intensity LPF ─► musicGain ─┤
//   track reverb sends ─► convolver ─────────────► musicGain ┤
//                                       master: compressor ─► limiter ─► masterGain ─► out
//
// Safe without Web Audio (SSR, node tests): nothing is created until unlock(),
// and every public method is a silent no-op when audio is unavailable.

import type { SfxName, TrackId } from '../game/types';
import { type Resources, resources } from './instruments';
import { TrackPlayer } from './music';
import { SFX, SfxKit } from './sfx';
import { trackForLevel as levelTrack } from './songs';

export interface AudioVolumes {
  master: number;
  music: number;
  sfx: number;
}

interface Voice {
  name: SfxName;
  out: GainNode;
  start: number;
  end: number;
}

const LOOKAHEAD = 0.15; // seconds scheduled ahead of currentTime
const TICK_MS = 25;
const MAX_VOICES = 28;

type Ctor = typeof AudioContext;

function audioCtor(): Ctor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { AudioContext?: Ctor; webkitAudioContext?: Ctor };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

const clamp01 = (x: number) => (Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0);
/** perceptual-ish volume curve */
const curve = (x: number) => clamp01(x) * clamp01(x);

export class AudioEngine {
  private ctx: BaseAudioContext | null = null;
  private res: Resources | null = null;
  private master: GainNode | null = null;
  private musicGain: GainNode | null = null;
  private musicFilter: BiquadFilterNode | null = null;
  private musicBus: GainNode | null = null;
  private reverbIn: GainNode | null = null;
  private sfxBus: GainNode | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private players: TrackPlayer[] = [];
  private current: TrackPlayer | null = null;
  private pendingTrack: { id: TrackId; fade: number } | null = null;
  private wantedTrack: TrackId | null = null;
  private voices: Voice[] = [];
  private lastPlayed = new Map<SfxName, number>();
  private volumes: AudioVolumes = { master: 0.9, music: 0.6, sfx: 0.8 };
  private muted = false;
  private intensity = 0;
  private userSuspended = false;
  private failed = false;

  /** For tests / offline rendering: drive an existing (e.g. Offline) context. */
  attachContext(ctx: BaseAudioContext) {
    this.ctx = ctx;
    this.build();
  }

  /** Create / resume the AudioContext. Call from a user gesture; safe to repeat. */
  unlock(): void {
    try {
      if (!this.ctx) {
        if (this.failed) return;
        const C = audioCtor();
        if (!C) {
          this.failed = true;
          return;
        }
        this.ctx = new C({ latencyHint: 'interactive' });
        this.build();
      }
      const ctx = this.ctx as AudioContext;
      if (!this.userSuspended && ctx.state !== 'running' && typeof ctx.resume === 'function') {
        void ctx.resume().catch(() => {});
      }
      if (this.pendingTrack) {
        const p = this.pendingTrack;
        this.pendingTrack = null;
        this.playMusic(p.id, { fade: p.fade });
      }
    } catch {
      this.failed = true;
      this.ctx = null;
    }
  }

  private build() {
    const ctx = this.ctx;
    if (!ctx) return;
    this.res = resources(ctx);
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -16;
    comp.knee.value = 8;
    comp.ratio.value = 3.5;
    comp.attack.value = 0.004;
    comp.release.value = 0.2;
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -2;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.001;
    limiter.release.value = 0.08;
    this.master = ctx.createGain();
    comp.connect(limiter).connect(this.master).connect(ctx.destination);

    this.musicGain = ctx.createGain();
    this.musicGain.connect(comp);
    this.musicFilter = ctx.createBiquadFilter();
    this.musicFilter.type = 'lowpass';
    this.musicFilter.Q.value = 0.5;
    this.musicFilter.connect(this.musicGain);
    // DC / sub-rumble blocker (FM keys with ratio 1 carry a little DC)
    const dcBlock = ctx.createBiquadFilter();
    dcBlock.type = 'highpass';
    dcBlock.frequency.value = 24;
    dcBlock.Q.value = 0.6;
    dcBlock.connect(this.musicFilter);
    this.musicBus = ctx.createGain();
    this.musicBus.connect(dcBlock);

    const conv = ctx.createConvolver();
    conv.buffer = this.res.impulse;
    this.reverbIn = ctx.createGain();
    this.reverbIn.gain.value = 0.55;
    const revHp = ctx.createBiquadFilter();
    revHp.type = 'highpass';
    revHp.frequency.value = 180;
    this.reverbIn.connect(revHp).connect(conv).connect(this.musicFilter);

    this.sfxBus = ctx.createGain();
    this.sfxBus.connect(comp);
    // a touch of room on effects too
    const sfxSend = ctx.createGain();
    sfxSend.gain.value = 0.12;
    this.sfxBus.connect(sfxSend).connect(revHp);

    this.applyVolumes(0);
    this.applyIntensity(0);
  }

  private applyVolumes(ramp = 0.05) {
    const ctx = this.ctx;
    if (!ctx || !this.master || !this.musicGain || !this.sfxBus) return;
    const t = ctx.currentTime;
    const set = (p: AudioParam, v: number) => {
      p.cancelScheduledValues(t);
      p.setValueAtTime(p.value, t);
      p.linearRampToValueAtTime(v, t + ramp + 0.001);
    };
    set(this.master.gain, this.muted ? 0 : curve(this.volumes.master));
    set(this.musicGain.gain, curve(this.volumes.music) * 0.6);
    set(this.sfxBus.gain, curve(this.volumes.sfx));
  }

  private applyIntensity(ramp = 0.4) {
    const ctx = this.ctx;
    if (!ctx || !this.musicFilter) return;
    const f = Math.min(20000, 6500 * Math.pow(2, this.intensity * 1.6));
    const p = this.musicFilter.frequency;
    const t = ctx.currentTime;
    p.cancelScheduledValues(t);
    p.setValueAtTime(p.value, t);
    p.exponentialRampToValueAtTime(f, t + ramp + 0.001);
  }

  setVolumes(v: AudioVolumes): void {
    this.volumes = { master: clamp01(v.master), music: clamp01(v.music), sfx: clamp01(v.sfx) };
    this.applyVolumes();
  }

  setMuted(m: boolean): void {
    this.muted = !!m;
    this.applyVolumes();
    if (!m && this.userSuspended && !(typeof document !== 'undefined' && document.hidden)) this.resume();
  }

  setMusicIntensity(x: number): void {
    const v = clamp01(x);
    if (Math.abs(v - this.intensity) < 0.01) return;
    this.intensity = v;
    this.applyIntensity();
  }

  get currentTrack(): TrackId | null {
    return this.wantedTrack;
  }

  playMusic(id: TrackId, opts: { fade?: number } = {}): void {
    const fade = Math.max(0, opts.fade ?? 1);
    if (this.wantedTrack === id && (this.current || this.pendingTrack)) return;
    this.wantedTrack = id;
    const ctx = this.ctx;
    if (!ctx || !this.res || !this.musicBus || !this.reverbIn) {
      this.pendingTrack = { id, fade };
      return;
    }
    try {
      const now = ctx.currentTime;
      if (this.current) this.retire(this.current, now, fade);
      const start = now + 0.06;
      const player = new TrackPlayer(ctx, this.res, { music: this.musicBus, reverb: this.reverbIn }, id, start, this.current ? fade : Math.min(fade, 0.3));
      this.current = player;
      this.players.push(player);
      this.ensureTimer();
      this.tick();
    } catch {
      /* never let audio break the game */
    }
  }

  stopMusic(fade = 1): void {
    this.wantedTrack = null;
    this.pendingTrack = null;
    const ctx = this.ctx;
    if (!ctx || !this.current) return;
    this.retire(this.current, ctx.currentTime, fade);
    this.current = null;
  }

  private retire(p: TrackPlayer, now: number, fade: number) {
    const end = p.fadeOut(now, fade);
    // keep the reverb / delay tails alive a little after the fade
    setTimeout(() => {
      p.dispose();
      this.players = this.players.filter((x) => x !== p);
    }, (end - now + 3) * 1000);
  }

  private ensureTimer() {
    if (this.timer || typeof setInterval === 'undefined') return;
    this.timer = setInterval(() => this.tick(), TICK_MS);
  }

  /** Scheduler heartbeat (public so offline renders can drive it). */
  tick(until?: number): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const horizon = until ?? ctx.currentTime + LOOKAHEAD;
    for (const p of this.players) {
      try {
        p.tick(horizon, this.intensity);
      } catch {
        /* ignore */
      }
    }
    if (!this.players.length && this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  sfx(name: SfxName, opts: { pan?: number; pitch?: number; volume?: number } = {}): void {
    const ctx = this.ctx;
    if (!ctx || !this.res || !this.sfxBus || this.muted) return;
    if ((ctx as AudioContext).state === 'suspended' && !('startRendering' in ctx)) return;
    const def = SFX[name];
    if (!def) return;
    try {
      const now = ctx.currentTime;
      const last = this.lastPlayed.get(name);
      if (last !== undefined && now - last < def.gap && now >= last) return;
      this.lastPlayed.set(name, now);
      // reap finished voices, then steal if this sound (or the mix) is full
      this.voices = this.voices.filter((v) => v.end > now);
      const mine = this.voices.filter((v) => v.name === name);
      if (mine.length >= def.max) this.steal(mine[0], now);
      if (this.voices.length >= MAX_VOICES) this.steal(this.voices[0], now);

      const out = ctx.createGain();
      out.gain.value = 1;
      let node: AudioNode = out;
      const pan = Math.max(-1, Math.min(1, opts.pan ?? 0));
      if (pan && typeof ctx.createStereoPanner === 'function') {
        const p = ctx.createStereoPanner();
        p.pan.value = pan;
        out.connect(p);
        node = p;
      }
      node.connect(this.sfxBus);
      const pitch = Number.isFinite(opts.pitch) && (opts.pitch as number) > 0 ? Math.min(4, Math.max(0.25, opts.pitch as number)) : 1;
      const volume = Number.isFinite(opts.volume) ? Math.max(0, Math.min(2, opts.volume as number)) : 1;
      const kit = new SfxKit(ctx, this.res, out, now + 0.005, { pitch, volume });
      def.play(kit);
      const voice: Voice = { name, out, start: now, end: kit.end };
      this.voices.push(voice);
      if (typeof setTimeout !== 'undefined') {
        setTimeout(() => {
          try {
            node.disconnect();
          } catch {
            /* ignore */
          }
        }, (kit.end - now + 0.25) * 1000);
      }
    } catch {
      /* ignore */
    }
  }

  private steal(v: Voice, now: number) {
    v.out.gain.cancelScheduledValues(now);
    v.out.gain.setValueAtTime(v.out.gain.value, now);
    v.out.gain.linearRampToValueAtTime(0, now + 0.015);
    v.end = now; // treated as gone
    this.voices = this.voices.filter((x) => x !== v);
  }

  suspend(): void {
    this.userSuspended = true;
    const ctx = this.ctx as AudioContext | null;
    if (ctx && typeof ctx.suspend === 'function' && ctx.state === 'running') void ctx.suspend().catch(() => {});
  }

  resume(): void {
    this.userSuspended = false;
    const ctx = this.ctx as AudioContext | null;
    if (ctx && typeof ctx.resume === 'function' && ctx.state !== 'running') void ctx.resume().catch(() => {});
  }

  /** true once a context exists (after unlock) */
  get ready(): boolean {
    return !!this.ctx;
  }
}

export const audio = new AudioEngine();

export function trackForLevel(level: number): TrackId {
  return levelTrack(level);
}

export function trackTitleKey(id: TrackId): string {
  return `music.${id}`;
}
