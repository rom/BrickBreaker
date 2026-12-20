// Deterministic song generator. Every track id maps to a Song: plain data
// (sections of note / drum events on a 16th-note grid) that the music player
// schedules with Web Audio. Nothing in here touches Web Audio, so it is fully
// testable in node and identical on every machine.

import {
  type Chord,
  type ScaleName,
  Rng,
  SCALES,
  chordPcs,
  hashSeed,
  isMinorScale,
  midiToScaleIdx,
  parseLine,
  parseProgression,
  scaleMidi,
} from './theory';

// ---------------------------------------------------------------------------
// Data model
// ---------------------------------------------------------------------------

export type ChannelId = 'lead' | 'counter' | 'bass' | 'chords' | 'arp' | 'drums';
export type MelodicChannel = Exclude<ChannelId, 'drums'>;
export const CHANNELS: ChannelId[] = ['lead', 'counter', 'bass', 'chords', 'arp', 'drums'];
export const MELODIC_CHANNELS: MelodicChannel[] = ['lead', 'counter', 'bass', 'chords', 'arp'];

export const DRUMS = [
  'kick', 'snare', 'clap', 'hat', 'ohat', 'ride', 'crash', 'rim', 'shaker', 'tamb', 'tomL', 'tomM', 'tomH',
  'congaL', 'congaH', 'bongo', 'wood', 'cowbell', 'timp', 'triangle', 'stomp', 'brush',
  'chipKick', 'chipSnare', 'chipHat', 'chipOhat',
] as const;
export type DrumId = (typeof DRUMS)[number];

export const INSTRUMENTS = [
  // melodic leads
  'pulseLead', 'squareLead', 'sawLead', 'fmKeys', 'vibes', 'organ', 'calliope', 'fiddle', 'nylon', 'marimba',
  'kalimba', 'steelDrum', 'surfGuitar', 'flute', 'whistle', 'brass', 'trombone', 'clarinet', 'accordion', 'glock', 'harp',
  // bass
  'chipBass', 'synthBass', 'upright', 'tuba', 'fingerBass', 'subBass',
  // pads / comping
  'pulsePad', 'strings', 'choir', 'organPad', 'darkPad', 'skank', 'tremGuitar', 'pizz', 'harmonium',
  // arps
  'chipArp',
] as const;
export type InstrumentId = (typeof INSTRUMENTS)[number];

export interface NoteEvent {
  ch: MelodicChannel;
  /** 16th step inside the section */
  step: number;
  /** midi note */
  note: number;
  /** length in steps */
  len: number;
  /** 0..1 */
  vel: number;
  /** 0 = always, 1 = intensity >= 0.4, 2 = intensity >= 0.75 */
  layer: number;
  /** play with this instrument instead of the channel's */
  inst?: InstrumentId;
}
export interface DrumEvent {
  ch: 'drums';
  step: number;
  drum: DrumId;
  vel: number;
  layer: number;
}
export type MusicEvent = NoteEvent | DrumEvent;

export interface ChordSpan {
  step: number;
  len: number;
  chord: Chord;
}

export interface Section {
  name: string;
  bars: number;
  chords: ChordSpan[];
  events: MusicEvent[];
}

export interface ChannelMix {
  gain: number;
  pan: number;
  reverb: number;
  delay: number;
}

export interface Song {
  id: string;
  style: string;
  variant: string;
  bpm: number;
  beatsPerBar: 3 | 4;
  stepsPerBar: number;
  /** 0..1 (1 = full triplet feel) */
  swing: number;
  /** which off-beats are swung: 16 = odd 16ths, 8 = off-beat 8ths */
  swingUnit: 8 | 16;
  /** midi of the tonic (key) */
  tonic: number;
  scale: ScaleName;
  melodyScale: ScaleName;
  instruments: Record<MelodicChannel, InstrumentId>;
  mix: Record<ChannelId, ChannelMix>;
  sections: Section[];
  /** play order (indices into sections) */
  order: number[];
  /** index into `order` where the loop restarts */
  loopFrom: number;
  /** multiply bpm by this each time the loop restarts (survival) */
  tempoRamp?: number;
  maxBpm?: number;
  /** lo-fi vinyl crackle bed */
  crackle?: boolean;
  /** reverb send scale and length (seconds) */
  reverb: number;
  /** feedback delay time in beats */
  delayBeats: number;
  /** note articulation (fraction of the written length that sounds) */
  legato: number;
}

// ---------------------------------------------------------------------------
// Track list
// ---------------------------------------------------------------------------

export const LEVEL_COUNT = 40;
export const BOSS_LEVELS = [10, 20, 30];
export const MEGABOSS_LEVEL = 40;
export const SPECIAL_TRACKS = ['title', 'boss', 'megaboss', 'victory', 'gameover', 'cutscene', 'survival'] as const;

/** every playable track id */
export function allTrackIds(): string[] {
  const out: string[] = [...SPECIAL_TRACKS];
  for (let n = 1; n <= LEVEL_COUNT; n++) {
    if (!BOSS_LEVELS.includes(n) && n !== MEGABOSS_LEVEL) out.push(`level-${n}`);
  }
  return out;
}

export function trackForLevel(level: number): string {
  const n = Math.floor(level);
  if (n === MEGABOSS_LEVEL) return 'megaboss';
  if (BOSS_LEVELS.includes(n)) return 'boss';
  if (n >= 1 && n < LEVEL_COUNT) return `level-${n}`;
  // endless / out of range: wrap onto the regular level tracks
  let m = ((((n - 1) % 39) + 39) % 39) + 1;
  if (BOSS_LEVELS.includes(m)) m -= 1;
  return `level-${m}`;
}

export type StyleName =
  | 'arcade' | 'gameRoom' | 'livingRoom' | 'amusementPark' | 'beach' | 'woods' | 'jungle';

/** Scene style per level (levels 36-39 are the "grand tour" remixes). */
export function styleForLevel(n: number): { style: StyleName; remix: boolean } {
  if (n <= 5) return { style: 'arcade', remix: false };
  if (n <= 10) return { style: 'gameRoom', remix: false };
  if (n <= 15) return { style: 'livingRoom', remix: false };
  if (n <= 20) return { style: 'amusementPark', remix: false };
  if (n <= 25) return { style: 'beach', remix: false };
  if (n <= 30) return { style: 'woods', remix: false };
  if (n <= 35) return { style: 'jungle', remix: false };
  const tour: StyleName[] = ['arcade', 'livingRoom', 'beach', 'woods'];
  return { style: tour[(n - 36) % 4], remix: true };
}

// ---------------------------------------------------------------------------
// Style vocabulary
// ---------------------------------------------------------------------------

type BassStyle =
  | 'pump8' | 'octave8' | 'rootFifth' | 'walking' | 'funk' | 'bossa' | 'oompah' | 'reggae' | 'boogie'
  | 'polska' | 'tribal' | 'gallop' | 'halves' | 'whole';
type CompStyle =
  | 'pad' | 'offbeat8' | 'funk' | 'charleston' | 'bossa' | 'waltz' | 'skank' | 'strum8' | 'broken' | 'quarters'
  | 'march' | 'none';
type ArpStyle = 'up16' | 'updown16' | 'up8' | 'broken8' | 'tresillo' | 'waltz8' | 'none';
type CellName = 'q' | 'ee' | 'dot' | 'ess' | 'sse' | 'ssss' | 'off' | 'rest' | 'h' | 'syn' | 'dq' | 'tres' | 'dh';
type Groove = Partial<Record<DrumId, string>>;

interface DrumKit {
  main: Groove[];
  alt: Groove[];
  sparse: Groove;
  layer: Groove;
  fill: [DrumId, DrumId, DrumId];
  crash: DrumId | null;
  /** level trim for this kit */
  gain?: number;
}

interface Variant {
  name: string;
  beats: 3 | 4;
  bpm: [number, number];
  swing: [number, number];
  swingUnit: 8 | 16;
  modes: ScaleName[];
  progA: string[];
  progB: string[];
  lead: InstrumentId[];
  counter: InstrumentId[];
  bass: InstrumentId[];
  chords: InstrumentId[];
  arp: InstrumentId[];
  bassStyle: BassStyle[];
  comp: CompStyle[];
  arpStyle: ArpStyle[];
  kit: DrumKit;
  cells: [CellName, number][];
  /** probability the melody uses the pentatonic subset */
  pent: number;
  /** semitone shift of the lead range */
  leadShift?: number;
  counterRhythm: 'half' | 'whole' | 'dotted';
  mix?: Partial<Record<ChannelId, Partial<ChannelMix>>>;
  reverb: number;
  crackle?: boolean;
  legato?: number;
  /** cadence bar rhythms for the end of a phrase (in steps) */
  cadence?: [number, number][][];
}

const CELLS: Record<CellName, { span: number; n: [number, number][] }> = {
  q: { span: 1, n: [[0, 4]] },
  ee: { span: 1, n: [[0, 2], [2, 2]] },
  dot: { span: 1, n: [[0, 3], [3, 1]] },
  ess: { span: 1, n: [[0, 2], [2, 1], [3, 1]] },
  sse: { span: 1, n: [[0, 1], [1, 1], [2, 2]] },
  ssss: { span: 1, n: [[0, 1], [1, 1], [2, 1], [3, 1]] },
  off: { span: 1, n: [[2, 2]] },
  rest: { span: 1, n: [] },
  h: { span: 2, n: [[0, 8]] },
  syn: { span: 2, n: [[0, 2], [2, 4], [6, 2]] },
  dq: { span: 2, n: [[0, 6], [6, 2]] },
  tres: { span: 2, n: [[0, 3], [3, 3], [6, 2]] },
  dh: { span: 3, n: [[0, 12]] },
};

