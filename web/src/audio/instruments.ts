// Web Audio voices for the music player: patch-driven melodic synth and a
// synthesised drum kit. Every node is native (oscillators, filters, gains);
// nothing runs per-sample in JS. All envelopes start and end at zero so notes
// never click.

import type { DrumId, InstrumentId } from './songs';
import { mtof } from './theory';

type Ctx = BaseAudioContext;
type WaveId = 'pulse25' | 'pulse12' | 'organ' | 'calliope' | 'reed';
type Wave = OscillatorType | WaveId;

/** Shared, lazily built per-context resources (buffers, waves, curves). */
export interface Resources {
  noise: AudioBuffer;
  crackle: AudioBuffer;
  impulse: AudioBuffer;
  waves: Map<WaveId, PeriodicWave>;
  crunch: Float32Array<ArrayBuffer>;
}

const RES = new WeakMap<Ctx, Resources>();

/**
 * Automated BiquadFilter params are a-rate by default, which makes browsers
 * recompute filter coefficients for every sample. Block-rate (k-rate) updates
 * are inaudible for envelopes and an order of magnitude cheaper.
 */
export function kRate(param: AudioParam) {
  try {
    (param as AudioParam & { automationRate: string }).automationRate = 'k-rate';
  } catch {
    /* older browsers: stay a-rate */
  }
}

export function resources(ctx: Ctx): Resources {
  let r = RES.get(ctx);
  if (r) return r;
  const sr = ctx.sampleRate;
  // 2 s of white noise, reused by every drum / sfx hit (random start offset)
  const noise = ctx.createBuffer(1, Math.floor(sr * 2), sr);
  const nd = noise.getChannelData(0);
  let seed = 12345;
  const rnd = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < nd.length; i++) nd[i] = rnd() * 2 - 1;
  // vinyl crackle: sparse clicks over faint hiss, 4 s loop
  const crackle = ctx.createBuffer(1, Math.floor(sr * 4), sr);
  const cd = crackle.getChannelData(0);
  for (let i = 0; i < cd.length; i++) cd[i] = (rnd() * 2 - 1) * 0.02;
  for (let k = 0; k < 90; k++) {
    const pos = Math.floor(rnd() * (cd.length - 200));
    const amp = (rnd() < 0.15 ? 0.9 : 0.35) * (rnd() < 0.5 ? -1 : 1);
    const len = 4 + Math.floor(rnd() * 30);
    for (let j = 0; j < len; j++) cd[pos + j] += amp * Math.exp(-j / (len / 4)) * (j % 2 ? -0.6 : 1);
  }
  // stereo reverb impulse: decaying noise with a darker tail
  const irLen = Math.floor(sr * 2.4);
  const impulse = ctx.createBuffer(2, irLen, sr);
  for (let ch = 0; ch < 2; ch++) {
    const d = impulse.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < irLen; i++) {
      const t = i / sr;
      const white = rnd() * 2 - 1;
      const k = Math.min(0.95, 0.2 + t * 0.45); // progressively low-passed
      lp = lp * k + white * (1 - k);
      const early = i < sr * 0.06 && rnd() < 0.004 ? (rnd() * 2 - 1) * 0.8 : 0;
      d[i] = (lp * 1.6 + early) * Math.pow(1 - i / irLen, 2) * Math.exp(-t * 2.2);
    }
  }
  const crunch = new Float32Array(1024);
  for (let i = 0; i < crunch.length; i++) {
    const x = (i / (crunch.length - 1)) * 2 - 1;
    crunch[i] = Math.tanh(x * 3.2) * 0.9;
  }
  const waves = new Map<WaveId, PeriodicWave>();
  const mk = (id: WaveId, real: number[], imag: number[]) =>
    waves.set(id, ctx.createPeriodicWave(Float32Array.from(real), Float32Array.from(imag)));
  const pulse = (d: number) => {
    const n = 48;
    const re = [0];
    const im = [0];
    for (let k = 1; k < n; k++) {
      re.push((2 / (k * Math.PI)) * Math.sin(k * Math.PI * d));
      im.push(0);
    }
    return [re, im];
  };
  const [p25r, p25i] = pulse(0.25);
  mk('pulse25', p25r, p25i);
  const [p12r, p12i] = pulse(0.125);
  mk('pulse12', p12r, p12i);
  const harm = (amps: Record<number, number>, n = 17) => {
    const re = new Array(n).fill(0);
    const im = new Array(n).fill(0);
    for (const [k, a] of Object.entries(amps)) im[+k] = a;
    return [re, im];
  };
  const [or, oi] = harm({ 1: 1, 2: 0.7, 3: 0.45, 4: 0.4, 6: 0.22, 8: 0.25, 10: 0.06 });
  mk('organ', or, oi);
  const [cr, ci] = harm({ 1: 1, 2: 0.32, 3: 0.14, 4: 0.05, 5: 0.03 });
  mk('calliope', cr, ci);
  const reed: Record<number, number> = {};
  for (let k = 1; k <= 16; k++) reed[k] = (k % 2 ? 1 : 0.55) / Math.pow(k, 1.15);
  const [rr, ri] = harm(reed);
  mk('reed', rr, ri);
  r = { noise, crackle, impulse, waves, crunch };
  RES.set(ctx, r);
  return r;
}

