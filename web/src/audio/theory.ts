// Pure music-theory helpers shared by the song generator and the synth.
// No Web Audio here, so everything is testable in node.

/** Small seedable PRNG (mulberry32) with musical convenience helpers. */
export class Rng {
  private a: number;
  constructor(seed: number) {
    this.a = seed >>> 0;
  }
  next(): number {
    this.a = (this.a + 0x6d2b79f5) | 0;
    let t = Math.imul(this.a ^ (this.a >>> 15), 1 | this.a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  range(lo: number, hi: number): number {
    return lo + (hi - lo) * this.next();
  }
  int(lo: number, hi: number): number {
    return lo + Math.floor(this.next() * (hi - lo + 1));
  }
  chance(p: number): boolean {
    return this.next() < p;
  }
  pick<T>(arr: readonly T[]): T {
    return arr[Math.floor(this.next() * arr.length) % arr.length];
  }
  weighted<T>(items: readonly (readonly [T, number])[]): T {
    let total = 0;
    for (const [, w] of items) total += w;
    let r = this.next() * total;
    for (const [it, w] of items) {
      r -= w;
      if (r <= 0) return it;
    }
    return items[items.length - 1][0];
  }
}

/** FNV-1a string hash → 32-bit seed. */
export function hashSeed(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export const SCALES = {
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
  harmonicMinor: [0, 2, 3, 5, 7, 8, 11],
  majorPent: [0, 2, 4, 7, 9],
  minorPent: [0, 3, 5, 7, 10],
} as const;
export type ScaleName = keyof typeof SCALES;

export function isMinorScale(s: ScaleName): boolean {
  return SCALES[s][2] === 3;
}

export function mtof(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

const NOTE_PC: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
/** 'C4' → 60, 'F#3' → 54, 'Bb5' → 82 */
export function noteToMidi(name: string): number {
  const m = /^([A-G])([#b]?)(-?\d)$/.exec(name);
  if (!m) throw new Error(`bad note ${name}`);
  return NOTE_PC[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0) + (parseInt(m[3], 10) + 1) * 12;
}

/** A chord relative to the song's tonic. */
export interface Chord {
  /** root, semitones above the tonic (0..11) */
  root: number;
  /** intervals above the root, ascending, first is 0 */
  tones: number[];
}

export function chordPcs(c: Chord): number[] {
  return c.tones.map((t) => (c.root + t) % 12);
}

/**
 * Parse a progression token relative to a 7-note scale.
 *   "1" "4" "5"   diatonic triad on that degree
 *   "57" "27"     diatonic seventh chord
 *   "5M" "4m"     force major / minor triad
 *   "5D"          dominant seventh
 *   "4s"          sus4
 *   "b7" "b6"     borrowed major triad a semitone below the degree
 */
export function parseChord(tok: string, scale: readonly number[]): Chord {
  const m = /^(b?)([1-7])([MmDs]?)(7?)$/.exec(tok);
  if (!m) throw new Error(`bad chord token ${tok}`);
  const deg = parseInt(m[2], 10) - 1;
  const at = (i: number) => {
    const n = scale.length;
    return scale[(deg + i) % n] + 12 * Math.floor((deg + i) / n) - scale[deg];
  };
  let root = scale[deg];
  let tones: number[];
  if (m[1] === 'b') {
    root = (root + 11) % 12;
    tones = [0, 4, 7];
  } else if (m[3] === 'M') tones = [0, 4, 7];
  else if (m[3] === 'm') tones = [0, 3, 7];
  else if (m[3] === 'D') tones = [0, 4, 7, 10];
  else if (m[3] === 's') tones = [0, 5, 7];
  else tones = [0, at(2), at(4)];
  if (m[4] === '7' && m[3] !== 'D') tones = [...tones, m[3] === 'M' ? 11 : m[3] === 'm' ? 10 : at(6)];
  return { root, tones };
}

/** "1 6 4 5" or "1 4|5 6 5" (two chords in a bar). Returns one entry per bar. */
export function parseProgression(s: string, scale: readonly number[]): Chord[][] {
  return s
    .trim()
    .split(/\s+/)
    .map((bar) => bar.split('|').map((t) => parseChord(t, scale)));
}

/** Melody index → midi, in a scale extended over octaves. */
export function scaleMidi(tonic: number, scale: readonly number[], idx: number): number {
  const n = scale.length;
  const oct = Math.floor(idx / n);
  return tonic + 12 * oct + scale[((idx % n) + n) % n];
}

/** Nearest scale index whose midi is >= midi (rounded down when between). */
export function midiToScaleIdx(tonic: number, scale: readonly number[], midi: number): number {
  let best = 0;
  let bestD = Infinity;
  const guess = Math.round(((midi - tonic) / 12) * scale.length);
  for (let i = guess - scale.length; i <= guess + scale.length; i++) {
    const d = Math.abs(scaleMidi(tonic, scale, i) - midi);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

/**
 * Parse a hand-written line: "G4:2 C5:2 r:4 | ..." where the number after ':'
 * is the length in 16th steps. '|' marks bar lines and is validated.
 */
export function parseLine(src: string, stepsPerBar: number): { step: number; note: number; len: number }[] {
  const out: { step: number; note: number; len: number }[] = [];
  let step = 0;
  for (const tok of src.trim().split(/\s+/)) {
    if (tok === '|') {
      if (step % stepsPerBar !== 0) throw new Error(`bar line at step ${step} in "${src.slice(0, 40)}…"`);
      continue;
    }
    const [n, l] = tok.split(':');
    const len = parseInt(l, 10);
    if (!(len > 0)) throw new Error(`bad length in ${tok}`);
    if (n !== 'r') out.push({ step, note: noteToMidi(n), len });
    step += len;
  }
  if (step % stepsPerBar !== 0) throw new Error(`line does not fill its bars (${step} steps)`);
  return out;
}
