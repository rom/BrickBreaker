// Audio lab: live playback of every track / sfx plus offline render helpers
// used by the headless check (window.renderTrack / window.renderSfx).
import { AudioEngine, audio, trackTitleKey } from '../../src/audio/audio';
import { resources } from '../../src/audio/instruments';
import { TrackPlayer } from '../../src/audio/music';
import { SFX_NAMES } from '../../src/audio/sfx';
import { type ChannelId, allTrackIds, getSong } from '../../src/audio/songs';
import { musicStrings } from '../../src/i18n/music';
import type { SfxName } from '../../src/game/types';

const $ = (id: string) => document.getElementById(id)!;

for (const id of allTrackIds()) {
  const b = document.createElement('button');
  b.textContent = id;
  b.title = musicStrings.en[trackTitleKey(id)] ?? '';
  b.onclick = () => {
    audio.unlock();
    audio.playMusic(id, { fade: 1 });
    document.querySelectorAll('#tracks button').forEach((x) => x.classList.toggle('on', x === b));
    const s = getSong(id);
    $('now').textContent = `${musicStrings.en[trackTitleKey(id)]} / ${musicStrings.sv[trackTitleKey(id)]}`;
    $('info').textContent = `${s.variant} ${s.bpm} bpm, ${s.beatsPerBar}/4, tonic ${s.tonic}, ${s.scale}, swing ${s.swing}\n${JSON.stringify(s.instruments)}\n${s.order
      .map((i) => `${s.sections[i].name}:${s.sections[i].bars}`)
      .join(' ')}`;
  };
  $('tracks').appendChild(b);
}
for (const n of SFX_NAMES) {
  const b = document.createElement('button');
  b.textContent = n;
  b.onclick = () => {
    audio.unlock();
    audio.sfx(n, { pitch: +($('pitch') as HTMLInputElement).value, pan: +($('pan') as HTMLInputElement).value });
  };
  $('sfx').appendChild(b);
}
$('stop').onclick = () => audio.stopMusic(1);
($('intensity') as HTMLInputElement).oninput = (e) => audio.setMusicIntensity(+(e.target as HTMLInputElement).value);

// ---------------------------------------------------------------- offline checks
interface Stats {
  peak: number;
  rms: number;
  rmsDb: number;
  peakDb: number;
  minWindowRms: number;
  maxWindowRms: number;
  clipped: number;
  /** rms over the 0.5 s windows that are not silent */
  activeDb: number;
  dc: number;
  lrCorr: number;
}

function stats(buf: AudioBuffer, skip = 0): Stats {
  const L = buf.getChannelData(0);
  const R = buf.numberOfChannels > 1 ? buf.getChannelData(1) : L;
  const from = Math.floor(skip * buf.sampleRate);
  let peak = 0;
  let sum = 0;
  let dc = 0;
  let clipped = 0;
  let lr = 0;
  let ll = 0;
  let rr = 0;
  const win = Math.floor(buf.sampleRate * 0.5);
  let wsum = 0;
  let wn = 0;
  let minW = Infinity;
  let maxW = 0;
  let act = 0;
  let actN = 0;
  for (let i = from; i < L.length; i++) {
    const a = L[i];
    const b = R[i];
    const m = Math.max(Math.abs(a), Math.abs(b));
    if (m > peak) peak = m;
    if (m >= 0.999) clipped++;
    sum += (a * a + b * b) / 2;
    dc += (a + b) / 2;
    lr += a * b;
    ll += a * a;
    rr += b * b;
    wsum += (a * a + b * b) / 2;
    if (++wn === win) {
      const r = Math.sqrt(wsum / win);
      minW = Math.min(minW, r);
      maxW = Math.max(maxW, r);
      if (r > 0.001) {
        act += r * r;
        actN++;
      }
      wsum = 0;
      wn = 0;
    }
  }
  const n = L.length - from;
  const rms = Math.sqrt(sum / n);
  return {
    peak,
    rms,
    rmsDb: 20 * Math.log10(rms + 1e-9),
    peakDb: 20 * Math.log10(peak + 1e-9),
    minWindowRms: minW,
    maxWindowRms: maxW,
    clipped,
    activeDb: 10 * Math.log10(act / Math.max(1, actN) + 1e-18),
    dc: dc / n,
    lrCorr: lr / Math.sqrt(ll * rr + 1e-12),
  };
}

/**
 * Render with the real lookahead pattern: suspend the offline context every
 * 0.2 s and schedule only what is due (pre-scheduling a whole song makes
 * browsers carry thousands of not-yet-started nodes and is quadratic).
 */
async function renderIncremental(ctx: OfflineAudioContext, seconds: number, tick: (until: number) => void): Promise<AudioBuffer> {
  const step = 0.2;
  tick(step + 0.15);
  for (let t = step; t < seconds - 0.05; t += step) {
    const at = Math.round(t * 1000) / 1000;
    void ctx.suspend(at).then(() => {
      tick(at + step + 0.15);
      void ctx.resume();
    });
  }
  return ctx.startRendering();
}

async function renderTrack(id: string, seconds = 20, intensity = 0): Promise<Stats & { ms: number }> {
  const t0 = performance.now();
  const sr = 44100;
  const ctx = new OfflineAudioContext(2, sr * seconds, sr);
  const eng = new AudioEngine();
  eng.attachContext(ctx);
  eng.setVolumes({ master: 1, music: 1, sfx: 1 });
  eng.setMusicIntensity(intensity);
  eng.playMusic(id, { fade: 0 });
  const buf = await renderIncremental(ctx, seconds, (u) => eng.tick(u));
  lastBuffer = buf;
  return { ...stats(buf, 1), ms: Math.round(performance.now() - t0) };
}