// ---------------------------------------------------------------------------
// Melodic patches
// ---------------------------------------------------------------------------

export interface Patch {
  waves: { w: Wave; detune?: number; semis?: number; gain?: number }[];
  a: number;
  d: number;
  s: number;
  r: number;
  gain: number;
  filter?: { type?: BiquadFilterType; freq: number; q?: number; env?: number; decay?: number; track?: number };
  fm?: { ratio: number; index: number; decay: number; sustain?: number };
  vib?: { rate: number; cents: number; delay: number };
  /** channel-level tremolo (applied by the music player) */
  trem?: { rate: number; depth: number };
  bend?: { semis: number; time: number };
  click?: { gain: number; freq: number; decay: number };
  breath?: { gain: number; freq: number };
  formants?: number[];
  /** hard cap on sounding length (s) */
  maxDur?: number;
}

const saw2 = (d: number, g = 1) => [
  { w: 'sawtooth' as const, detune: -d, gain: g },
  { w: 'sawtooth' as const, detune: d, gain: g },
];

export const PATCHES: Record<InstrumentId, Patch> = {
  pulseLead: { waves: [{ w: 'pulse25' }], a: 0.005, d: 0.18, s: 0.7, r: 0.08, gain: 0.2, filter: { freq: 5200, q: 0.5 }, vib: { rate: 5.6, cents: 14, delay: 0.18 } },
  squareLead: { waves: [{ w: 'square' }, { w: 'pulse25', detune: 6, gain: 0.4 }], a: 0.004, d: 0.2, s: 0.6, r: 0.07, gain: 0.13, filter: { freq: 4200, q: 0.6 }, vib: { rate: 6, cents: 12, delay: 0.2 } },
  sawLead: { waves: saw2(8), a: 0.008, d: 0.2, s: 0.7, r: 0.12, gain: 0.13, filter: { freq: 1800, q: 2.5, env: 2.4, decay: 0.25, track: 0.6 }, vib: { rate: 5.5, cents: 14, delay: 0.25 } },
  fmKeys: { waves: [{ w: 'sine' }], a: 0.003, d: 1.3, s: 0.25, r: 0.3, gain: 0.23, fm: { ratio: 1, index: 1.5, decay: 0.45, sustain: 0.14 } },
  vibes: { waves: [{ w: 'sine' }], a: 0.002, d: 1.6, s: 0, r: 0.6, gain: 0.22, fm: { ratio: 4, index: 0.6, decay: 0.12 }, trem: { rate: 5.5, depth: 0.35 } },
  organ: { waves: [{ w: 'organ' }], a: 0.012, d: 0.12, s: 0.9, r: 0.07, gain: 0.175, trem: { rate: 6.4, depth: 0.12 }, click: { gain: 0.03, freq: 2500, decay: 0.01 } },
  calliope: { waves: [{ w: 'calliope' }], a: 0.025, d: 0.1, s: 0.85, r: 0.09, gain: 0.18, vib: { rate: 6.8, cents: 24, delay: 0.03 }, breath: { gain: 0.05, freq: 2400 } },
  fiddle: { waves: [{ w: 'sawtooth' }, { w: 'sawtooth', detune: 9, gain: 0.5 }], a: 0.05, d: 0.25, s: 0.8, r: 0.12, gain: 0.19, filter: { type: 'lowpass', freq: 2800, q: 1.6, track: 0.3 }, vib: { rate: 5.8, cents: 20, delay: 0.18 }, bend: { semis: -0.35, time: 0.07 } },
  nylon: { waves: [{ w: 'triangle' }, { w: 'sawtooth', gain: 0.25 }], a: 0.003, d: 0.9, s: 0, r: 0.25, gain: 0.23, filter: { freq: 1400, q: 0.8, env: 2.6, decay: 0.15, track: 0.6 } },
  marimba: { waves: [{ w: 'sine' }], a: 0.002, d: 0.4, s: 0, r: 0.15, gain: 0.31, fm: { ratio: 4, index: 1.1, decay: 0.03 }, click: { gain: 0.05, freq: 3000, decay: 0.008 } },
  kalimba: { waves: [{ w: 'sine' }], a: 0.002, d: 0.7, s: 0, r: 0.25, gain: 0.245, fm: { ratio: 5.4, index: 0.9, decay: 0.04 } },
  steelDrum: { waves: [{ w: 'sine' }, { w: 'sine', semis: 12, gain: 0.25 }], a: 0.004, d: 0.6, s: 0.12, r: 0.22, gain: 0.215, fm: { ratio: 2, index: 1.3, decay: 0.12, sustain: 0.25 } },
  surfGuitar: { waves: [{ w: 'sawtooth' }, { w: 'square', detune: 5, gain: 0.4 }], a: 0.003, d: 0.5, s: 0.35, r: 0.15, gain: 0.17, filter: { freq: 1700, q: 3, env: 2.2, decay: 0.18, track: 0.5 }, vib: { rate: 6.2, cents: 22, delay: 0.15 } },
  flute: { waves: [{ w: 'sine' }, { w: 'triangle', gain: 0.3 }], a: 0.045, d: 0.1, s: 0.85, r: 0.1, gain: 0.16, vib: { rate: 5.2, cents: 13, delay: 0.2 }, breath: { gain: 0.05, freq: 1800 } },
  whistle: { waves: [{ w: 'sine' }], a: 0.03, d: 0.1, s: 0.9, r: 0.08, gain: 0.17, vib: { rate: 6, cents: 22, delay: 0.08 }, breath: { gain: 0.025, freq: 3000 } },
  brass: { waves: saw2(6), a: 0.03, d: 0.25, s: 0.75, r: 0.1, gain: 0.15, filter: { freq: 900, q: 1, env: 3.2, decay: 0.12, track: 0.7 }, vib: { rate: 5, cents: 10, delay: 0.3 } },
  trombone: { waves: [{ w: 'sawtooth' }], a: 0.06, d: 0.3, s: 0.8, r: 0.25, gain: 0.22, filter: { freq: 520, q: 5, env: 3, decay: 0.35, track: 0.3 }, vib: { rate: 5, cents: 38, delay: 0.3 }, bend: { semis: -1.2, time: 0.12 } },
  clarinet: { waves: [{ w: 'square' }], a: 0.04, d: 0.1, s: 0.85, r: 0.1, gain: 0.13, filter: { freq: 1300, q: 0.7, track: 0.6 }, vib: { rate: 5, cents: 10, delay: 0.3 } },
  accordion: { waves: [{ w: 'reed', detune: -9 }, { w: 'reed', detune: 9 }], a: 0.03, d: 0.1, s: 0.9, r: 0.08, gain: 0.095, filter: { freq: 3000, q: 0.5 } },
  glock: { waves: [{ w: 'sine' }], a: 0.001, d: 0.9, s: 0, r: 0.35, gain: 0.18, fm: { ratio: 3.5, index: 1.4, decay: 0.15 } },
  harp: { waves: [{ w: 'triangle' }], a: 0.002, d: 0.8, s: 0, r: 0.3, gain: 0.22, filter: { freq: 2400, env: 1.5, decay: 0.1 } },
  chipBass: { waves: [{ w: 'triangle' }, { w: 'pulse12', gain: 0.12 }], a: 0.003, d: 0.1, s: 0.9, r: 0.04, gain: 0.31 },
  synthBass: { waves: [{ w: 'sawtooth' }, { w: 'square', gain: 0.5 }], a: 0.003, d: 0.2, s: 0.6, r: 0.05, gain: 0.21, filter: { freq: 380, q: 4, env: 3, decay: 0.12, track: 0.3 } },
  upright: { waves: [{ w: 'sine' }, { w: 'triangle', gain: 0.5 }], a: 0.004, d: 0.7, s: 0.2, r: 0.1, gain: 0.25, filter: { freq: 900, env: 2, decay: 0.06 }, click: { gain: 0.03, freq: 800, decay: 0.02 } },
  tuba: { waves: [{ w: 'sawtooth' }], a: 0.03, d: 0.2, s: 0.7, r: 0.1, gain: 0.38, filter: { freq: 330, q: 1, env: 2, decay: 0.1, track: 0.3 } },
  fingerBass: { waves: [{ w: 'triangle' }, { w: 'sawtooth', gain: 0.25 }], a: 0.004, d: 0.5, s: 0.5, r: 0.07, gain: 0.31, filter: { freq: 650, env: 1.6, decay: 0.1 } },
  subBass: { waves: [{ w: 'sine' }, { w: 'triangle', gain: 0.4 }], a: 0.01, d: 0.25, s: 0.8, r: 0.1, gain: 0.25, filter: { freq: 420 } },
  pulsePad: { waves: [{ w: 'pulse25', detune: -7 }, { w: 'pulse25', detune: 7 }], a: 0.02, d: 0.3, s: 0.6, r: 0.15, gain: 0.15, filter: { freq: 2000, q: 0.6 } },
  strings: { waves: [...saw2(10), { w: 'sawtooth' }], a: 0.25, d: 0.3, s: 0.9, r: 0.4, gain: 0.058, filter: { freq: 2000, q: 0.5 }, vib: { rate: 5, cents: 7, delay: 0.3 } },
  choir: { waves: saw2(9), a: 0.35, d: 0.3, s: 0.9, r: 0.6, gain: 0.16, formants: [700, 1150, 2800], vib: { rate: 5.2, cents: 9, delay: 0.4 } },
  organPad: { waves: [{ w: 'organ' }], a: 0.02, d: 0.1, s: 0.9, r: 0.08, gain: 0.158, trem: { rate: 6.4, depth: 0.15 } },
  darkPad: { waves: saw2(12), a: 0.3, d: 0.4, s: 0.85, r: 0.5, gain: 0.105, filter: { freq: 800, q: 1.5 } },
  skank: { waves: [{ w: 'sawtooth' }, { w: 'square', gain: 0.5 }], a: 0.002, d: 0.07, s: 0.25, r: 0.04, gain: 0.7, filter: { type: 'bandpass', freq: 1600, q: 1.1 }, maxDur: 0.14 },
  tremGuitar: { waves: [{ w: 'sawtooth' }, { w: 'square', detune: 5, gain: 0.4 }], a: 0.003, d: 0.7, s: 0.4, r: 0.15, gain: 0.156, filter: { freq: 1500, q: 1.5, env: 1.8, decay: 0.15 }, trem: { rate: 7.5, depth: 0.7 } },
  pizz: { waves: [{ w: 'sawtooth' }], a: 0.002, d: 0.25, s: 0, r: 0.1, gain: 0.35, filter: { freq: 1300, env: 2, decay: 0.07, track: 0.5 } },
  harmonium: { waves: [{ w: 'reed', detune: -5 }, { w: 'reed', detune: 5 }], a: 0.08, d: 0.2, s: 0.9, r: 0.15, gain: 0.066, filter: { freq: 2200, q: 0.5 } },
  chipArp: { waves: [{ w: 'pulse12' }], a: 0.002, d: 0.08, s: 0.4, r: 0.03, gain: 0.4 },
};