// --- progression banks -----------------------------------------------------
const POP_A = ['1 5 6 4', '1 6 4 5', '6 4 1 5', '1 4 6 5', '1 3 4 5', '1 4 1 5', '4 1 5 6', '1 5 4 5'];
const POP_B = ['4 5 3 6', '4 1 4 5', '6 4 5 5', '2 5 1 6', '4 4 1 1', '6 5 4 5'];
const MIX_A = ['1 b7 4 1', '1 1 b7 4', '1 4 b7 4', '1 b7 1 5'];
const MINOR_A = ['1 6 3 7', '1 4 7 3', '1 7 6 7', '1 6 4 5', '1 4 6 5', '6 7 1 1', '1 3 7 6'];
const MINOR_B = ['6 7 1 1', '4 4 1 1', '6 3 7 1', '4 5 1 1', '4 7 3 6', '6 6 7 7'];
const DORIAN_A = ['1 4 1 4', '1 7 4 1', '17 47 17 47', '1 2 1 7', '1 4 7 1'];
const JAZZ_A = ['27 57 17 67', '17 67 27 57', '47 37 27 57', '17 47 37 67', '17 27 37 47'];
const JAZZ_B = ['47 47 37 67', '27 57 17 17', '67 27 57 17', '47 57 37 67'];
const BOSSA_A = ['17 17 27 57', '17 47 37 67', '27 57 17 47', '17 67 27 57'];
const BOSSA_B = ['47 47 37 67', '27 27 17 17', '47 57 37 67'];
const LOFI_A = ['17 47 17 47', '17 67 47 57', '67 47 17 57', '17 37 47 47'];
const WALTZ_A = ['1 1 5 5 5 5 1 1', '1 4 1 5', '1 1 4 4 5 5 1 1', '1 6 2 5', '1 5 1 5'];
const WALTZ_B = ['4 4 1 1 2 5 1 1', '6 6 2 2 5 5 1 1', '4 1 5 1'];
const FOLK_A = ['1 7 6 7', '1 1 7 7 6 6 5 5', '1 3 7 1', '1 4 7 1', '1 7 1 5'];
const FOLK_B = ['3 7 1 1', '6 7 1 5', '3 3 7 7 6 6 5 5', '4 7 3 1'];
const DORIAN_FOLK_A = ['1 7 1 7', '1 4 1 7', '1 1 4 4 1 1 7 7'];
const SURF_A = ['1 b7 4 1', '1 4 5 4', '1 6 4 5', '1 1 4 4 5 4 1 5'];
const SURF_MIN_A = ['1 6 7 1', '1 4 1 5', '1 7 6 5'];
const REGGAE_A = ['1 4 1 4', '1 5 4 5', '1 4 5 4', '1 6 4 5', '1 b7 4 4'];
const HARM_A = ['1 6 4 5', '1 1 6 5', '1 4 1 5', '1 b2 1 5', '6 4 5 1'];
const HARM_B = ['6 4 1 5', '4 5 1 6', '4 4 5 5', '6 b2 5 5'];

// --- drum kits ---------------------------------------------------------------
const CHIP_KIT: DrumKit = {
  main: [
    { chipKick: 'X.......X.x.....', chipSnare: '....X.......X...', chipHat: 'x.o.x.o.x.o.x.o.' },
    { chipKick: 'X..x..X...X.....', chipSnare: '....X.......X..o', chipHat: 'xoxoxoxoxoxoxoxo' },
    { chipKick: 'X...X...X...X...', chipSnare: '....X.......X...', chipOhat: '..x...x...x...x.' },
  ],
  alt: [
    { chipKick: 'X.........X.....', chipSnare: '........X.......', chipHat: 'x.x.x.x.x.x.x.x.' },
    { chipKick: 'X.....x.X.......', chipSnare: '....X.......X...', chipOhat: 'x...x...x...x...', chipHat: '..o...o...o...o.' },
  ],
  sparse: { chipKick: 'X.......X.......', chipHat: '..o...o...o...o.' },
  layer: { chipHat: '.g.g.g.g.g.g.g.g', tamb: '....o.......o...' },
  fill: ['chipSnare', 'chipSnare', 'chipKick'],
  crash: 'crash',
};
const FUNK_KIT: DrumKit = {
  main: [
    { kick: 'X......x..X.....', snare: '....X..g.g..X..g', hat: 'xoxoxoxoxoxoxoxo' },
    { kick: 'X..x....X.x.....', snare: '....X.......X...', hat: 'x.x.x.x.x.x.xox.', ohat: '..............x.' },
  ],
  alt: [
    { kick: 'X.....x...X.....', snare: '....X.......X...', cowbell: 'x...x...x...x...', hat: '..x...x...x...x.' },
    { kick: 'X......x..X.....', clap: '....X.......X...', ride: 'x.x.x.x.x.x.x.x.' },
  ],
  sparse: { kick: 'X.........X.....', hat: 'x.o.x.o.x.o.x.o.' },
  layer: { tamb: 'g.g.x.g.g.g.x.g.', ohat: '..x.......x.....' },
  fill: ['tomH', 'tomM', 'tomL'],
  crash: 'crash',
};
const LOUNGE_KIT: DrumKit = {
  main: [{ ride: 'X...x.o.X...x.o.', kick: 'g.......g.......', hat: '....o.......o...', rim: '............g...' }],
  alt: [{ ride: 'X...x.o.X...x.o.', kick: 'g.....g.........', hat: '....o.......o...', brush: 'g.g.g.g.g.g.g.g.' }],
  sparse: { ride: 'x...x...x...x...', hat: '....o.......o...' },
  layer: { snare: '......g.......g.' },
  fill: ['snare', 'tomM', 'tomL'],
  crash: 'crash',
  gain: 1.4,
};
const BOSSA_KIT: DrumKit = {
  main: [{ kick: 'x.....o.x.....o.', rim: 'x..x..x...x..x..', shaker: 'xgogxgogxgogxgog' }],
  alt: [{ kick: 'x.....o.x.....o.', rim: 'x..x..x...x..x....x..x...x..x...', shaker: 'xgogxgogxgogxgog', ride: '....g.......g...' }],
  sparse: { shaker: 'xgogxgogxgogxgog', kick: 'x.......x.......' },
  layer: { hat: 'g.g.g.g.g.g.g.g.' },
  fill: ['rim', 'tomM', 'tomL'],
  crash: null,
};
const LOFI_KIT: DrumKit = {
  main: [
    { kick: 'X......x..X.....', snare: '....x.......x...', hat: 'x.o.x.oox.o.x.o.' },
    { kick: 'X.........x..x..', snare: '....x.......x...', hat: 'x.x.x.x.x.x.x.x.' },
  ],
  alt: [{ kick: 'X......x..x.....', rim: '....x.......x...', shaker: 'x.o.x.o.x.o.x.o.' }],
  sparse: { kick: 'X.........x.....', hat: 'x...x...x...x...' },
  layer: { shaker: 'g.g.g.g.g.g.g.g.' },
  fill: ['snare', 'snare', 'kick'],
  crash: null,
};
const WALTZ_KIT: DrumKit = {
  main: [
    { kick: 'X...........', snare: '....o...o...', triangle: 'x...........' },
    { kick: 'X.......o...', snare: '....x...x...', hat: 'x.o.x.o.x.o.' },
  ],
  alt: [{ kick: 'X...........', tamb: '....x...x...', hat: '..o...o...o.' }],
  sparse: { kick: 'X...........', triangle: '....o.......' },
  layer: { tamb: 'g.g.g.g.g.g.' },
  fill: ['snare', 'snare', 'tomL'],
  crash: 'crash',
};
const MARCH_KIT: DrumKit = {
  main: [{ kick: 'X.......X.......', snare: '....x.......x.g.', tamb: 'x...x...x...x...' }],
  alt: [{ kick: 'X...X...X...X...', snare: '..g.x...g.g.x...', triangle: 'x...............' }],
  sparse: { kick: 'X.......X.......' },
  layer: { snare: 'g.g...g.g.g...g.' },
  fill: ['snare', 'snare', 'tomL'],
  crash: 'crash',
  gain: 0.8,
};
const SURF_KIT: DrumKit = {
  main: [
    { kick: 'X.......X.X.....', snare: '....X.......X...', tomL: 'o.o.o.o.o.o.o.o.', tamb: '....x.......x...' },
    { kick: 'X..x....X..x....', snare: '....X.......X...', hat: 'x.x.x.x.x.x.x.x.' },
  ],
  alt: [{ kick: 'X.......X.......', snare: '....X.......X...', ride: 'x.x.x.x.x.x.x.x.', tomL: '..o...o...o...o.' }],
  sparse: { tomL: 'o.o.o.o.o.o.o.o.', kick: 'X.......X.......' },
  layer: { tamb: 'g.g.g.g.g.g.g.g.' },
  fill: ['tomH', 'tomM', 'tomL'],
  crash: 'crash',
  gain: 0.75,
};
const REGGAE_KIT: DrumKit = {
  main: [{ kick: '........X.......', rim: '........x.......', hat: 'x.x.x.x.x.x.x.xo' }],
  alt: [{ kick: 'X...X...X...X...', rim: '....x.......x...', hat: 'x.o.x.o.x.o.x.o.' }],
  sparse: { rim: '........x.......', hat: 'x...x...x...x...' },
  layer: { shaker: 'g.g.g.g.g.g.g.g.', ohat: '..............x.' },
  fill: ['rim', 'tomM', 'tomL'],
  crash: null,
};
const POLSKA_KIT: DrumKit = {
  main: [
    { stomp: 'X.......x...', shaker: 'x.o.x.o.x.o.', tomL: '........o...' },
    { stomp: 'X...o...x...', tamb: '....x.......', shaker: 'x.o.x.o.x.o.' },
  ],
  alt: [{ stomp: 'X.......x...', tamb: '....x...x...', wood: '..o.......o.' }],
  sparse: { stomp: 'X.......x...' },
  layer: { tamb: 'g.g.g.g.g.g.' },
  fill: ['tomH', 'tomM', 'tomL'],
  crash: null,
};
const SCHOTTIS_KIT: DrumKit = {
  main: [{ stomp: 'X.......X.......', tamb: '....x.......x...', shaker: 'x.o.x.o.x.o.x.o.' }],
  alt: [{ stomp: 'X...o...X...o...', wood: '....x.......x...', shaker: 'x.o.x.o.x.o.x.o.' }],
  sparse: { stomp: 'X.......X.......' },
  layer: { tamb: 'g.g.g.g.g.g.g.g.' },
  fill: ['tomH', 'tomM', 'tomL'],
  crash: null,
};
const JUNGLE_KIT: DrumKit = {
  main: [
    { kick: 'X.....x...x.....', congaL: '..x....x..o...x.', congaH: 'o..x.x....x.x...', shaker: 'xgogxgogxgogxgog' },
    { kick: 'X.......X..x....', bongo: 'x.ox.ox.x.ox.ox.', congaL: '......x.......x.', shaker: 'x.o.x.o.x.o.x.o.' },
  ],
  alt: [
    { kick: 'X.......X.......', congaL: '..x....x..o...x.', wood: 'x..x..x...x..x..', shaker: 'xgogxgogxgogxgog' },
    { kick: 'X..x....X.......', tomL: '......x.......x.', congaH: 'o.xo.xo.o.xo.xo.', shaker: 'x.o.x.o.x.o.x.o.' },
  ],
  sparse: { congaL: '..x....x..o...x.', shaker: 'xgogxgogxgogxgog' },
  layer: { bongo: '.g.g.g.g.g.g.g.g', cowbell: 'x.....x.....x...' },
  fill: ['congaH', 'congaL', 'tomL'],
  crash: null,
};
const BOSS_KIT: DrumKit = {
  main: [
    { kick: 'X...X...X...X.x.', snare: '....X.......X...', hat: 'xoxoxoxoxoxoxoxo' },
    { kick: 'X.x.X.x.X.x.X.x.', snare: '....X.......X...', ride: 'x.x.x.x.x.x.x.x.' },
  ],
  alt: [{ kick: 'X..X..X...X..X..', snare: '....X.......X...', hat: 'x.x.x.x.x.x.x.x.', tomL: '..............x.' }],
  sparse: { kick: 'X.......X.......', tomL: '....x.......x...' },
  layer: { tomL: '..x...x...x...x.', crash: 'x...............' },
  fill: ['tomH', 'tomM', 'tomL'],
  crash: 'crash',
  gain: 0.7,
};
const MEGA_KIT: DrumKit = {
  main: [{ kick: 'X.x.X.x.X.x.X.x.', snare: '....X.......X...', timp: 'X.......X.......', hat: 'x.x.x.x.x.x.x.x.' }],
  alt: [{ kick: 'X...X...X...X...', timp: 'X..X..X.X.......', snare: '....X.......X..x', ride: 'x.x.x.x.x.x.x.x.' }],
  sparse: { timp: 'X.......X..X.X..' },
  layer: { snare: 'g.g.g.g.g.g.g.g.', crash: 'x...............' },
  fill: ['tomH', 'tomM', 'timp'],
  crash: 'crash',
  gain: 0.45,
};
const ORCH_KIT: DrumKit = {
  main: [{ kick: 'x.......x.......', rim: '....x.......x...', shaker: 'x.o.x.o.x.o.x.o.' }],
  alt: [{ wood: 'x..x..x.....x...', triangle: '........x.......', kick: 'x.......x.......' }],
  sparse: { shaker: 'x.o.x.o.x.o.x.o.' },
  layer: { tamb: '....x.......x...' },
  fill: ['wood', 'tomM', 'tomL'],
  crash: 'triangle',
};
const SURVIVAL_KIT: DrumKit = {
  main: [{ chipKick: 'X...X...X...X...', clap: '....X.......X...', chipOhat: '..x...x...x...x.', chipHat: 'x.o.x.o.x.o.x.o.' }],
  alt: [{ chipKick: 'X...X...X...X..x', chipSnare: '....X.......X...', chipHat: 'xoxoxoxoxoxoxoxo' }],
  sparse: { chipKick: 'X...X...X...X...' },
  layer: { chipHat: '.g.g.g.g.g.g.g.g', chipSnare: '..............gx' },
  fill: ['chipSnare', 'chipSnare', 'chipKick'],
  crash: 'crash',
};
const SAD_KIT: DrumKit = {
  main: [{ kick: 'o...........', brush: '....g...g...' }],
  alt: [{ kick: 'o...........', brush: 'g.g.g.g.g.g.' }],
  sparse: { brush: '....g...g...' },
  layer: { triangle: 'g...........' },
  fill: ['brush', 'brush', 'kick'],
  crash: null,
};

