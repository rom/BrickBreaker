// Step-sequencer playback of generated songs. The engine owns one timer that
// calls tick() on every live TrackPlayer; each player schedules its events a
// little ahead of AudioContext.currentTime (classic "two clocks" lookahead),
// so tempo never drifts and loops are seamless.

import { PATCHES, type Resources, playDrum, playNote } from './instruments';
import {
  CHANNELS,
  type ChannelId,
  type MusicEvent,
  type Song,
  getSong,
} from './songs';

export { allTrackIds, getSong, trackForLevel, styleForLevel, SPECIAL_TRACKS } from './songs';
export type { Song } from './songs';

export interface MusicBuses {
  /** dry music bus (pre master filter) */
  music: AudioNode;
  /** shared reverb input */
  reverb: AudioNode;
}

interface Channel {
  input: GainNode;
}

export class TrackPlayer {
  readonly id: string;
  readonly song: Song;
  private readonly ctx: BaseAudioContext;
  private readonly res: Resources;
  private readonly dry: GainNode;
  private readonly wet: GainNode;
  private readonly delay: DelayNode;
  private readonly chans = {} as Record<ChannelId, Channel>;
  private readonly byStep: MusicEvent[][][];
  private readonly extra: AudioScheduledSourceNode[] = [];
  private orderPos = 0;
  private step = 0;
  private nextTime: number;
  private bpm: number;
  private stopTime = Infinity;
  private readonly solo?: ChannelId[];
  disposed = false;

  constructor(
    ctx: BaseAudioContext,
    res: Resources,
    buses: MusicBuses,
    id: string,
    start: number,
    fadeIn: number,
    /** debug: only these channels are audible */
    solo?: ChannelId[],
  ) {
    this.ctx = ctx;
    this.res = res;
    this.id = id;
    this.song = getSong(id);
    this.bpm = this.song.bpm;
    this.nextTime = start;
    this.solo = solo;
    const s = this.song;

    this.dry = ctx.createGain();
    this.wet = ctx.createGain();
    for (const g of [this.dry, this.wet]) {
      g.gain.setValueAtTime(fadeIn > 0 ? 0 : 1, start);
      if (fadeIn > 0) g.gain.linearRampToValueAtTime(1, start + fadeIn);
    }
    this.dry.connect(buses.music);
    this.wet.connect(buses.reverb);

    // tempo-synced feedback echo for leads / arps
    this.delay = ctx.createDelay(2);
    this.delay.delayTime.value = this.delaySeconds();
    const fb = ctx.createGain();
    fb.gain.value = 0.32;
    const damp = ctx.createBiquadFilter();
    damp.type = 'lowpass';
    damp.frequency.value = 2800;
    this.delay.connect(damp).connect(fb).connect(this.delay);
    damp.connect(this.dry);

    for (const ch of CHANNELS) {
      const mix = s.mix[ch];
      const input = ctx.createGain();
      input.gain.value = solo && !solo.includes(ch) ? 0 : mix.gain;
      let node: AudioNode = input;
      const trem = ch !== 'drums' ? PATCHES[s.instruments[ch]].trem : undefined;
      if (trem) {
        // one tremolo LFO for the whole channel (organ leslie, vibes motor, surf amp)
        const tg = ctx.createGain();
        tg.gain.value = 1 - trem.depth / 2;
        const lfo = ctx.createOscillator();
        lfo.frequency.value = trem.rate;
        const lg = ctx.createGain();
        lg.gain.value = trem.depth / 2;
        lfo.connect(lg).connect(tg.gain);
        lfo.start(start);
        this.extra.push(lfo);
        input.connect(tg);
        node = tg;
      }
      if (mix.pan && typeof ctx.createStereoPanner === 'function') {
        const p = ctx.createStereoPanner();
        p.pan.value = mix.pan;
        node.connect(p);
        node = p;
      }
      node.connect(this.dry);
      if (mix.reverb > 0) {
        const send = ctx.createGain();
        send.gain.value = mix.reverb * s.reverb;
        node.connect(send).connect(this.wet);
      }
      if (mix.delay > 0) {
        const send = ctx.createGain();
        send.gain.value = mix.delay;
        node.connect(send).connect(this.delay);
      }
      this.chans[ch] = { input };
    }

    if (s.crackle) {
      const src = ctx.createBufferSource();
      src.buffer = res.crackle;
      src.loop = true;
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 900;
      const g = ctx.createGain();
      g.gain.value = 0.09;
      src.connect(hp).connect(g).connect(this.dry);
      src.start(start);
      this.extra.push(src);
    }

    // bucket events by step for O(1) lookup while scheduling
    this.byStep = s.sections.map((sec) => {
      const arr: MusicEvent[][] = Array.from({ length: sec.bars * s.stepsPerBar }, () => []);
      for (const e of sec.events) if (e.step >= 0 && e.step < arr.length) arr[e.step].push(e);
      return arr;
    });
  }