function setWave(o: OscillatorNode, w: Wave, res: Resources) {
  if (w === 'sine' || w === 'square' || w === 'sawtooth' || w === 'triangle') o.type = w;
  else {
    const pw = res.waves.get(w as WaveId);
    if (pw) o.setPeriodicWave(pw);
  }
}

/** Schedule one note. Returns nothing; all nodes stop themselves. */
export function playNote(
  ctx: Ctx,
  res: Resources,
  dest: AudioNode,
  inst: InstrumentId,
  t: number,
  midi: number,
  dur: number,
  vel: number,
) {
  const p = PATCHES[inst];
  const f = mtof(midi);
  if (p.maxDur) dur = Math.min(dur, p.maxDur);
  dur = Math.max(dur, p.a + 0.01);
  const peak = p.gain * vel;
  const end = t + dur;
  // when the sound is gone (plucks die on their own)
  const tail = p.s === 0 ? Math.min(end + p.r * 1.3, t + p.a + p.d * 1.9) : end + p.r * 1.3;
  const stopAt = tail + 0.03;

  const amp = ctx.createGain();
  amp.gain.setValueAtTime(0, t);
  amp.gain.linearRampToValueAtTime(peak, t + p.a);
  amp.gain.setTargetAtTime(peak * p.s, t + p.a, p.d / 3);
  if (end > t + p.a) amp.gain.setTargetAtTime(0, end, p.r / 5);
  // (tremolo is applied per channel by the player, not per note: much cheaper)
  amp.connect(dest);

  let input: AudioNode = amp;
  if (p.formants) {
    const sum = ctx.createGain();
    sum.gain.value = 1;
    p.formants.forEach((ff, i) => {
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = ff;
      bp.Q.value = 6;
      const g = ctx.createGain();
      g.gain.value = [1.6, 1.0, 0.45][i] ?? 0.4;
      sum.connect(bp).connect(g).connect(amp);
    });
    input = sum;
  } else if (p.filter) {
    const flt = ctx.createBiquadFilter();
    flt.type = p.filter.type ?? 'lowpass';
    const nyq = ctx.sampleRate * 0.45;
    const base = Math.min(nyq, p.filter.freq * Math.pow(f / 261.6, p.filter.track ?? 0));
    flt.Q.value = p.filter.q ?? 0.7;
    if (p.filter.env) {
      kRate(flt.frequency);
      flt.frequency.setValueAtTime(Math.min(nyq, base * p.filter.env), t);
      flt.frequency.setTargetAtTime(base, t + 0.005, (p.filter.decay ?? 0.1) / 2);
    } else flt.frequency.setValueAtTime(base, t);
    flt.connect(amp);
    input = flt;
  }

  let vibGain: GainNode | null = null;
  if (p.vib && dur > p.vib.delay) {
    const lfo = ctx.createOscillator();
    lfo.frequency.value = p.vib.rate;
    vibGain = ctx.createGain();
    vibGain.gain.setValueAtTime(0, t);
    vibGain.gain.setValueAtTime(0, t + p.vib.delay);
    vibGain.gain.linearRampToValueAtTime(p.vib.cents, t + p.vib.delay + 0.25);
    lfo.connect(vibGain);
    lfo.start(t);
    lfo.stop(stopAt);
  }
  let modGain: GainNode | null = null;
  if (p.fm) {
    const mod = ctx.createOscillator();
    mod.frequency.value = f * p.fm.ratio;
    modGain = ctx.createGain();
    const idx = f * p.fm.index * (0.6 + 0.4 * vel);
    modGain.gain.setValueAtTime(idx, t);
    modGain.gain.setTargetAtTime(idx * (p.fm.sustain ?? 0), t, p.fm.decay);
    mod.connect(modGain);
    mod.start(t);
    mod.stop(stopAt);
  }
  let last: OscillatorNode | null = null;
  for (const w of p.waves) {
    const o = ctx.createOscillator();
    setWave(o, w.w, res);
    const fw = f * Math.pow(2, (w.semis ?? 0) / 12);
    if (p.bend) {
      o.frequency.setValueAtTime(fw * Math.pow(2, p.bend.semis / 12), t);
      o.frequency.exponentialRampToValueAtTime(fw, t + p.bend.time);
    } else o.frequency.setValueAtTime(fw, t);
    if (w.detune) o.detune.value = w.detune;
    if (vibGain) vibGain.connect(o.detune);
    if (modGain) modGain.connect(o.frequency);
    if (w.gain !== undefined && w.gain !== 1) {
      const g = ctx.createGain();
      g.gain.value = w.gain;
      o.connect(g).connect(input);
    } else o.connect(input);
    o.start(t);
    o.stop(stopAt);
    last = o;
  }
  // detach the voice once it is done so finished nodes leave the render graph
  if (last) last.onended = () => amp.disconnect();
  if (p.click) noiseHit(ctx, res, amp, t, p.click.gain / Math.max(0.05, p.gain), p.click.decay, 'bandpass', p.click.freq, 1);
  if (p.breath) {
    const src = noiseSource(ctx, res);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = p.breath.freq;
    bp.Q.value = 1;
    const g = ctx.createGain();
    g.gain.value = p.breath.gain / Math.max(0.05, p.gain);
    src.connect(bp).connect(g).connect(input);
    src.start(t, Math.random() * 1.5);
    src.stop(stopAt);
  }
}