const POP_CELLS: [CellName, number][] = [['ee', 5], ['q', 3], ['dot', 2], ['ess', 1.5], ['sse', 1], ['syn', 2], ['h', 1], ['off', 0.6], ['dq', 1.5]];

// --- variants per style --------------------------------------------------------
const VARIANTS: Record<StyleName, Variant[]> = {
  arcade: [
    {
      name: 'chipPop', beats: 4, bpm: [132, 150], swing: [0, 0], swingUnit: 16,
      modes: ['major', 'major', 'mixolydian'], progA: [...POP_A, ...MIX_A], progB: POP_B,
      lead: ['pulseLead', 'squareLead'], counter: ['pulsePad'], bass: ['chipBass'], chords: ['pulsePad'], arp: ['chipArp'],
      bassStyle: ['pump8', 'octave8'], comp: ['offbeat8', 'pad'], arpStyle: ['up16', 'updown16'],
      kit: CHIP_KIT, cells: POP_CELLS, pent: 0.4, counterRhythm: 'half', reverb: 0.6, legato: 0.85,
    },
    {
      name: 'chipMinor', beats: 4, bpm: [122, 140], swing: [0, 0.1], swingUnit: 16,
      modes: ['minor', 'dorian'], progA: [...MINOR_A, ...DORIAN_A], progB: MINOR_B,
      lead: ['squareLead', 'pulseLead'], counter: ['pulsePad'], bass: ['chipBass'], chords: ['pulsePad'], arp: ['chipArp'],
      bassStyle: ['octave8', 'pump8', 'gallop'], comp: ['pad', 'offbeat8'], arpStyle: ['updown16', 'up16'],
      kit: CHIP_KIT, cells: POP_CELLS, pent: 0.5, counterRhythm: 'whole', reverb: 0.6, legato: 0.85,
    },
    {
      name: 'chipBounce', beats: 4, bpm: [112, 126], swing: [0.35, 0.55], swingUnit: 16,
      modes: ['major', 'mixolydian'], progA: [...POP_A, ...MIX_A], progB: POP_B,
      lead: ['pulseLead', 'squareLead'], counter: ['pulsePad'], bass: ['chipBass'], chords: ['pulsePad'], arp: ['chipArp'],
      bassStyle: ['boogie', 'rootFifth'], comp: ['offbeat8'], arpStyle: ['broken8', 'up16'],
      kit: CHIP_KIT, cells: [...POP_CELLS, ['syn', 2], ['off', 1.5]], pent: 0.6, counterRhythm: 'dotted', reverb: 0.5, legato: 0.8,
    },
  ],
  gameRoom: [
    {
      name: 'funk', beats: 4, bpm: [98, 112], swing: [0.15, 0.3], swingUnit: 16,
      modes: ['dorian', 'mixolydian', 'dorian'], progA: [...DORIAN_A, ...MIX_A], progB: ['4 4 1 1', '4 7 1 1', '47 47 17 17', '2 4 1 7'],
      lead: ['squareLead', 'sawLead', 'organ', 'vibes'], counter: ['brass'], bass: ['fingerBass', 'synthBass'], chords: ['fmKeys'], arp: ['vibes'],
      bassStyle: ['funk'], comp: ['funk', 'charleston'], arpStyle: ['none', 'broken8'],
      kit: FUNK_KIT, cells: [['ess', 3], ['sse', 3], ['syn', 3], ['off', 2], ['ee', 3], ['rest', 1], ['dot', 2], ['q', 1]], pent: 0.6,
      counterRhythm: 'half', reverb: 0.5, legato: 0.75,
    },
    {
      name: 'lounge', beats: 4, bpm: [116, 138], swing: [0.7, 0.9], swingUnit: 8,
      modes: ['major'], progA: JAZZ_A, progB: JAZZ_B,
      lead: ['vibes', 'organ', 'clarinet', 'flute'], counter: ['strings'], bass: ['upright'], chords: ['fmKeys'], arp: ['vibes'],
      bassStyle: ['walking'], comp: ['charleston'], arpStyle: ['none'],
      kit: LOUNGE_KIT, cells: [['ee', 5], ['q', 3], ['syn', 3], ['h', 1], ['off', 1.5], ['dq', 2]], pent: 0.1,
      counterRhythm: 'whole', reverb: 0.8, legato: 0.9,
    },
  ],
  livingRoom: [
    {
      name: 'bossa', beats: 4, bpm: [80, 92], swing: [0, 0.12], swingUnit: 16,
      modes: ['major'], progA: BOSSA_A, progB: BOSSA_B,
      lead: ['flute', 'vibes', 'nylon', 'whistle'], counter: ['strings'], bass: ['upright'], chords: ['nylon', 'fmKeys'], arp: ['vibes'],
      bassStyle: ['bossa'], comp: ['bossa'], arpStyle: ['none'],
      kit: BOSSA_KIT, cells: [['q', 3], ['h', 2], ['syn', 3], ['dq', 3], ['ee', 3], ['off', 1], ['tres', 1.5]], pent: 0.15,
      counterRhythm: 'whole', reverb: 0.9, crackle: true, legato: 0.95,
    },
    {
      name: 'lofi', beats: 4, bpm: [72, 86], swing: [0.45, 0.6], swingUnit: 16,
      modes: ['dorian', 'major', 'minor'], progA: LOFI_A, progB: ['47 47 17 17', '67 47 57 17', '47 37 67 57'],
      lead: ['fmKeys', 'vibes', 'glock', 'flute'], counter: ['harmonium'], bass: ['fingerBass', 'subBass'], chords: ['fmKeys'], arp: ['glock'],
      bassStyle: ['rootFifth', 'halves'], comp: ['pad', 'charleston'], arpStyle: ['broken8', 'none'],
      kit: LOFI_KIT, cells: [['q', 3], ['ee', 3], ['dq', 2], ['h', 2], ['off', 2], ['rest', 1], ['syn', 2]], pent: 0.6,
      counterRhythm: 'whole', reverb: 0.9, crackle: true, legato: 0.9,
    },
  ],
  amusementPark: [
    {
      name: 'waltz', beats: 3, bpm: [150, 176], swing: [0, 0], swingUnit: 16,
      modes: ['major'], progA: WALTZ_A, progB: WALTZ_B,
      lead: ['calliope', 'organ', 'calliope'], counter: ['glock'], bass: ['tuba'], chords: ['organPad', 'accordion'], arp: ['glock'],
      bassStyle: ['oompah'], comp: ['waltz'], arpStyle: ['waltz8', 'none'],
      kit: WALTZ_KIT, cells: [['q', 4], ['ee', 3], ['h', 2], ['dh', 1], ['dot', 1]], pent: 0.2,
      counterRhythm: 'whole', reverb: 0.7, legato: 0.85,
      cadence: [[[0, 4], [4, 8]], [[0, 12]], [[0, 2], [2, 2], [4, 8]]],
    },
    {
      name: 'march', beats: 4, bpm: [112, 128], swing: [0, 0.1], swingUnit: 16,
      modes: ['major', 'mixolydian'], progA: ['1 1 5 5', '1 4 5 1', '1 5 1 5', '1 6 2 5'], progB: ['4 4 1 1', '2 5 1 1', '4 5 3 6'],
      lead: ['calliope', 'brass', 'organ'], counter: ['clarinet'], bass: ['tuba'], chords: ['organPad'], arp: ['glock'],
      bassStyle: ['oompah'], comp: ['march'], arpStyle: ['broken8', 'none'],
      kit: MARCH_KIT, cells: [['ee', 4], ['q', 3], ['dot', 3], ['ess', 1], ['h', 1]], pent: 0.2,
      counterRhythm: 'half', reverb: 0.6, legato: 0.75,
    },
  ],
  beach: [
    {
      name: 'surf', beats: 4, bpm: [150, 172], swing: [0, 0], swingUnit: 16,
      modes: ['major', 'mixolydian'], progA: [...SURF_A], progB: ['4 4 1 1', '4 5 1 1', '6 4 5 5'],
      lead: ['surfGuitar'], counter: ['organPad'], bass: ['fingerBass'], chords: ['tremGuitar'], arp: ['surfGuitar'],
      bassStyle: ['boogie', 'pump8'], comp: ['strum8', 'pad'], arpStyle: ['none', 'up8'],
      kit: SURF_KIT, cells: [['ee', 4], ['q', 3], ['ssss', 1.5], ['ess', 1.5], ['h', 1], ['dot', 1.5]], pent: 0.5,
      counterRhythm: 'whole', reverb: 1.0, legato: 0.8,
    },
    {
      name: 'surfMinor', beats: 4, bpm: [146, 166], swing: [0, 0], swingUnit: 16,
      modes: ['minor', 'harmonicMinor'], progA: SURF_MIN_A, progB: ['4 4 1 1', '6 6 5 5', '4 5 1 1'],
      lead: ['surfGuitar'], counter: ['organPad'], bass: ['fingerBass'], chords: ['tremGuitar'], arp: ['surfGuitar'],
      bassStyle: ['pump8', 'gallop'], comp: ['strum8', 'pad'], arpStyle: ['none'],
      kit: SURF_KIT, cells: [['ee', 4], ['q', 3], ['ssss', 2], ['ess', 1.5], ['h', 1]], pent: 0.3,
      counterRhythm: 'whole', reverb: 1.0, legato: 0.8,
    },
    {
      name: 'reggae', beats: 4, bpm: [74, 88], swing: [0.25, 0.4], swingUnit: 16,
      modes: ['major', 'mixolydian', 'dorian'], progA: REGGAE_A, progB: ['4 4 1 1', '4 5 1 1', '2 5 1 1'],
      lead: ['steelDrum', 'organ', 'flute'], counter: ['organPad'], bass: ['subBass'], chords: ['skank'], arp: ['steelDrum'],
      bassStyle: ['reggae'], comp: ['skank'], arpStyle: ['none', 'broken8'],
      kit: REGGAE_KIT, cells: [['ee', 3], ['q', 3], ['syn', 3], ['off', 2], ['dq', 2], ['rest', 1]], pent: 0.6,
      counterRhythm: 'whole', reverb: 0.8, legato: 0.85,
    },
  ],
  woods: [
    {
      name: 'polska', beats: 3, bpm: [104, 124], swing: [0, 0.15], swingUnit: 16,
      modes: ['minor', 'dorian', 'minor'], progA: [...FOLK_A, ...DORIAN_FOLK_A], progB: FOLK_B,
      lead: ['fiddle'], counter: ['accordion', 'whistle'], bass: ['upright'], chords: ['harmonium'], arp: ['harp'],
      bassStyle: ['polska'], comp: ['pad', 'waltz'], arpStyle: ['none', 'waltz8'],
      kit: POLSKA_KIT, cells: [['ssss', 2], ['ee', 4], ['ess', 2], ['sse', 2], ['q', 2], ['dot', 2], ['h', 1]], pent: 0.1,
      counterRhythm: 'whole', reverb: 0.8, legato: 0.9,
      cadence: [[[0, 4], [4, 8]], [[0, 2], [2, 2], [4, 8]], [[0, 1], [1, 1], [2, 2], [4, 8]]],
    },
    {
      name: 'schottis', beats: 4, bpm: [100, 116], swing: [0.45, 0.6], swingUnit: 8,
      modes: ['major', 'dorian'], progA: ['1 4 1 5', '1 1 4 5', '1 7 1 7', '1 5 6 5'], progB: ['4 1 5 1', '6 6 7 7', '4 4 1 5'],
      lead: ['fiddle', 'whistle'], counter: ['accordion'], bass: ['upright'], chords: ['accordion'], arp: ['harp'],
      bassStyle: ['rootFifth'], comp: ['quarters'], arpStyle: ['none'],
      kit: SCHOTTIS_KIT, cells: [['ee', 6], ['dot', 3], ['q', 2], ['ess', 1], ['h', 1]], pent: 0.2,
      counterRhythm: 'half', reverb: 0.7, legato: 0.85,
    },
  ],
  jungle: [
    {
      name: 'marimba', beats: 4, bpm: [100, 118], swing: [0.1, 0.25], swingUnit: 16,
      modes: ['major', 'mixolydian'], progA: [...POP_A, ...MIX_A], progB: POP_B,
      lead: ['marimba', 'kalimba', 'flute'], counter: ['darkPad'], bass: ['upright'], chords: ['darkPad'], arp: ['marimba'],
      bassStyle: ['tribal'], comp: ['pad', 'broken'], arpStyle: ['tresillo', 'up8'],
      kit: JUNGLE_KIT, cells: [['ee', 4], ['syn', 3], ['tres', 2], ['q', 2], ['ess', 2], ['off', 1.5]], pent: 0.75,
      counterRhythm: 'whole', reverb: 0.8, legato: 0.85,
    },
    {
      name: 'tribal', beats: 4, bpm: [112, 128], swing: [0.05, 0.2], swingUnit: 16,
      modes: ['dorian', 'minor'], progA: [...DORIAN_A, '1 6 7 1', '1 7 6 7'], progB: MINOR_B,
      lead: ['kalimba', 'flute', 'marimba'], counter: ['darkPad'], bass: ['fingerBass'], chords: ['darkPad'], arp: ['marimba'],
      bassStyle: ['tribal'], comp: ['pad'], arpStyle: ['tresillo', 'up8'],
      kit: JUNGLE_KIT, cells: [['ee', 4], ['syn', 3], ['tres', 3], ['q', 2], ['sse', 1]], pent: 0.85,
      counterRhythm: 'whole', reverb: 0.8, legato: 0.85,
    },
  ],
};

