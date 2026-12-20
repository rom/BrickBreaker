// Cartoony synthesised sound effects. Each definition builds a short graph of
// native nodes into a per-voice output gain; the engine handles panning,
// polyphony limits and voice stealing.

import type { SfxName } from '../game/types';
import { type Resources, kRate, noiseSource } from './instruments';

export interface SfxParams {
  /** frequency multiplier (1 = default) */
  pitch: number;
  /** 0..1+ gain multiplier */
  volume: number;
}

type Wave = OscillatorType;

interface ToneOpts {
  type?: Wave;
  f: number;
  /** glide target */
  f2?: number;
  /** glide time (defaults to dur) */
  glide?: number;
  t?: number;
  dur: number;
  a?: number;
  gain: number;
  /** 'perc' decays from the start, 'hold' sustains and releases at the end */
  shape?: 'perc' | 'hold';
  vib?: { rate: number; cents: number };
  filter?: { type: BiquadFilterType; f: number; f2?: number; q?: number };
  fm?: { ratio: number; index: number; decay: number };
  detune?: number;
}

interface NoiseOpts {
  t?: number;
  dur: number;
  a?: number;
  gain: number;
  shape?: 'perc' | 'hold';
  filter: { type: BiquadFilterType; f: number; f2?: number; q?: number };
  crunch?: boolean;
}

/** Helper bound to one voice: everything it creates ends at or before `end`. */
export class SfxKit {
  end = 0;
  constructor(
    readonly ctx: BaseAudioContext,
    readonly res: Resources,
    readonly out: AudioNode,
    readonly t0: number,
    readonly p: SfxParams,
  ) {}

  private env(g: AudioParam, t: number, a: number, dur: number, peak: number, shape: 'perc' | 'hold') {
    g.setValueAtTime(0, t);
    g.linearRampToValueAtTime(peak, t + a);
    if (shape === 'perc') {
      g.setTargetAtTime(0, t + a, Math.max(0.005, (dur - a) / 5));
      g.setValueAtTime(0, t + dur + 0.02);
    } else {
      const rel = Math.min(0.06, dur * 0.3);
      g.setValueAtTime(peak, t + Math.max(a, dur - rel));
      g.linearRampToValueAtTime(0, t + dur);
    }
    this.end = Math.max(this.end, t + dur + 0.03);
  }

  private filt(src: AudioNode, f: NonNullable<ToneOpts['filter']>, t: number, dur: number, pitch: number): AudioNode {
    const flt = this.ctx.createBiquadFilter();
    flt.type = f.type;
    const nyq = this.ctx.sampleRate * 0.45;
    if (f.f2) kRate(flt.frequency);
    flt.frequency.setValueAtTime(Math.min(nyq, f.f * pitch), t);
    if (f.f2) flt.frequency.exponentialRampToValueAtTime(Math.min(nyq, f.f2 * pitch), t + dur);
    flt.Q.value = f.q ?? 0.7;
    src.connect(flt);
    return flt;
  }

  tone(o: ToneOpts) {
    const { ctx } = this;
    const t = this.t0 + (o.t ?? 0);
    const pitch = this.p.pitch;
    const osc = ctx.createOscillator();
    osc.type = o.type ?? 'sine';
    const f = Math.max(1, o.f * pitch);
    osc.frequency.setValueAtTime(f, t);
    if (o.f2) osc.frequency.exponentialRampToValueAtTime(Math.max(1, o.f2 * pitch), t + (o.glide ?? o.dur));
    if (o.detune) osc.detune.value = o.detune;
    const stopAt = t + o.dur + 0.05;
    if (o.vib) {
      const lfo = ctx.createOscillator();
      lfo.frequency.value = o.vib.rate;
      const lg = ctx.createGain();
      lg.gain.value = o.vib.cents;
      lfo.connect(lg).connect(osc.detune);
      lfo.start(t);
      lfo.stop(stopAt);
    }
    if (o.fm) {
      const mod = ctx.createOscillator();
      mod.frequency.setValueAtTime(f * o.fm.ratio, t);
      if (o.f2) mod.frequency.exponentialRampToValueAtTime(Math.max(1, o.f2 * pitch * o.fm.ratio), t + (o.glide ?? o.dur));
      const mg = ctx.createGain();
      mg.gain.setValueAtTime(f * o.fm.index, t);
      mg.gain.setTargetAtTime(0, t, o.fm.decay);
      mod.connect(mg).connect(osc.frequency);
      mod.start(t);
      mod.stop(stopAt);
    }
    let node: AudioNode = osc;
    if (o.filter) node = this.filt(osc, o.filter, t, o.dur, pitch);
    const g = ctx.createGain();
    this.env(g.gain, t, o.a ?? 0.003, o.dur, o.gain * this.p.volume, o.shape ?? 'perc');
    node.connect(g).connect(this.out);
    osc.start(t);
    osc.stop(stopAt);
  }