// ---------------------------------------------------------------------------
// Drums
// ---------------------------------------------------------------------------

export function noiseSource(ctx: Ctx, res: Resources): AudioBufferSourceNode {
  const src = ctx.createBufferSource();
  src.buffer = res.noise;
  src.loop = true;
  return src;
}

// Filters are linear, so hits that share a destination and filter settings
// can share one filter node (envelope before the filter): fewer nodes per hit.
const SHARED_FILTERS = new WeakMap<AudioNode, Map<string, BiquadFilterNode>>();

function sharedFilter(ctx: Ctx, dest: AudioNode, type: BiquadFilterType, freq: number, q: number): BiquadFilterNode {
  let m = SHARED_FILTERS.get(dest);
  if (!m) SHARED_FILTERS.set(dest, (m = new Map()));
  const key = `${type}:${freq}:${q}`;
  let f = m.get(key);
  if (!f) {
    f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    f.connect(dest);
    m.set(key, f);
  }
  return f;
}

/** Filtered noise burst with an exponential-ish decay (time constant tc). */
export function noiseHit(
  ctx: Ctx,
  res: Resources,
  dest: AudioNode,
  t: number,
  gain: number,
  tc: number,
  type: BiquadFilterType,
  freq: number,
  q = 0.7,
  attack = 0.001,
) {
  const src = noiseSource(ctx, res);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(gain, t + attack);
  g.gain.setTargetAtTime(0, t + attack, tc);
  src.connect(g).connect(sharedFilter(ctx, dest, type, freq, q));
  src.start(t, Math.random() * 1.5);
  src.stop(t + attack + tc * 7 + 0.02);
}