// --- special track variants ------------------------------------------------------
const SPECIAL_VARIANTS: Record<string, Variant> = {
  title: {
    name: 'title', beats: 4, bpm: [132, 132], swing: [0, 0], swingUnit: 16,
    modes: ['major'], progA: ['1 6 4 5 1 6 5 1'], progB: ['4 5 3 6 4 5 4 5'],
    lead: ['pulseLead'], counter: ['strings'], bass: ['chipBass'], chords: ['pulsePad'], arp: ['chipArp'],
    bassStyle: ['pump8'], comp: ['offbeat8'], arpStyle: ['up16'],
    kit: CHIP_KIT, cells: POP_CELLS, pent: 0, counterRhythm: 'half', reverb: 0.7, legato: 0.9,
  },
  boss: {
    name: 'boss', beats: 4, bpm: [150, 156], swing: [0, 0], swingUnit: 16,
    modes: ['harmonicMinor'], progA: HARM_A, progB: HARM_B,
    lead: ['sawLead'], counter: ['brass'], bass: ['synthBass'], chords: ['darkPad'], arp: ['chipArp'],
    bassStyle: ['gallop', 'octave8'], comp: ['pad'], arpStyle: ['updown16'],
    kit: BOSS_KIT, cells: [['ee', 4], ['q', 3], ['dot', 2], ['ess', 2], ['h', 1.5], ['ssss', 1]], pent: 0,
    counterRhythm: 'half', reverb: 0.6, legato: 0.85,
  },
  megaboss: {
    name: 'megaboss', beats: 4, bpm: [166, 172], swing: [0, 0], swingUnit: 16,
    modes: ['harmonicMinor'], progA: ['1 6 4 5', '1 b2 1 5', '1 4 6 5'], progB: ['6 4 5 1', '4 5 1 6'],
    lead: ['brass'], counter: ['organ'], bass: ['synthBass'], chords: ['choir'], arp: ['organ'],
    bassStyle: ['octave8'], comp: ['pad'], arpStyle: ['up16'],
    kit: MEGA_KIT, cells: [['q', 3], ['ee', 3], ['h', 2], ['dot', 2], ['dq', 1]], pent: 0,
    counterRhythm: 'whole', reverb: 1.0, legato: 0.9,
  },
  victory: {
    name: 'victory', beats: 4, bpm: [126, 126], swing: [0.15, 0.15], swingUnit: 16,
    modes: ['major'], progA: ['1 4 5 1', '1 5 6 4'], progB: ['4 5 3 6'],
    lead: ['brass'], counter: ['strings'], bass: ['fingerBass'], chords: ['organPad'], arp: ['glock'],
    bassStyle: ['rootFifth'], comp: ['offbeat8'], arpStyle: ['broken8'],
    kit: MARCH_KIT, cells: POP_CELLS, pent: 0.5, counterRhythm: 'half', reverb: 0.7, legato: 0.85,
  },
  gameover: {
    name: 'gameover', beats: 3, bpm: [96, 96], swing: [0, 0], swingUnit: 16,
    modes: ['minor'], progA: ['1 1 4 4 5M 5M 1 1', '1 4 5M 1'], progB: ['6 6 4 4 2 2 5M 5M'],
    lead: ['clarinet'], counter: ['harmonium'], bass: ['tuba'], chords: ['accordion'], arp: ['glock'],
    bassStyle: ['oompah'], comp: ['waltz'], arpStyle: ['none'],
    kit: SAD_KIT, cells: [['q', 4], ['h', 2], ['dh', 1], ['ee', 1.5], ['dot', 1]], pent: 0,
    counterRhythm: 'whole', reverb: 0.8, legato: 0.9,
    cadence: [[[0, 4], [4, 8]], [[0, 12]]],
  },
  cutscene: {
    name: 'cutscene', beats: 4, bpm: [100, 100], swing: [0.2, 0.2], swingUnit: 16,
    modes: ['major'], progA: ['1 4 2 5', '1 6 4 5'], progB: ['4 5 3 6', '2 5 1 1'],
    lead: ['flute'], counter: ['clarinet'], bass: ['upright'], chords: ['pizz'], arp: ['glock'],
    bassStyle: ['halves'], comp: ['broken'], arpStyle: ['broken8'],
    kit: ORCH_KIT, cells: [['ee', 4], ['q', 3], ['dot', 2], ['h', 1.5], ['syn', 1]], pent: 0.2,
    counterRhythm: 'half', reverb: 0.9, legato: 0.85,
  },
  survival: {
    name: 'survival', beats: 4, bpm: [138, 138], swing: [0, 0], swingUnit: 16,
    modes: ['dorian'], progA: ['1 7 6 7', '1 6 7 1'], progB: ['4 4 7 7', '6 7 1 1'],
    lead: ['squareLead'], counter: ['sawLead'], bass: ['chipBass'], chords: ['pulsePad'], arp: ['chipArp'],
    bassStyle: ['octave8'], comp: ['offbeat8'], arpStyle: ['up16'],
    kit: SURVIVAL_KIT, cells: [['ee', 4], ['ess', 2], ['ssss', 1.5], ['q', 2], ['syn', 2]], pent: 0.5,
    counterRhythm: 'half', reverb: 0.5, legato: 0.8,
  },
};