  noise(o: NoiseOpts) {
    const { ctx } = this;
    const t = this.t0 + (o.t ?? 0);
    const src = noiseSource(ctx, this.res);
    let node: AudioNode = this.filt(src, o.filter, t, o.dur, o.filter.type === 'lowpass' ? 1 : this.p.pitch);
    if (o.crunch) {
      const ws = ctx.createWaveShaper();
      ws.curve = this.res.crunch;
      node.connect(ws);
      node = ws;
    }
    const g = ctx.createGain();
    this.env(g.gain, t, o.a ?? 0.002, o.dur, o.gain * this.p.volume, o.shape ?? 'perc');
    node.connect(g).connect(this.out);
    src.start(t, Math.random() * 1.5);
    src.stop(t + o.dur + 0.05);
  }

  /** quick run of notes (semitones above f), each `step` seconds apart */
  arp(f: number, semis: number[], step: number, o: Omit<ToneOpts, 'f' | 't'> & { t?: number }) {
    semis.forEach((s, i) => this.tone({ ...o, f: f * Math.pow(2, s / 12), t: (o.t ?? 0) + i * step }));
  }
}

export interface SfxDef {
  /** max simultaneous voices of this sound (oldest is stolen) */
  max: number;
  /** ignore re-triggers closer than this (s) */
  gap: number;
  play(k: SfxKit): void;
}

const N = 1; // readability: frequencies below are at pitch 1