/** raw (no master bus) level of each channel of a track */
async function renderStems(id: string, seconds = 40, intensity = 0): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const ch of ['lead', 'counter', 'bass', 'chords', 'arp', 'drums'] as ChannelId[]) {
    const sr = 44100;
    const ctx = new OfflineAudioContext(2, sr * seconds, sr);
    const res = resources(ctx);
    const bus = ctx.createGain();
    bus.connect(ctx.destination);
    const rev = ctx.createGain();
    const p = new TrackPlayer(ctx, res, { music: bus, reverb: rev }, id, 0, 0, [ch]);
    const t0 = performance.now();
    const buf = await renderIncremental(ctx, seconds, (u) => p.tick(u, intensity));
    out[ch] = Math.round(stats(buf).activeDb * 10) / 10;
    out[ch + 'Ms'] = Math.round(performance.now() - t0);
  }
  return out;
}

async function renderSfx(name: SfxName, pitch = 1): Promise<Stats & { tail: number }> {
  const sr = 44100;
  const ctx = new OfflineAudioContext(2, sr * 3, sr);
  const eng = new AudioEngine();
  eng.attachContext(ctx);
  eng.setVolumes({ master: 1, music: 1, sfx: 1 });
  eng.sfx(name, { pitch, pan: 0.3 });
  const buf = await ctx.startRendering();
  // last sample above -60 dB = effective length
  const d = buf.getChannelData(0);
  let tail = 0;
  for (let i = d.length - 1; i >= 0; i--)
    if (Math.abs(d[i]) > 0.001) {
      tail = i / sr;
      break;
    }
  lastBuffer = buf;
  return { ...stats(buf), tail };
}

let lastBuffer: AudioBuffer | null = null;
/** 16-bit WAV of the last render, base64 (for saving / inspection) */
function lastWav(): string {
  const b = lastBuffer!;
  const n = b.length;
  const view = new DataView(new ArrayBuffer(44 + n * 4));
  const w = (o: number, s: string) => [...s].forEach((c, i) => view.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF');
  view.setUint32(4, 36 + n * 4, true);
  w(8, 'WAVE');
  w(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 2, true);
  view.setUint32(24, b.sampleRate, true);
  view.setUint32(28, b.sampleRate * 4, true);
  view.setUint16(32, 4, true);
  view.setUint16(34, 16, true);
  w(36, 'data');
  view.setUint32(40, n * 4, true);
  const L = b.getChannelData(0);
  const R = b.getChannelData(1);
  for (let i = 0; i < n; i++) {
    view.setInt16(44 + i * 4, Math.max(-1, Math.min(1, L[i])) * 32767, true);
    view.setInt16(46 + i * 4, Math.max(-1, Math.min(1, R[i])) * 32767, true);
  }
  let s = '';
  const bytes = new Uint8Array(view.buffer);
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

Object.assign(window, { audio, renderTrack, renderSfx, renderStems, lastWav, allTrackIds, SFX_NAMES });

/** loudness of one instrument playing a standard pattern (for patch calibration) */
async function renderInstrument(inst: string, base = 60, long = false): Promise<number> {
  const sr = 44100;
  const seconds = 4;
  const ctx = new OfflineAudioContext(2, sr * seconds, sr);
  const res = resources(ctx);
  const { playNote } = await import('../../src/audio/instruments');
  const triad = [0, 4, 7, 12];
  if (long) {
    for (let k = 0; k < 4; k++) for (const n of [0, 4, 7]) playNote(ctx, res, ctx.destination, inst as never, k, base + n + (k % 2) * 5, 0.95, 0.8);
  } else {
    for (let k = 0; k < 16; k++) playNote(ctx, res, ctx.destination, inst as never, k * 0.25, base + triad[k % 4], 0.22, 0.8);
  }
  const buf = await ctx.startRendering();
  return Math.round(stats(buf).activeDb * 10) / 10;
}
Object.assign(window, { renderInstrument });

/** CPU benchmark: render `n` notes per second of an instrument for `seconds` */
async function benchInstrument(inst: string, n = 16, seconds = 10, dur = 0.2): Promise<number> {
  const { playNote, PATCHES } = await import('../../src/audio/instruments');
  void PATCHES;
  const sr = 44100;
  const ctx = new OfflineAudioContext(2, sr * seconds, sr);
  const res = resources(ctx);
  const g = ctx.createGain();
  g.connect(ctx.destination);
  for (let k = 0; k < n * seconds; k++) playNote(ctx, res, g, inst as never, k / n, 60 + (k % 5), dur, 0.8);
  const t0 = performance.now();
  await ctx.startRendering();
  return Math.round(performance.now() - t0);
}
async function patches() {
  return (await import('../../src/audio/instruments')).PATCHES;
}
Object.assign(window, { benchInstrument, patches });

async function benchTrack(id: string, ch: ChannelId[], seconds = 10): Promise<{ ms: number; notes: number }> {
  const sr = 44100;
  const ctx = new OfflineAudioContext(2, sr * seconds, sr);
  const res = resources(ctx);
  const bus = ctx.createGain();
  bus.connect(ctx.destination);
  const rev = ctx.createGain();
  rev.connect(ctx.destination);
  let notes = 0;
  const orig = ctx.createOscillator.bind(ctx);
  (ctx as unknown as { createOscillator: () => OscillatorNode }).createOscillator = () => {
    notes++;
    return orig();
  };
  const p = new TrackPlayer(ctx, res, { music: bus, reverb: rev }, id, 0, 0, ch);
  const t0 = performance.now();
  await renderIncremental(ctx, seconds, (u) => p.tick(u, 0));
  return { ms: Math.round(performance.now() - t0), notes };
}
Object.assign(window, { benchTrack });