// Hand-written themes (absolute notes, '|' = bar line).
const TITLE_A =
  'G4:2 C5:2 E5:2 G5:4 E5:2 G5:2 A5:2 | A5:3 G5:1 E5:4 C5:4 E5:4 | F5:2 F5:2 A5:2 F5:2 C6:6 A5:2 | B5:4 A5:2 G5:2 D5:4 r:4 |' +
  ' G4:2 C5:2 E5:2 G5:4 E5:2 G5:2 A5:2 | A5:3 G5:1 E5:4 C5:4 E5:4 | B5:2 A5:2 G5:2 A5:2 B5:4 D6:4 | C6:8 r:8';
const TITLE_B =
  'A4:4 C5:4 F5:6 E5:2 | D5:4 B4:4 G4:4 B4:2 D5:2 | E5:4 G5:4 B5:6 A5:2 | C6:4 B5:2 A5:2 E5:8 |' +
  ' F5:2 G5:2 A5:4 C6:4 A5:4 | B5:2 A5:2 G5:4 D5:4 G5:4 | A5:4 G5:2 F5:2 C5:4 F5:4 | G5:2 A5:2 B5:2 C6:2 D6:6 r:2';
const VICTORY_FANFARE = 'F4:2 Bb4:2 D5:2 F5:4 D5:2 F5:4 | G5:6 Eb5:2 F5:6 C5:2 | D5:2 F5:2 Bb5:12 | A5:4 F5:4 C5:4 r:4';
const SAD_TROMBONE = 'D4:4 C#4:4 C4:4 | B3:24';

// ---------------------------------------------------------------------------
// Generator
// ---------------------------------------------------------------------------

const DEFAULT_MIX: Record<ChannelId, ChannelMix> = {
  lead: { gain: 1.3, pan: 0, reverb: 0.25, delay: 0.16 },
  counter: { gain: 1.7, pan: -0.3, reverb: 0.35, delay: 0 },
  bass: { gain: 0.75, pan: 0, reverb: 0.04, delay: 0 },
  chords: { gain: 0.8, pan: 0.22, reverb: 0.35, delay: 0 },
  arp: { gain: 0.8, pan: 0.35, reverb: 0.3, delay: 0.12 },
  drums: { gain: 0.6, pan: 0, reverb: 0.12, delay: 0 },
};

interface Ctx {
  rng: Rng;
  v: Variant;
  spb: number;
  beats: 3 | 4;
  tonic: number;
  scale: readonly number[];
  mscale: readonly number[];
  leadLo: number;
  leadHi: number;
  bassStyle: BassStyle;
  comp: CompStyle;
  arpStyle: ArpStyle;
  remix: boolean;
}

function chordAt(spans: ChordSpan[], step: number): Chord {
  for (const s of spans) if (step >= s.step && step < s.step + s.len) return s.chord;
  return spans[spans.length - 1].chord;
}

function toSpans(bars: Chord[][], spb: number): ChordSpan[] {
  const out: ChordSpan[] = [];
  bars.forEach((cs, b) => {
    const len = spb / cs.length;
    cs.forEach((c, i) => out.push({ step: b * spb + i * len, len, chord: c }));
  });
  return out;
}

function fitBars(bars: Chord[][], n: number): Chord[][] {
  const out: Chord[][] = [];
  for (let i = 0; i < n; i++) out.push(bars[i % bars.length]);
  return out;
}

// --- melody --------------------------------------------------------------------

function barRhythm(c: Ctx, cells: [CellName, number][], strongStart: boolean): [number, number][] {
  for (let attempt = 0; attempt < 12; attempt++) {
    const out: [number, number][] = [];
    let beat = 0;
    while (beat < c.beats) {
      const fit = cells.filter(([n]) => CELLS[n].span <= c.beats - beat);
      const name = c.rng.weighted<CellName>(fit.length ? fit : [['q', 1]]);
      for (const [o, l] of CELLS[name].n) out.push([beat * 4 + o, l]);
      beat += CELLS[name].span;
    }
    const ok = out.length >= 2 && (!strongStart || (out[0] && out[0][0] === 0));
    if (ok || attempt === 11) return out.length ? out : [[0, c.spb]];
  }
  return [[0, c.spb]];
}

function contour(c: Ctx, n: number, firstDir: number): number[] {
  const out: number[] = [];
  let dir = firstDir;
  let lastLeap = 0;
  for (let i = 0; i < n; i++) {
    if (lastLeap >= 3) {
      out.push(-Math.sign(out[out.length - 1]) || 1);
      lastLeap = 0;
      dir = -dir;
      continue;
    }
    if (!c.rng.chance(0.7)) dir = -dir;
    // pentatonic steps are already wide, so keep its leaps smaller
    const mag =
      c.mscale.length <= 5
        ? c.rng.weighted<number>([[0, 1.2], [1, 5.5], [2, 2.2], [3, 0.5]])
        : c.rng.weighted<number>([[0, 1.2], [1, 5], [2, 2.4], [3, 1], [4, 0.3]]);
    out.push(mag * dir);
    lastLeap = mag;
  }
  return out;
}

function nearestChordIdx(c: Ctx, idx: number, chord: Chord, prefer: number): number {
  const pcs = chordPcs(chord);
  const isCt = (i: number) => pcs.includes(((scaleMidi(c.tonic, c.mscale, i) - c.tonic) % 12 + 12) % 12);
  if (isCt(idx)) return idx;
  const here = scaleMidi(c.tonic, c.mscale, idx);
  let best = idx;
  let bestD = Infinity;
  for (const o of [1, -1, 2, -2, 3, -3, 4, -4, 5, -5]) {
    const j = idx + o;
    const m = scaleMidi(c.tonic, c.mscale, j);
    if (m < c.leadLo - 3 || m > c.leadHi + 3 || !isCt(j)) continue;
    // nearest in semitones; the contour direction breaks ties
    const d = Math.abs(m - here) + (Math.sign(o) === Math.sign(prefer || 1) ? 0 : 0.5);
    if (d < bestD) {
      bestD = d;
      best = j;
    }
  }
  return best;
}

interface Motif {
  rhythm: [number, number][];
  steps: number[];
}

function makeMotif(c: Ctx, cells: [CellName, number][], dir: number): Motif {
  const rhythm = barRhythm(c, cells, true);
  return { rhythm, steps: contour(c, rhythm.length, dir) };
}

interface MelState {
  idx: number;
}

/** Realise motif bars over chords. `end`: 'open' | 'close' | null for non-cadence bars. */
function realiseBar(
  c: Ctx,
  st: MelState,
  rhythm: [number, number][],
  steps: number[],
  barStart: number,
  spans: ChordSpan[],
  out: NoteEvent[],
  end: 'open' | 'close' | null,
  vel: number,
) {
  const loIdx = midiToScaleIdx(c.tonic, c.mscale, c.leadLo);
  const hiIdx = midiToScaleIdx(c.tonic, c.mscale, c.leadHi);
  rhythm.forEach(([o, len], i) => {
    const step = barStart + o;
    const chord = chordAt(spans, step);
    let d = steps[i % steps.length] ?? 0;
    let cand = st.idx + d;
    const prevMidi = scaleMidi(c.tonic, c.mscale, st.idx);
    if (cand < loIdx || cand > hiIdx || Math.abs(scaleMidi(c.tonic, c.mscale, cand) - prevMidi) > 9) {
      d = -d;
      cand = st.idx + d;
    }
    if (cand < loIdx) cand = loIdx;
    if (cand > hiIdx) cand = hiIdx;
    const strong = o % 4 === 0 && (o === 0 || o % 8 === 0 || c.beats === 3);
    const last = i === rhythm.length - 1;
    const mustChord = strong || len >= 4 || Math.abs(d) >= 2 || (last && end !== null);
    if (mustChord) cand = nearestChordIdx(c, cand, chord, d);
    // never leap more than an octave; fold big jumps back toward the last note
    const jump = scaleMidi(c.tonic, c.mscale, cand) - prevMidi;
    if (Math.abs(jump) > 12) cand -= Math.sign(jump) * c.mscale.length;
    if (last && end) {
      // cadence: close on the tonic when it is in the chord, open on 3rd/5th
      const pcs = chordPcs(chord);
      const want = end === 'close' ? (pcs.includes(0) ? [0] : [chord.root]) : pcs.filter((p) => p !== 0);
      let best = cand;
      let bestD = Infinity;
      for (let j = cand - 4; j <= cand + 4; j++) {
        if (j < loIdx || j > hiIdx) continue;
        const pc = (((scaleMidi(c.tonic, c.mscale, j) - c.tonic) % 12) + 12) % 12;
        if (want.includes(pc) && Math.abs(j - cand) < bestD) {
          best = j;
          bestD = Math.abs(j - cand);
        }
      }
      cand = best;
    }
    st.idx = cand;
    const accent = o === 0 ? 1 : o % 4 === 0 ? 0.9 : 0.78;
    out.push({ ch: 'lead', step, note: scaleMidi(c.tonic, c.mscale, cand), len, vel: vel * accent, layer: 0 });
  });
}