/** Pitched hit: oscillator with a pitch drop and exponential decay. */
export function toneHit(
  ctx: Ctx,
  dest: AudioNode,
  t: number,
  type: OscillatorType,
  f0: number,
  f1: number,
  drop: number,
  gain: number,
  tc: number,
) {
  const o = ctx.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(f0, t);
  if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(f1, t + drop);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(gain, t + 0.002);
  g.gain.setTargetAtTime(0, t + 0.002, tc);
  o.connect(g).connect(dest);
  o.start(t);
  o.stop(t + tc * 7 + 0.03);
}

const DRUM_PAN: Partial<Record<DrumId, number>> = {
  hat: 0.3, ohat: 0.3, chipHat: 0.25, chipOhat: 0.25, ride: -0.3, tomH: -0.35, tomM: 0, tomL: 0.3,
  congaH: -0.25, congaL: 0.2, bongo: -0.35, shaker: 0.4, tamb: -0.4, cowbell: 0.2, wood: -0.2, triangle: 0.45, rim: -0.1,
};

// one shared panner per (destination, drum) instead of one per hit
const PANNERS = new WeakMap<AudioNode, Map<DrumId, AudioNode>>();

export function playDrum(ctx: Ctx, res: Resources, dest: AudioNode, id: DrumId, t: number, vel: number) {
  let out: AudioNode = dest;
  const pan = DRUM_PAN[id];
  if (pan && typeof ctx.createStereoPanner === 'function') {
    let m = PANNERS.get(dest);
    if (!m) PANNERS.set(dest, (m = new Map()));
    let p = m.get(id);
    if (!p) {
      const sp = ctx.createStereoPanner();
      sp.pan.value = pan;
      sp.connect(dest);
      m.set(id, (p = sp));
    }
    out = p;
  }
  const v = vel;
  switch (id) {
    case 'kick':
      toneHit(ctx, out, t, 'sine', 150, 46, 0.09, 0.95 * v, 0.1);
      noiseHit(ctx, res, out, t, 0.18 * v, 0.004, 'lowpass', 3000);
      break;
    case 'chipKick':
      toneHit(ctx, out, t, 'triangle', 240, 42, 0.07, 0.9 * v, 0.07);
      break;
    case 'stomp':
      toneHit(ctx, out, t, 'sine', 120, 55, 0.07, 0.8 * v, 0.08);
      noiseHit(ctx, res, out, t, 0.35 * v, 0.03, 'lowpass', 500);
      break;
    case 'snare':
      toneHit(ctx, out, t, 'triangle', 200, 160, 0.04, 0.35 * v, 0.045);
      noiseHit(ctx, res, out, t, 0.5 * v, 0.055, 'highpass', 1300);
      break;
    case 'chipSnare':
      toneHit(ctx, out, t, 'square', 240, 120, 0.05, 0.12 * v, 0.03);
      noiseHit(ctx, res, out, t, 0.4 * v, 0.045, 'lowpass', 7000);
      break;
    case 'clap':
      for (const dt of [0, 0.011, 0.022]) noiseHit(ctx, res, out, t + dt, 0.35 * v, dt < 0.02 ? 0.006 : 0.06, 'bandpass', 1150, 1.4);
      break;
    case 'hat':
      noiseHit(ctx, res, out, t, 0.24 * v, 0.016, 'highpass', 7500);
      break;
    case 'chipHat':
      noiseHit(ctx, res, out, t, 0.18 * v, 0.012, 'highpass', 9000);
      break;
    case 'ohat':
      noiseHit(ctx, res, out, t, 0.18 * v, 0.09, 'highpass', 6800);
      break;
    case 'chipOhat':
      noiseHit(ctx, res, out, t, 0.14 * v, 0.06, 'highpass', 8000);
      break;
    case 'ride':
      noiseHit(ctx, res, out, t, 0.09 * v, 0.25, 'bandpass', 7000, 0.8);
      toneHit(ctx, out, t, 'sine', 2950, 2950, 0, 0.035 * v, 0.2);
      break;
    case 'crash':
      noiseHit(ctx, res, out, t, 0.28 * v, 0.45, 'highpass', 3800);
      break;
    case 'rim':
      toneHit(ctx, out, t, 'triangle', 1700, 1700, 0, 0.3 * v, 0.012);
      noiseHit(ctx, res, out, t, 0.15 * v, 0.008, 'bandpass', 3200, 2);
      break;
    case 'shaker':
      noiseHit(ctx, res, out, t, 0.11 * v, 0.03, 'highpass', 5500, 0.7, 0.012);
      break;
    case 'tamb':
      noiseHit(ctx, res, out, t, 0.16 * v, 0.05, 'highpass', 7500);
      noiseHit(ctx, res, out, t + 0.012, 0.08 * v, 0.06, 'bandpass', 9500, 5);
      break;
    case 'brush':
      noiseHit(ctx, res, out, t, 0.12 * v, 0.07, 'bandpass', 3000, 0.7, 0.02);
      break;
    case 'tomH':
    case 'tomM':
    case 'tomL': {
      const f = id === 'tomH' ? 190 : id === 'tomM' ? 135 : 95;
      toneHit(ctx, out, t, 'sine', f * 1.6, f, 0.08, 0.7 * v, 0.13);
      noiseHit(ctx, res, out, t, 0.08 * v, 0.02, 'lowpass', 2500);
      break;
    }
    case 'congaH':
    case 'congaL': {
      const f = id === 'congaH' ? 330 : 220;
      toneHit(ctx, out, t, 'sine', f * 1.25, f, 0.025, 0.55 * v, id === 'congaH' ? 0.07 : 0.1);
      noiseHit(ctx, res, out, t, 0.08 * v, 0.008, 'bandpass', 1800, 1.2);
      break;
    }
    case 'bongo':
      toneHit(ctx, out, t, 'sine', 560, 470, 0.02, 0.45 * v, 0.05);
      break;
    case 'wood':
      toneHit(ctx, out, t, 'sine', 950, 900, 0.01, 0.4 * v, 0.028);
      toneHit(ctx, out, t, 'triangle', 2600, 2600, 0, 0.06 * v, 0.012);
      break;
    case 'cowbell': {
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 800;
      bp.Q.value = 2.5;
      bp.connect(out);
      toneHit(ctx, bp, t, 'square', 562, 562, 0, 0.2 * v, 0.08);
      toneHit(ctx, bp, t, 'square', 845, 845, 0, 0.2 * v, 0.08);
      break;
    }
    case 'timp':
      toneHit(ctx, out, t, 'sine', 78, 70, 0.08, 0.9 * v, 0.45);
      toneHit(ctx, out, t, 'sine', 105, 105, 0, 0.3 * v, 0.3);
      noiseHit(ctx, res, out, t, 0.15 * v, 0.03, 'lowpass', 800);
      break;
    case 'triangle':
      toneHit(ctx, out, t, 'sine', 4200, 4200, 0, 0.06 * v, 0.45);
      toneHit(ctx, out, t, 'sine', 6150, 6150, 0, 0.03 * v, 0.3);
      break;
  }
}