export const SFX: Record<SfxName, SfxDef> = {
  paddle: {
    max: 3,
    gap: 0.03,
    play: (k) => {
      // springy "boing": quick upward chirp, wobbling decay
      k.tone({ type: 'triangle', f: 180 * N, f2: 330, glide: 0.035, dur: 0.26, gain: 0.5, vib: { rate: 28, cents: 90 } });
      k.tone({ type: 'sine', f: 90, f2: 70, dur: 0.12, gain: 0.35 });
      k.noise({ dur: 0.02, gain: 0.12, filter: { type: 'bandpass', f: 1800, q: 1 } });
    },
  },
  wall: {
    max: 3,
    gap: 0.03,
    play: (k) => {
      k.tone({ type: 'sine', f: 620, f2: 380, dur: 0.06, gain: 0.48 });
      k.noise({ dur: 0.015, gain: 0.192, filter: { type: 'highpass', f: 2500 } });
    },
  },
  brick: {
    max: 6,
    gap: 0.02,
    play: (k) => {
      // glassy FM pluck (pitch rises with combo via opts.pitch)
      k.tone({ type: 'sine', f: 880, dur: 0.22, gain: 0.512, fm: { ratio: 3.5, index: 1.2, decay: 0.04 } });
      k.tone({ type: 'triangle', f: 1760, dur: 0.08, gain: 0.128 });
    },
  },
  brickTough: {
    max: 4,
    gap: 0.03,
    play: (k) => {
      k.tone({ type: 'square', f: 300, f2: 220, dur: 0.12, gain: 0.4, filter: { type: 'lowpass', f: 1600 } });
      k.noise({ dur: 0.06, gain: 0.625, filter: { type: 'bandpass', f: 2200, q: 1.5 } });
    },
  },
  brickMetal: {
    max: 4,
    gap: 0.03,
    play: (k) => {
      // inharmonic clank
      for (const [f, g] of [[523, 0.16], [1231, 0.11], [1786, 0.08], [2654, 0.06]] as const)
        k.tone({ type: 'sine', f, dur: 0.4, gain: g });
      k.noise({ dur: 0.04, gain: 0.25, filter: { type: 'bandpass', f: 3200, q: 2 } });
    },
  },
  brickGold: {
    max: 3,
    gap: 0.04,
    play: (k) => {
      // dull bonk
      k.tone({ type: 'sine', f: 150, f2: 105, dur: 0.16, gain: 0.5 });
      k.tone({ type: 'triangle', f: 300, f2: 210, dur: 0.08, gain: 0.15, filter: { type: 'lowpass', f: 900 } });
    },
  },
  explode: {
    max: 4,
    gap: 0.04,
    play: (k) => {
      k.noise({ dur: 0.7, gain: 0.6, filter: { type: 'lowpass', f: 3500, f2: 180, q: 1 }, crunch: true });
      k.tone({ type: 'sine', f: 95, f2: 32, dur: 0.5, gain: 0.6 });
      k.noise({ t: 0.05, dur: 0.25, gain: 0.2, filter: { type: 'bandpass', f: 900, f2: 300, q: 2 } });
    },
  },
  ice: {
    max: 3,
    gap: 0.04,
    play: (k) => {
      const fs = [2637, 3520, 3136, 4186, 2794, 3951];
      fs.forEach((f, i) => k.tone({ type: 'sine', f, t: i * 0.022 + Math.random() * 0.01, dur: 0.18, gain: 0.09 }));
      k.noise({ dur: 0.22, gain: 0.2, filter: { type: 'highpass', f: 5000 } });
    },
  },
  jelly: {
    max: 3,
    gap: 0.04,
    play: (k) => {
      // wobbly squelch
      k.tone({ type: 'triangle', f: 420, f2: 140, dur: 0.3, gain: 0.4, vib: { rate: 17, cents: 160 }, filter: { type: 'lowpass', f: 2200, f2: 500, q: 6 } });
      k.noise({ dur: 0.08, gain: 0.08, filter: { type: 'lowpass', f: 800 } });
    },
  },
  capsule: {
    max: 2,
    gap: 0.05,
    play: (k) => k.arp(1318, [0, 7], 0.06, { type: 'square', dur: 0.12, gain: 0.18, filter: { type: 'lowpass', f: 5000 } }),
  },
  powerup: {
    max: 2,
    gap: 0.08,
    play: (k) => {
      k.arp(523, [0, 4, 7, 12, 16, 19], 0.045, { type: 'square', dur: 0.12, gain: 0.11, filter: { type: 'lowpass', f: 5000 } });
      k.tone({ type: 'sine', f: 2093, t: 0.25, dur: 0.35, gain: 0.08, vib: { rate: 12, cents: 30 } });
    },
  },
  powerdown: {
    max: 2,
    gap: 0.08,
    play: (k) => {
      k.tone({ type: 'sawtooth', f: 420, f2: 130, dur: 0.5, gain: 0.11, filter: { type: 'lowpass', f: 2400, f2: 300, q: 8 }, shape: 'hold' });
    },
  },
  laser: {
    max: 4,
    gap: 0.03,
    play: (k) => k.tone({ type: 'square', f: 1900, f2: 260, dur: 0.13, gain: 0.325, filter: { type: 'lowpass', f: 6000 } }),
  },
  enemyPop: {
    max: 3,
    gap: 0.04,
    play: (k) => {
      k.tone({ type: 'sine', f: 1100, f2: 2600, dur: 0.07, gain: 0.25, shape: 'hold' });
      k.noise({ t: 0.06, dur: 0.06, gain: 0.35, filter: { type: 'bandpass', f: 1200, q: 1.5 } });
    },
  },
  lifeLost: {
    max: 1,
    gap: 0.3,
    play: (k) => {
      // descending slide whistle
      k.tone({ type: 'sine', f: 1700, f2: 260, dur: 0.95, gain: 0.32, vib: { rate: 6, cents: 40 }, shape: 'hold' });
      k.noise({ dur: 0.95, gain: 0.03, filter: { type: 'bandpass', f: 1200, f2: 300, q: 2 }, shape: 'hold' });
    },
  },
  extraLife: {
    max: 1,
    gap: 0.2,
    play: (k) => k.arp(659, [0, 3, 12, 8, 10, 15], 0.085, { type: 'square', dur: 0.16, gain: 0.12, filter: { type: 'lowpass', f: 5000 } }),
  },
  levelClear: {
    max: 1,
    gap: 0.3,
    play: (k) => {
      k.arp(523, [0, 4, 7, 12], 0.09, { type: 'square', dur: 0.18, gain: 0.1, filter: { type: 'lowpass', f: 4000 } });
      for (const s of [0, 4, 7, 12]) k.tone({ type: 'triangle', f: 523 * Math.pow(2, s / 12), t: 0.38, dur: 0.9, gain: 0.1, vib: { rate: 6, cents: 10 }, shape: 'hold' });
    },
  },
  gameOver: {
    max: 1,
    gap: 0.5,
    play: (k) => {
      [392, 370, 349].forEach((f, i) => k.tone({ type: 'sawtooth', f, t: i * 0.32, dur: 0.28, gain: 0.16, filter: { type: 'lowpass', f: 700, q: 4 }, shape: 'hold' }));
      k.tone({ type: 'sawtooth', f: 330, f2: 310, t: 0.96, dur: 1.1, gain: 0.16, vib: { rate: 5, cents: 45 }, filter: { type: 'lowpass', f: 700, f2: 300, q: 4 }, shape: 'hold' });
    },
  },
  victory: {
    max: 1,
    gap: 0.5,
    play: (k) => {
      const o = { type: 'sawtooth' as const, gain: 0.11, filter: { type: 'lowpass' as BiquadFilterType, f: 2600 }, shape: 'hold' as const };
      k.tone({ ...o, f: 523, dur: 0.12 });
      k.tone({ ...o, f: 523, t: 0.14, dur: 0.12 });
      k.tone({ ...o, f: 523, t: 0.28, dur: 0.12 });
      k.tone({ ...o, f: 698, t: 0.42, dur: 0.5 });
      for (const f of [523, 659, 784, 1047]) k.tone({ ...o, f, t: 0.95, dur: 0.9, gain: 0.07, vib: { rate: 5.5, cents: 12 } });
    },
  },
  bossHit: {
    max: 3,
    gap: 0.05,
    play: (k) => {
      k.tone({ type: 'sine', f: 130, f2: 50, dur: 0.25, gain: 0.6 });
      k.tone({ type: 'sawtooth', f: 700, f2: 280, dur: 0.18, gain: 0.12, filter: { type: 'lowpass', f: 2000 } });
      k.noise({ dur: 0.1, gain: 0.3, filter: { type: 'lowpass', f: 1500 }, crunch: true });
    },
  },
  bossRoar: {
    max: 1,
    gap: 0.4,
    play: (k) => {
      // growl: detuned saws with fast wobble through a sweeping low-pass + grit
      for (const d of [-20, 0, 25])
        k.tone({ type: 'sawtooth', f: 78, f2: 62, dur: 1.1, a: 0.08, gain: 0.16, detune: d, vib: { rate: 31, cents: 70 }, filter: { type: 'lowpass', f: 500, f2: 1400, q: 5 }, shape: 'hold' });
      k.noise({ dur: 1.0, a: 0.1, gain: 0.18, filter: { type: 'bandpass', f: 600, f2: 300, q: 1.5 }, crunch: true, shape: 'hold' });
    },
  },
  bossDefeat: {
    max: 1,
    gap: 0.5,
    play: (k) => {
      k.noise({ dur: 1.4, gain: 0.55, filter: { type: 'lowpass', f: 3000, f2: 120 }, crunch: true });
      k.tone({ type: 'sine', f: 110, f2: 30, dur: 1.2, gain: 0.5 });
      k.tone({ type: 'square', f: 900, f2: 70, t: 0.1, dur: 1.5, gain: 0.08, vib: { rate: 9, cents: 60 }, filter: { type: 'lowpass', f: 2500 }, shape: 'hold' });
    },
  },
  bossThrow: {
    max: 2,
    gap: 0.08,
    play: (k) => k.noise({ dur: 0.32, a: 0.08, gain: 0.45, filter: { type: 'bandpass', f: 300, f2: 2200, q: 3 }, shape: 'hold' }),
  },
  stun: {
    max: 1,
    gap: 0.2,
    play: (k) => {
      // dizzy tweeting birds
      for (let i = 0; i < 5; i++)
        k.tone({ type: 'sine', f: 1900 + (i % 2) * 400, f2: 2600 - (i % 2) * 500, t: i * 0.11, dur: 0.08, gain: 0.12, shape: 'hold' });
    },
  },
  catch: {
    max: 2,
    gap: 0.04,
    play: (k) => {
      k.tone({ type: 'sine', f: 320, f2: 170, dur: 0.09, gain: 0.7 });
      k.noise({ dur: 0.05, gain: 0.24, filter: { type: 'lowpass', f: 900 } });
    },
  },
  launch: {
    max: 2,
    gap: 0.04,
    play: (k) => k.tone({ type: 'triangle', f: 280, f2: 950, dur: 0.12, gain: 0.3, shape: 'hold' }),
  },
  warp: {
    max: 1,
    gap: 0.3,
    play: (k) => {
      k.tone({ type: 'sawtooth', f: 180, f2: 1500, dur: 0.75, gain: 0.12, vib: { rate: 14, cents: 80 }, filter: { type: 'bandpass', f: 400, f2: 4000, q: 4 }, shape: 'hold' });
      k.tone({ type: 'sine', f: 360, f2: 3000, dur: 0.75, gain: 0.1, shape: 'hold' });
    },
  },
  combo: {
    max: 3,
    gap: 0.05,
    play: (k) => {
      k.tone({ type: 'sine', f: 1047, dur: 0.45, gain: 0.22, fm: { ratio: 3.5, index: 1.5, decay: 0.1 } });
      k.tone({ type: 'sine', f: 1568, t: 0.05, dur: 0.4, gain: 0.12 });
    },
  },
  countdown: {
    max: 1,
    gap: 0.1,
    play: (k) => k.tone({ type: 'square', f: 660, dur: 0.13, gain: 0.12, filter: { type: 'lowpass', f: 3000 }, shape: 'hold' }),
  },
  go: {
    max: 1,
    gap: 0.1,
    play: (k) => {
      k.tone({ type: 'square', f: 1320, dur: 0.38, gain: 0.12, filter: { type: 'lowpass', f: 4000 }, shape: 'hold' });
      k.tone({ type: 'square', f: 1980, dur: 0.38, gain: 0.05, filter: { type: 'lowpass', f: 5000 }, shape: 'hold' });
    },
  },
  menuMove: {
    max: 2,
    gap: 0.025,
    play: (k) => k.tone({ type: 'triangle', f: 1500, dur: 0.03, gain: 0.4 }),
  },
  menuSelect: {
    max: 2,
    gap: 0.05,
    play: (k) => k.arp(880, [0, 7], 0.055, { type: 'square', dur: 0.08, gain: 0.1, filter: { type: 'lowpass', f: 4000 } }),
  },
  menuBack: {
    max: 2,
    gap: 0.05,
    play: (k) => k.arp(660, [0, -7], 0.055, { type: 'square', dur: 0.08, gain: 0.1, filter: { type: 'lowpass', f: 3000 } }),
  },
  levelUp: {
    max: 1,
    gap: 0.3,
    play: (k) => {
      k.arp(1047, [0, 4, 7, 12, 16, 19, 24], 0.04, { type: 'sine', dur: 0.25, gain: 0.12 });
      k.noise({ t: 0.1, dur: 0.5, gain: 0.05, filter: { type: 'highpass', f: 8000 } });
    },
  },
  shield: {
    max: 1,
    gap: 0.2,
    play: (k) => {
      for (const f of [220, 277, 330])
        k.tone({ type: 'sawtooth', f, dur: 0.55, a: 0.05, gain: 0.105, vib: { rate: 8, cents: 25 }, filter: { type: 'bandpass', f: 600, f2: 2400, q: 3 }, shape: 'hold' });
    },
  },
};

/** Every SfxName, derived from the definition table (which the compiler checks is exhaustive). */
export const SFX_NAMES = Object.keys(SFX) as SfxName[];