function cadenceRhythm(c: Ctx): [number, number][] {
  if (c.v.cadence) return c.rng.pick(c.v.cadence);
  return c.rng.pick<[number, number][]>([
    [[0, 4], [4, 8]],
    [[0, 2], [2, 2], [4, 10]],
    [[0, 3], [3, 1], [4, 8]],
    [[0, 6], [6, 8]],
  ]);
}

/** 8-bar melody: two 4-bar phrases (a b a' cadence) — question then answer. */
function melody8(c: Ctx, spans: ChordSpan[], bars: number, cells: [CellName, number][], center: number): NoteEvent[] {
  const out: NoteEvent[] = [];
  const m1 = makeMotif(c, cells, 1);
  const m2 = makeMotif(c, cells, -1);
  const cadOpen = cadenceRhythm(c);
  const cadClose = cadenceRhythm(c);
  const centerIdx = midiToScaleIdx(c.tonic, c.mscale, center);
  const st: MelState = { idx: nearestChordIdx(c, centerIdx, spans[0].chord, 1) };
  for (let b = 0; b < bars; b++) {
    const pos = b % 4;
    const phrase2 = Math.floor(b / 4) % 2 === 1;
    const start = b * c.spb;
    if (pos === 0 || pos === 2) {
      // restate the motif from a chord tone near where we are (sequence)
      if (pos === 0) st.idx = nearestChordIdx(c, centerIdx + (phrase2 ? 0 : 0), chordAt(spans, start), 1);
      realiseBar(c, st, m1.rhythm, m1.steps, start, spans, out, null, 0.9);
    } else if (pos === 1) {
      realiseBar(c, st, m2.rhythm, m2.steps, start, spans, out, null, 0.85);
    } else {
      const cad = phrase2 ? cadClose : cadOpen;
      const steps = phrase2 ? [-1, -1, -1] : [1, 1, 1];
      realiseBar(c, st, cad, steps, start, spans, out, phrase2 || b === bars - 1 ? 'close' : 'open', 0.88);
    }
  }
  return out;
}

// --- accompaniment -------------------------------------------------------------

/** chord root in a fixed bass register, A1..G#2 (midi 33..44) */
function bassRoot(c: Ctx, chord: Chord): number {
  return 33 + ((((c.tonic + chord.root - 33) % 12) + 12) % 12);
}

function bassBar(c: Ctx, chord: Chord, next: Chord, barStart: number, barIdx: number, out: NoteEvent[], sameAsPrev = false) {
  const R = bassRoot(c, chord);
  const third = R + (chord.tones[1] ?? 4);
  const fifth = R + (chord.tones[2] ?? 7);
  const O = R + 12;
  const N = bassRoot(c, next);
  const A = N + (c.rng.chance(0.6) ? -1 : 1);
  const six = R + (chord.tones[1] === 4 ? 9 : 10);
  const add = (step: number, note: number, len: number, vel: number, layer = 0) =>
    out.push({ ch: 'bass', step: barStart + step, note, len, vel, layer });
  const spb = c.spb;
  switch (c.bassStyle) {
    case 'pump8':
      for (let s = 0; s < spb; s += 2) add(s, s === spb - 2 && c.rng.chance(0.3) ? fifth : R, 2, s % 4 === 0 ? 1 : 0.7);
      break;
    case 'octave8':
      for (let s = 0; s < spb; s += 2) add(s, (s / 2) % 2 === 1 ? O : R, 2, s % 4 === 0 ? 1 : 0.75);
      break;
    case 'gallop':
      for (let s = 0; s < spb; s += 4) {
        const n = s === 8 ? fifth : R;
        add(s, n, 2, 1);
        add(s + 2, n, 1, 0.7);
        add(s + 3, n, 1, 0.75);
      }
      break;
    case 'rootFifth':
      add(0, R, 6, 1);
      add(6, R, 2, 0.6);
      add(8, fifth, 6, 0.9);
      add(14, c.rng.chance(0.5) ? A : fifth, 2, 0.7);
      break;
    case 'halves':
      add(0, R, 8, 0.9);
      add(8, c.rng.chance(0.5) ? fifth : R, 8, 0.8);
      break;
    case 'whole':
      add(0, R, spb, 0.9);
      break;
    case 'walking': {
      const passing = c.rng.chance(0.5) ? third : R + 2;
      add(0, R, 4, 1);
      add(4, passing, 4, 0.8);
      add(8, fifth, 4, 0.9);
      add(12, A, 4, 0.8);
      break;
    }
    case 'funk':
      add(0, R, 3, 1);
      add(3, R, 1, 0.45);
      add(6, O, 2, 0.8);
      add(8, R, 2, 0.9);
      add(10, fifth, 1, 0.6);
      add(11, O, 2, 0.75);
      add(14, c.rng.chance(0.5) ? R + 10 : A, 2, 0.7);
      break;
    case 'bossa':
      add(0, R, 5, 1);
      add(6, fifth - 12 >= 31 ? fifth - 12 : fifth, 2, 0.75);
      add(8, fifth - 12 >= 31 ? fifth - 12 : fifth, 5, 0.85);
      add(14, R, 2, 0.6);
      break;
    case 'oompah':
      {
        const low5 = fifth - 12 >= 31 ? fifth - 12 : fifth;
        // alternate root / fifth when a chord is held for two bars
        if (c.beats === 3) add(0, barIdx % 2 === 1 && sameAsPrev ? low5 : R, 4, 1);
        else {
          add(0, R, 4, 1);
          add(8, low5, 4, 0.9);
        }
      }
      break;
    case 'reggae':
      add(0, R, 3, 1);
      add(4, R, 2, 0.7);
      add(6, third, 2, 0.8);
      add(8, fifth, 3, 0.9);
      if (c.rng.chance(0.6)) add(12, O, 2, 0.6);
      add(14, A, 2, 0.7);
      break;
    case 'boogie': {
      const seq = [R, R, third, third, fifth, fifth, six, fifth];
      seq.forEach((n, i) => add(i * 2, n, 2, i % 2 === 0 ? 1 : 0.7));
      break;
    }
    case 'polska':
      add(0, R, 4, 1);
      add(4, fifth, 2, 0.6);
      add(6, R, 2, 0.6);
      add(8, c.rng.chance(0.5) ? fifth : third, 4, 0.85);
      break;
    case 'tribal':
      add(0, R, 2, 1);
      add(3, R, 2, 0.7);
      add(6, fifth, 2, 0.8);
      add(10, R, 2, 0.85);
      add(12, O, 2, 0.6);
      add(14, c.rng.chance(0.5) ? fifth : A, 2, 0.7);
      break;
  }
}

/** close-position voicing in [lo, lo+12), voice-led from the previous one */
function voice(c: Ctx, chord: Chord, prev: number[] | null, lo: number): number[] {
  const pcs = chordPcs(chord);
  const options: number[][] = [];
  for (let base = lo; base < lo + 12; base++) {
    const pc = (((base - c.tonic) % 12) + 12) % 12;
    if (!pcs.includes(pc)) continue;
    const notes = [base];
    const used = new Set([pc]);
    let m = base;
    while (notes.length < pcs.length) {
      m++;
      const p = (((m - c.tonic) % 12) + 12) % 12;
      if (pcs.includes(p) && !used.has(p)) {
        notes.push(m);
        used.add(p);
      }
    }
    options.push(notes);
  }
  if (!prev) return options[Math.floor(options.length / 2)];
  let best = options[0];
  let bestD = Infinity;
  for (const o of options) {
    let d = 0;
    for (let i = 0; i < o.length; i++) d += Math.abs(o[i] - (prev[i] ?? prev[prev.length - 1]));
    if (d < bestD) {
      bestD = d;
      best = o;
    }
  }
  return best;
}

function compSpan(c: Ctx, span: ChordSpan, notes: number[], barIdx: number, out: NoteEvent[], layer = 0) {
  const add = (o: number, len: number, vel: number, which?: number) => {
    if (o >= span.len) return;
    const l = Math.min(len, span.len - o);
    const ns = which === undefined ? notes : [notes[which % notes.length]];
    for (const n of ns) out.push({ ch: 'chords', step: span.step + o, note: n, len: l, vel, layer });
  };
  const full = span.len;
  switch (c.comp) {
    case 'pad':
      add(0, full, 0.7);
      break;
    case 'offbeat8':
      for (let s = 2; s < full; s += 4) add(s, 2, 0.75);
      break;
    case 'funk':
      add(0, 2, 0.9);
      add(6, 1, 0.6);
      add(10, 2, 0.8);
      add(14, 1, 0.55);
      break;
    case 'charleston':
      add(0, 3, 0.85);
      add(6, 2, 0.7);
      if (barIdx % 2 === 1) add(14, 2, 0.55);
      break;
    case 'bossa':
      (barIdx % 2 === 0 ? [0, 3, 6, 10, 13] : [2, 5, 8, 12]).forEach((s, i) => add(s, 2, i === 0 ? 0.85 : 0.65));
      break;
    case 'waltz':
      for (let s = 4; s < full; s += 4) add(s, 3, 0.65);
      break;
    case 'skank':
      for (let s = 4; s < full; s += 8) add(s, 1, 0.9);
      break;
    case 'strum8':
      for (let s = 0; s < full; s += 2) add(s, 2, s % 4 === 0 ? 0.8 : 0.5);
      break;
    case 'broken':
      [0, 3, 6, 8, 11, 14].forEach((s, i) => add(s, 2, i === 0 ? 0.85 : 0.65, [0, 2, 1, 2, 1, 2][i]));
      break;
    case 'quarters':
      for (let s = 0; s < full; s += 4) add(s, 3, s === 0 ? 0.8 : 0.6);
      break;
    case 'march':
      for (let s = 4; s < full; s += 8) add(s, 3, 0.7);
      break;
    case 'none':
      break;
  }
}