  private delaySeconds() {
    return Math.min(1.9, (this.song.delayBeats * 60) / this.bpm);
  }

  get stepDur() {
    return 60 / this.bpm / 4;
  }

  /** Schedule everything up to `until` (AudioContext time). */
  tick(until: number, intensity: number) {
    if (this.disposed) return;
    const now = this.ctx.currentTime;
    // fell behind (tab throttled / context resumed late): skip ahead, never burst
    if (this.nextTime < now - 0.2) this.nextTime = now + 0.05;
    const s = this.song;
    while (this.nextTime < until && this.nextTime < this.stopTime) {
      const secIdx = s.order[this.orderPos];
      const events = this.byStep[secIdx][this.step];
      const sd = this.stepDur;
      let t = this.nextTime;
      if (s.swing > 0) {
        if (s.swingUnit === 16 && this.step % 2 === 1) t += (s.swing * sd) / 3;
        else if (s.swingUnit === 8 && this.step % 4 === 2) t += (s.swing * 2 * sd) / 3;
      }
      for (const e of events) {
        if (e.layer === 1 && intensity < 0.4) continue;
        if (e.layer === 2 && intensity < 0.75) continue;
        if (this.solo && !this.solo.includes(e.ch)) continue;
        if (e.ch === 'drums') playDrum(this.ctx, this.res, this.chans.drums.input, e.drum, t, e.vel);
        else {
          const inst = e.inst ?? s.instruments[e.ch];
          playNote(this.ctx, this.res, this.chans[e.ch].input, inst, t, e.note, e.len * sd * s.legato, e.vel);
        }
      }
      this.advance();
    }
  }

  private advance() {
    const s = this.song;
    this.nextTime += this.stepDur;
    this.step++;
    const sec = s.sections[s.order[this.orderPos]];
    if (this.step >= sec.bars * s.stepsPerBar) {
      this.step = 0;
      this.orderPos++;
      if (this.orderPos >= s.order.length) {
        this.orderPos = s.loopFrom;
        if (s.tempoRamp) {
          this.bpm = Math.min(s.maxBpm ?? 999, this.bpm * s.tempoRamp);
          this.delay.delayTime.setValueAtTime(this.delaySeconds(), this.nextTime);
        }
      }
    }
  }

  /** Fade out from `t` and stop scheduling after the fade. */
  fadeOut(t: number, fade: number) {
    const end = t + Math.max(0.02, fade);
    for (const g of [this.dry, this.wet]) {
      g.gain.cancelScheduledValues(t);
      g.gain.setValueAtTime(g.gain.value, t);
      g.gain.linearRampToValueAtTime(0, end);
    }
    this.stopTime = Math.min(this.stopTime, end);
    for (const src of this.extra) {
      try {
        src.stop(end + 0.05);
      } catch {
        /* already stopped */
      }
    }
    return end;
  }

  /** Drop every connection (call after the fade + tail). */
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    for (const src of this.extra) {
      try {
        src.stop();
      } catch {
        /* ignore */
      }
    }
    try {
      this.dry.disconnect();
      this.wet.disconnect();
      this.delay.disconnect();
    } catch {
      /* ignore */
    }
  }

  /** current position, for UIs / tests */
  get position() {
    return { orderPos: this.orderPos, step: this.step, bpm: this.bpm };
  }
}