function arpSpan(c: Ctx, span: ChordSpan, layer: number, out: NoteEvent[]) {
  if (c.arpStyle === 'none') return;
  const base = voice(c, span.chord, null, c.tonic + 12);
  const tones = [...base, base[0] + 12];
  const add = (o: number, idx: number, len: number, vel: number) => {
    if (o >= span.len) return;
    out.push({ ch: 'arp', step: span.step + o, note: tones[((idx % tones.length) + tones.length) % tones.length], len, vel, layer });
  };
  switch (c.arpStyle) {
    case 'up16':
      for (let s = 0; s < span.len; s++) add(s, s, 1, s % 4 === 0 ? 0.9 : 0.6);
      break;
    case 'updown16': {
      const n = tones.length;
      const cyc = [...Array(n).keys(), ...[...Array(n - 2).keys()].map((i) => n - 2 - i)];
      for (let s = 0; s < span.len; s++) add(s, cyc[s % cyc.length], 1, s % 4 === 0 ? 0.9 : 0.6);
      break;
    }
    case 'up8':
      for (let s = 0; s < span.len; s += 2) add(s, s / 2, 2, s % 4 === 0 ? 0.85 : 0.6);
      break;
    case 'broken8':
      for (let s = 0; s < span.len; s += 2) add(s, [0, 2, 1, 2][(s / 2) % 4], 2, s % 4 === 0 ? 0.8 : 0.55);
      break;
    case 'tresillo':
      [0, 3, 6, 8, 11, 14].forEach((s, i) => add(s, [0, 2, 1, 3, 2, 1][i], 2, i % 3 === 0 ? 0.85 : 0.6));
      break;
    case 'waltz8':
      for (let s = 0; s < span.len; s += 2) add(s, [0, 1, 2, 3, 2, 1][(s / 2) % 6], 2, s % 4 === 0 ? 0.75 : 0.55);
      break;
  }
}

function counterLine(c: Ctx, spans: ChordSpan[], layer: number, out: NoteEvent[]) {
  let prev = c.tonic + 4;
  let held = 0;
  const lo = c.tonic - 3;
  const hi = c.tonic + 11;
  const pick = (chord: Chord, near: number, avoid?: number) => {
    const pcs = chordPcs(chord);
    // guide tones (3rd / 7th) are preferred
    const pref = new Set([pcs[1], pcs[3]].filter((p) => p !== undefined));
    let best = near;
    let bestS = Infinity;
    for (let m = lo; m <= hi; m++) {
      const pc = (((m - c.tonic) % 12) + 12) % 12;
      if (!pcs.includes(pc) || m === avoid) continue;
      const s = Math.abs(m - near) + (pref.has(pc) ? 0 : 2.5);
      if (s < bestS) {
        bestS = s;
        best = m;
      }
    }
    return best;
  };
  for (const sp of spans) {
    // keep moving: a held common tone is fine once, not for a whole section
    const n1 = pick(sp.chord, prev, held >= 1 ? prev : undefined);
    held = n1 === prev ? held + 1 : 0;
    if (c.v.counterRhythm === 'whole' || sp.len < 8) {
      if (sp.len >= 12 && c.rng.chance(0.45)) {
        const l1 = sp.len - (c.beats === 3 ? 4 : 8);
        const n2 = pick(sp.chord, n1 + (c.rng.chance(0.5) ? 2 : -2), n1);
        out.push({ ch: 'counter', step: sp.step, note: n1, len: l1, vel: 0.7, layer });
        out.push({ ch: 'counter', step: sp.step + l1, note: n2, len: sp.len - l1, vel: 0.6, layer });
        prev = n2;
      } else {
        out.push({ ch: 'counter', step: sp.step, note: n1, len: sp.len, vel: 0.7, layer });
        prev = n1;
      }
    } else if (c.v.counterRhythm === 'half') {
      const half = sp.len / 2;
      const n2 = pick(sp.chord, n1 + (c.rng.chance(0.5) ? 3 : -3), n1);
      out.push({ ch: 'counter', step: sp.step, note: n1, len: half, vel: 0.7, layer });
      out.push({ ch: 'counter', step: sp.step + half, note: n2, len: half, vel: 0.6, layer });
      prev = n2;
    } else {
      const l1 = sp.len - 4;
      out.push({ ch: 'counter', step: sp.step, note: n1, len: l1, vel: 0.7, layer });
      // passing tone: scale step towards the next chord
      const pass = scaleMidi(c.tonic, c.scale, midiToScaleIdx(c.tonic, c.scale, n1) + (c.rng.chance(0.5) ? 1 : -1));
      out.push({ ch: 'counter', step: sp.step + l1, note: pass, len: 4, vel: 0.55, layer });
      prev = pass;
    }
  }
}

// --- drums -------------------------------------------------------------------

const VEL: Record<string, number> = { X: 1, x: 0.8, o: 0.55, g: 0.3 };

function grooveBar(c: Ctx, g: Groove, barStart: number, barIdx: number, out: DrumEvent[], layer = 0, until = Infinity) {
  for (const [drum, pat] of Object.entries(g) as [DrumId, string][]) {
    const nb = Math.max(1, Math.round(pat.length / c.spb));
    const off = (barIdx % nb) * c.spb;
    for (let s = 0; s < c.spb && s < until; s++) {
      const ch = pat[off + s];
      const v = ch ? VEL[ch] : undefined;
      if (v) out.push({ ch: 'drums', step: barStart + s, drum, vel: Math.min(1, v * (0.94 + c.rng.next() * 0.1)), layer });
    }
  }
}

function fillBar(c: Ctx, g: Groove, barStart: number, barIdx: number, out: DrumEvent[], long: boolean) {
  const len = long ? (c.beats === 3 ? 6 : 8) : 4;
  const from = c.spb - len;
  grooveBar(c, g, barStart, barIdx, out, 0, from);
  const [hi, mid, lo] = c.v.kit.fill;
  const kind = c.rng.int(0, 2);
  for (let i = 0; i < len; i++) {
    const s = from + i;
    const t = i / len;
    let drum: DrumId;
    if (kind === 0) drum = hi; // snare roll
    else if (kind === 1) drum = t < 0.34 ? hi : t < 0.67 ? mid : lo; // tom run down
    else drum = i % 2 === 0 ? hi : t < 0.5 ? mid : lo;
    if (!long && kind === 0 && i % 2 === 1 && c.rng.chance(0.4)) continue;
    out.push({ ch: 'drums', step: barStart + s, drum, vel: 0.5 + 0.5 * t, layer: 0 });
  }
}

// --- sections ------------------------------------------------------------------

type SectionKind = 'intro' | 'A' | 'B' | 'A2' | 'C';

function buildSection(
  c: Ctx,
  kind: SectionKind,
  progBars: Chord[][],
  lead: NoteEvent[] | null,
  groove: Groove,
  sparseFirst: boolean,
): Section {
  const bars = progBars.length;
  const spans = toSpans(progBars, c.spb);
  const ev: MusicEvent[] = [];
  if (lead) ev.push(...lead);
  // bass
  const bassEv: NoteEvent[] = [];
  for (let b = 0; b < bars; b++) {
    const barSpans = spans.filter((s) => s.step >= b * c.spb && s.step < (b + 1) * c.spb);
    const nextChord = chordAt(spans, (b + 1) * c.spb) ?? spans[0].chord;
    const prevChord = b > 0 ? chordAt(spans, (b - 1) * c.spb) : null;
    if (barSpans.length === 1)
      bassBar(c, barSpans[0].chord, b === bars - 1 ? spans[0].chord : nextChord, b * c.spb, b, bassEv, prevChord === barSpans[0].chord);
    else
      barSpans.forEach((sp, i) => {
        const R = bassRoot(c, sp.chord);
        bassEv.push({ ch: 'bass', step: sp.step, note: R, len: sp.len / 2, vel: 1, layer: 0 });
        bassEv.push({ ch: 'bass', step: sp.step + sp.len / 2, note: i === 0 ? R + 7 : R, len: sp.len / 2, vel: 0.75, layer: 0 });
      });
  }
  if (kind === 'intro' && sparseFirst) {
    // bass enters in the second half of the intro
    ev.push(...bassEv.filter((e) => e.step >= Math.floor(bars / 2) * c.spb));
  } else ev.push(...bassEv);
  // chords
  let prev: number[] | null = null;
  const compLo = c.tonic - 5;
  spans.forEach((sp) => {
    const v = voice(c, sp.chord, prev, compLo);
    prev = v;
    const notes: NoteEvent[] = [];
    compSpan(c, sp, v, Math.floor(sp.step / c.spb), notes, 0);
    if (kind === 'C') notes.forEach((n) => (n.vel *= 0.8));
    ev.push(...notes);
  });
  // arp: always in A2/C/intro, as an intensity layer elsewhere
  const arpLayer = kind === 'A2' || kind === 'C' || kind === 'intro' || c.remix ? 0 : 1;
  spans.forEach((sp) => arpSpan(c, sp, arpLayer, ev as NoteEvent[]));
  // counter melody
  if (kind === 'B' || kind === 'A2') counterLine(c, spans, 0, ev as NoteEvent[]);
  else if (kind === 'A') counterLine(c, spans, 1, ev as NoteEvent[]);
  // drums
  const drumEv: DrumEvent[] = [];
  for (let b = 0; b < bars; b++) {
    const start = b * c.spb;
    const g = (kind === 'intro' && b < bars / 2 && sparseFirst) || kind === 'C' ? c.v.kit.sparse : groove;
    if (b === bars - 1) fillBar(c, kind === 'C' ? c.v.kit.sparse : g, start, b, drumEv, kind !== 'A' || bars <= 4);
    else if (b % 4 === 3 && bars > 4 && c.rng.chance(0.6)) fillBar(c, g, start, b, drumEv, false);
    else grooveBar(c, g, start, b, drumEv);
    grooveBar(c, c.v.kit.layer, start, b, drumEv, kind === 'A2' ? 1 : 2);
    if (c.remix) {
      const fl = c.beats === 3 ? 'X...X...X...' : 'X...X...X...X...';
      grooveBar(c, { chipKick: fl }, start, b, drumEv, 0);
    }
  }
  if (c.v.kit.crash && kind !== 'intro' && kind !== 'C') drumEv.push({ ch: 'drums', step: 0, drum: c.v.kit.crash, vel: 0.8, layer: 0 });
  ev.push(...drumEv);
  ev.sort((a, b) => a.step - b.step);
  return { name: kind, bars, chords: spans, events: ev };
}

function leadFromLine(src: string, spb: number, vel = 0.9, inst?: InstrumentId): NoteEvent[] {
  return parseLine(src, spb).map((n) => ({
    inst,
    ch: 'lead' as const,
    step: n.step,
    note: n.note,
    len: n.len,
    vel: n.step % spb === 0 ? vel : vel * 0.85,
    layer: 0,
  }));
}

interface Overrides {
  tonic?: number;
  progA?: string;
  progB?: string;
  leadA?: string;
  leadB?: string;
  prelude?: { lead: string; prog?: string; drums?: Groove; inst?: InstrumentId };
  short?: boolean;
  tempoRamp?: number;
  maxBpm?: number;
  instruments?: Partial<Record<MelodicChannel, InstrumentId>>;
}

function generate(id: string, v: Variant, seed: number, remix: boolean, ov: Overrides = {}): Song {
  const rng = new Rng(seed);
  const beats = v.beats;
  const spb = beats * 4;
  let bpm = Math.round(rng.range(v.bpm[0], v.bpm[1]));
  if (remix) bpm = Math.round(bpm * 1.1);
  const swing = Math.round(rng.range(v.swing[0], v.swing[1]) * 100) / 100;
  const scaleName = rng.pick(v.modes);
  const scale = SCALES[scaleName];
  const tonic = ov.tonic ?? 55 + rng.int(0, 11);
  const pent = rng.chance(v.pent);
  const melodyScale: ScaleName = pent ? (isMinorScale(scaleName) ? 'minorPent' : 'majorPent') : scaleName;
  const instruments: Record<MelodicChannel, InstrumentId> = {
    lead: rng.pick(v.lead),
    counter: rng.pick(v.counter),
    bass: rng.pick(v.bass),
    chords: rng.pick(v.chords),
    arp: rng.pick(v.arp),
    ...ov.instruments,
  };
  if (remix) instruments.arp = 'chipArp';
  const leadShift = (v.leadShift ?? 0) + (instruments.lead === 'trombone' ? -12 : 0);
  const c: Ctx = {
    rng,
    v,
    spb,
    beats,
    tonic,
    scale,
    mscale: SCALES[melodyScale],
    leadLo: tonic + 4 + leadShift,
    leadHi: tonic + 19 + leadShift,
    bassStyle: rng.pick(v.bassStyle),
    comp: rng.pick(v.comp),
    arpStyle: remix ? (beats === 3 ? 'waltz8' : 'up16') : rng.pick(v.arpStyle),
    remix,
  };
  const progA = fitBars(parseProgression(ov.progA ?? rng.pick(v.progA), scale), 8);
  const progB = fitBars(parseProgression(ov.progB ?? rng.pick(v.progB), scale), 8);
  const mainGroove = rng.pick(v.kit.main);
  const altGroove = rng.pick(v.kit.alt);
  const center = tonic + 11 + leadShift + rng.int(-2, 1);

  const cellsB: [CellName, number][] = v.cells.map(([n, w]): [CellName, number] => [n, CELLS[n].span >= 2 ? w * 1.8 : n === 'ssss' ? w * 0.5 : w]);
  const spansA = toSpans(progA, spb);
  const spansB = toSpans(progB, spb);
  const leadA = ov.leadA ? leadFromLine(ov.leadA, spb) : melody8(c, spansA, 8, v.cells, center);
  const leadB = ov.leadB ? leadFromLine(ov.leadB, spb) : melody8(c, spansB, 8, cellsB, center + 3);
  // A2 is A again with a couple of tiny ornaments so the repeat feels alive
  const leadA2 = leadA.map((n) => ({ ...n }));
  if (!ov.leadA) {
    for (let i = 0; i + 1 < leadA2.length; i++) {
      const n = leadA2[i];
      if (n.len >= 4 && n.step % spb !== 0 && rng.chance(0.25)) {
        // split into a neighbour-note turn
        const half = Math.floor(n.len / 2);
        leadA2.splice(i + 1, 0, { ...n, step: n.step + half, len: n.len - half, vel: n.vel * 0.85 });
        n.len = half;
        const nb = scaleMidi(tonic, c.mscale, midiToScaleIdx(tonic, c.mscale, n.note) + 1);
        leadA2[i + 1].note = n.note;
        n.note = nb <= c.leadHi + 2 ? nb : n.note;
        i++;
      }
    }
  }
  // intensity layer: lead doubled an octave down (or up when low) at layer 2
  const doubled = (l: NoteEvent[]) =>
    l.map((n) => ({ ...n, ch: 'arp' as const, note: n.note + (n.note > tonic + 14 ? -12 : 12), vel: n.vel * 0.5, layer: 2 }));

  const sections: Section[] = [];
  const order: number[] = [];
  let loopFrom = 1;
  const introBars = bpm >= 110 && beats === 4 && !ov.short ? 4 : 2;
  if (ov.prelude) {
    const prog = fitBars(parseProgression(ov.prelude.prog ?? '1', scale), Math.round(parseLine(ov.prelude.lead, spb).reduce((m, n) => Math.max(m, n.step + n.len), 0) / spb));
    const spans = toSpans(prog, spb);
    const ev: MusicEvent[] = leadFromLine(ov.prelude.lead, spb, 1, ov.prelude.inst);
    const drumEv: DrumEvent[] = [];
    if (ov.prelude.drums) for (let b = 0; b < prog.length; b++) grooveBar(c, ov.prelude.drums, b * spb, b, drumEv);
    if (ov.prelude.prog) {
      let prev: number[] | null = null;
      spans.forEach((sp) => {
        const vv = voice(c, sp.chord, prev, tonic - 5);
        prev = vv;
        for (const n of vv) ev.push({ ch: 'chords', step: sp.step, note: n, len: sp.len, vel: 0.7, layer: 0 });
        ev.push({ ch: 'bass', step: sp.step, note: bassRoot(c, sp.chord), len: sp.len, vel: 0.9, layer: 0 });
      });
    }
    ev.push(...drumEv);
    ev.sort((a, b) => a.step - b.step);
    sections.push({ name: 'prelude', bars: prog.length, chords: spans, events: ev });
  } else {
    sections.push(buildSection(c, 'intro', progA.slice(0, introBars), null, mainGroove, true));
  }
  order.push(0);
  const A = buildSection(c, 'A', progA, leadA, mainGroove, false);
  A.events.push(...doubled(leadA));
  const B = buildSection(c, 'B', progB, leadB, altGroove, false);
  B.events.push(...doubled(leadB));
  sections.push(A, B);
  if (ov.short) {
    order.push(1, 2);
  } else {
    const A2 = buildSection(c, 'A2', progA, leadA2, mainGroove, false);
    A2.events.push(...doubled(leadA2));
    sections.push(A2);
    order.push(1, 2, 3);
    if (rng.chance(0.55)) {
      sections.push(buildSection(c, 'C', progB.slice(0, 4), null, mainGroove, false));
      order.push(4);
    }
  }
  for (const s of sections) s.events.sort((a, b) => a.step - b.step);
  loopFrom = 1;

  const mix = {} as Record<ChannelId, ChannelMix>;
  for (const ch of CHANNELS) mix[ch] = { ...DEFAULT_MIX[ch], ...(v.mix?.[ch] ?? {}) };
  mix.drums.gain *= v.kit.gain ?? 1;
  return {
    id,
    style: remix ? `${v.name}Remix` : v.name,
    variant: v.name,
    bpm,
    beatsPerBar: beats,
    stepsPerBar: spb,
    swing,
    swingUnit: v.swingUnit,
    tonic,
    scale: scaleName,
    melodyScale,
    instruments,
    mix,
    sections,
    order,
    loopFrom,
    tempoRamp: ov.tempoRamp,
    maxBpm: ov.maxBpm,
    crackle: v.crackle,
    reverb: v.reverb,
    delayBeats: beats === 3 ? 1 : 0.75,
    legato: v.legato ?? 0.85,
  };
}

const cache = new Map<string, Song>();

/** Deterministically build the song for a track id (cached). */
export function getSong(id: string): Song {
  const hit = cache.get(id);
  if (hit) return hit;
  const song = buildSong(id);
  cache.set(id, song);
  return song;
}

function buildSong(id: string): Song {
  const seed = hashSeed(`brickbreaker:${id}`);
  const m = /^level-(\d+)$/.exec(id);
  if (m) {
    const n = parseInt(m[1], 10);
    const { style, remix } = styleForLevel(n);
    const vs = VARIANTS[style];
    // spread variants across the five levels of a scene
    const variant = vs[(n + (seed % 7)) % vs.length];
    return generate(id, variant, seed, remix);
  }
  switch (id) {
    case 'title':
      return generate(id, SPECIAL_VARIANTS.title, seed, false, {
        tonic: 60,
        progA: '1 6 4 5 1 6 5 1',
        progB: '4 5 3 6 4 5 4 5',
        leadA: TITLE_A,
        leadB: TITLE_B,
      });
    case 'victory':
      return generate(id, SPECIAL_VARIANTS.victory, seed, false, {
        tonic: 58,
        prelude: {
          lead: VICTORY_FANFARE,
          prog: '1 4|5 1 5',
          drums: {
            kick: 'X.......X.......X.......X.......X.......X.......X...X...X.......',
            snare: '....x.......x.......x.......x.g.....x.......x.....gggxgxgxXxXxXX',
            crash: 'X.......................................X.......................',
            timp: 'X.......X.......X...X...X.......X.......X.......X.......X.......',
          },
        },
        short: true,
      });
    case 'gameover':
      return generate(id, SPECIAL_VARIANTS.gameover, seed, false, {
        tonic: 55,
        prelude: { lead: SAD_TROMBONE, inst: 'trombone' },
        short: true,
      });
    case 'survival':
      return generate(id, SPECIAL_VARIANTS.survival, seed, false, { short: true, tempoRamp: 1.04, maxBpm: 196 });
    case 'boss':
    case 'megaboss':
    case 'cutscene':
      return generate(id, SPECIAL_VARIANTS[id], seed, false);
    default:
      // unknown ids fall back to a level track so the game never goes silent
      return getSong(trackForLevel(Math.abs(hashSeed(id)) % 39 + 1));
  }
}

export function songLengthSteps(song: Song, loopOnly = false): number {
  const ord = loopOnly ? song.order.slice(song.loopFrom) : song.order;
  return ord.reduce((s, i) => s + song.sections[i].bars * song.stepsPerBar, 0);
}
