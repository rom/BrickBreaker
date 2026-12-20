import { describe, expect, it } from 'vitest';
import { musicStrings } from '../../i18n/music';
import { AudioEngine, trackForLevel, trackTitleKey } from '../audio';
import { PATCHES, playDrum, playNote, resources } from '../instruments';
import { TrackPlayer } from '../music';
import { SFX, SFX_NAMES, SfxKit } from '../sfx';
import {
  BOSS_LEVELS,
  DRUMS,
  INSTRUMENTS,
  type NoteEvent,
  type Song,
  allTrackIds,
  getSong,
  songLengthSteps,
  styleForLevel,
} from '../songs';
import { SCALES, chordPcs, noteToMidi, parseChord, parseLine } from '../theory';
import { MockAudioContext } from './mockAudio';

const levelIds = Array.from({ length: 40 }, (_, i) => trackForLevel(i + 1));
const regularLevels = Array.from({ length: 40 }, (_, i) => i + 1).filter((n) => !BOSS_LEVELS.includes(n) && n !== 40);

function notes(song: Song, ch?: string): (NoteEvent & { sec: number })[] {
  const out: (NoteEvent & { sec: number })[] = [];
  song.sections.forEach((s, i) => {
    for (const e of s.events) if (e.ch !== 'drums' && (!ch || e.ch === ch)) out.push({ ...e, sec: i });
  });
  return out;
}

describe('theory', () => {
  it('parses notes and chords', () => {
    expect(noteToMidi('C4')).toBe(60);
    expect(noteToMidi('F#3')).toBe(54);
    expect(noteToMidi('Bb5')).toBe(82);
    expect(chordPcs(parseChord('5', SCALES.major))).toEqual([7, 11, 2]);
    expect(chordPcs(parseChord('57', SCALES.major))).toEqual([7, 11, 2, 5]);
    expect(chordPcs(parseChord('b7', SCALES.major))).toEqual([10, 2, 5]);
    expect(chordPcs(parseChord('5', SCALES.harmonicMinor))).toEqual([7, 11, 2]);
    expect(() => parseLine('C4:4 D4:4 |', 16)).toThrow();
  });
});

describe('track mapping', () => {
  it('maps levels to tracks with bosses on 10/20/30 and megaboss on 40', () => {
    expect(trackForLevel(1)).toBe('level-1');
    expect(trackForLevel(10)).toBe('boss');
    expect(trackForLevel(20)).toBe('boss');
    expect(trackForLevel(30)).toBe('boss');
    expect(trackForLevel(40)).toBe('megaboss');
    expect(trackForLevel(39)).toBe('level-39');
    expect(trackForLevel(41)).toMatch(/^level-\d+$/);
    expect(trackForLevel(0)).toMatch(/^level-\d+$/);
  });
  it('uses the scene styles', () => {
    expect(styleForLevel(3).style).toBe('arcade');
    expect(styleForLevel(7).style).toBe('gameRoom');
    expect(styleForLevel(13).style).toBe('livingRoom');
    expect(styleForLevel(17).style).toBe('amusementPark');
    expect(styleForLevel(22).style).toBe('beach');
    expect(styleForLevel(28).style).toBe('woods');
    expect(styleForLevel(33).style).toBe('jungle');
    expect(styleForLevel(37).remix).toBe(true);
  });
  it('has a title in both languages for every track', () => {
    const ids = new Set([...allTrackIds(), ...levelIds, ...Array.from({ length: 40 }, (_, i) => `level-${i + 1}`)]);
    for (const id of ids) {
      const key = trackTitleKey(id);
      expect(musicStrings.en[key], key).toBeTruthy();
      expect(musicStrings.sv[key], key).toBeTruthy();
    }
    expect(Object.keys(musicStrings.en).sort()).toEqual(Object.keys(musicStrings.sv).sort());
  });
});

describe('song generation', () => {
  const ids = allTrackIds();

  it('is deterministic', () => {
    for (const id of ['level-1', 'level-17', 'boss']) {
      expect(JSON.stringify(getSong(id))).toBe(JSON.stringify(getSong(id)));
    }
  });

  it.each(ids)('%s is a valid song', (id) => {
    const s = getSong(id);
    expect(s.bpm).toBeGreaterThan(60);
    expect(s.bpm).toBeLessThan(200);
    expect(s.stepsPerBar).toBe(s.beatsPerBar * 4);
    expect(s.loopFrom).toBeGreaterThanOrEqual(0);
    expect(s.loopFrom).toBeLessThan(s.order.length);
    expect(songLengthSteps(s, true)).toBeGreaterThanOrEqual(s.stepsPerBar * 8);
    for (const ch of Object.values(s.instruments)) expect(INSTRUMENTS).toContain(ch);
    for (const sec of s.sections) {
      const len = sec.bars * s.stepsPerBar;
      for (const e of sec.events) {
        expect(e.step).toBeGreaterThanOrEqual(0);
        expect(e.step).toBeLessThan(len);
        expect(e.vel).toBeGreaterThan(0);
        expect(e.vel).toBeLessThanOrEqual(1.0001);
        if (e.ch === 'drums') expect(DRUMS).toContain(e.drum);
        else {
          expect(Number.isInteger(e.note)).toBe(true);
          expect(e.len).toBeGreaterThan(0);
          // sensible ranges
          expect(e.note).toBeGreaterThanOrEqual(28);
          expect(e.note).toBeLessThanOrEqual(100);
        }
      }
    }
    // has a lead melody, bass and drums
    expect(notes(s, 'lead').length).toBeGreaterThan(16);
    expect(notes(s, 'bass').length).toBeGreaterThan(8);
    expect(s.sections.some((x) => x.events.some((e) => e.ch === 'drums'))).toBe(true);
  });

  it.each(ids.filter((id) => id.startsWith('level-') || ['boss', 'megaboss', 'cutscene', 'survival'].includes(id)))(
    '%s melody stays in scale and hits chord tones on strong beats',
    (id) => {
      const s = getSong(id);
      const scalePcs = new Set<number>(SCALES[s.scale]);
      let strong = 0;
      let consonant = 0;
      s.sections.forEach((sec) => {
        for (const e of sec.events) {
          if (e.ch !== 'lead' || e.layer !== 0 || e.inst) continue;
          const pc = (((e.note - s.tonic) % 12) + 12) % 12;
          expect(scalePcs.has(pc), `${id} lead pc ${pc} not in ${s.scale}`).toBe(true);
          if (e.step % s.stepsPerBar === 0) {
            strong++;
            const span = sec.chords.find((c) => e.step >= c.step && e.step < c.step + c.len)!;
            if (chordPcs(span.chord).includes(pc)) consonant++;
          }
        }
      });
      expect(strong).toBeGreaterThan(4);
      expect(consonant / strong).toBeGreaterThanOrEqual(0.9);
    },
  );

  it('bass plays chord roots (or the oom-pah fifth) on the downbeat', () => {
    for (const id of ids) {
      const s = getSong(id);
      for (const sec of s.sections) {
        if (sec.name === 'prelude') continue;
        for (const e of sec.events) {
          if (e.ch !== 'bass' || e.step % s.stepsPerBar !== 0) continue;
          const span = sec.chords.find((c) => e.step >= c.step && e.step < c.step + c.len)!;
          const pc = (((e.note - s.tonic) % 12) + 12) % 12;
          const ok = pc === span.chord.root || (pc === (span.chord.root + span.chord.tones[2]) % 12 && (sec.bars > 0));
          expect(ok, `${id} bass pc ${pc} vs root ${span.chord.root}`).toBe(true);
        }
      }
    }
  });

  it('every level gets a distinct track', () => {
    const sigs = new Set<string>();
    for (const n of regularLevels) {
      const s = getSong(`level-${n}`);
      const lead = notes(s, 'lead')
        .slice(0, 24)
        .map((e) => `${e.step}:${e.note - s.tonic}`)
        .join(',');
      sigs.add(lead);
      expect(s.id).toBe(`level-${n}`);
    }
    expect(sigs.size).toBe(regularLevels.length);
    // tempo / key / instrumentation combos are also all different
    const combos = new Set(
      regularLevels.map((n) => {
        const s = getSong(`level-${n}`);
        return `${s.bpm}|${s.tonic}|${s.scale}|${s.instruments.lead}|${s.variant}`;
      }),
    );
    expect(combos.size).toBe(regularLevels.length);
  });

  it('styles follow the scenes', () => {
    expect(getSong('level-17').beatsPerBar === 3 || getSong('level-17').variant === 'march').toBe(true);
    for (const n of [11, 12, 13, 14, 15]) expect(getSong(`level-${n}`).crackle).toBe(true);
    expect(getSong('megaboss').bpm).toBeGreaterThan(getSong('boss').bpm);
    expect(getSong('survival').tempoRamp).toBeGreaterThan(1);
    expect(getSong('megaboss').instruments.chords).toBe('choir');
    expect(['harmonicMinor', 'minor']).toContain(getSong('boss').scale);
  });
});

describe('synth', () => {
  it('has a patch for every instrument', () => {
    for (const i of INSTRUMENTS) expect(PATCHES[i]).toBeTruthy();
  });

  it('every instrument and drum schedules without errors', () => {
    const ctx = new MockAudioContext() as unknown as BaseAudioContext;
    const res = resources(ctx);
    const dest = ctx.createGain();
    for (const i of INSTRUMENTS) {
      playNote(ctx, res, dest, i, 0.1, 60, 0.3, 0.8);
      playNote(ctx, res, dest, i, 0.5, 36, 0.01, 1);
      playNote(ctx, res, dest, i, 1.0, 96, 2, 0.2);
    }
    for (const d of DRUMS) playDrum(ctx, res, dest, d, 0.2, 0.9);
  });

  it('every SfxName has a definition that renders', () => {
    // the list in types.ts — kept here so a new name without a sound fails
    const expected = [
      'paddle', 'wall', 'brick', 'brickTough', 'brickMetal', 'brickGold', 'explode', 'ice', 'jelly', 'capsule',
      'powerup', 'powerdown', 'laser', 'enemyPop', 'lifeLost', 'extraLife', 'levelClear', 'gameOver', 'victory',
      'bossHit', 'bossRoar', 'bossDefeat', 'bossThrow', 'stun', 'catch', 'launch', 'warp', 'combo', 'countdown',
      'go', 'menuMove', 'menuSelect', 'menuBack', 'levelUp', 'shield',
    ];
    expect([...SFX_NAMES].sort()).toEqual([...expected].sort());
    const ctx = new MockAudioContext() as unknown as BaseAudioContext;
    const res = resources(ctx);
    for (const n of SFX_NAMES) {
      for (const pitch of [0.5, 1, 2.5]) {
        const kit = new SfxKit(ctx, res, ctx.createGain(), 0.01, { pitch, volume: 1 });
        SFX[n].play(kit);
        expect(kit.end, n).toBeGreaterThan(0.01);
        expect(kit.end, n).toBeLessThan(3);
      }
      expect(SFX[n].max).toBeGreaterThanOrEqual(1);
    }
  });

  it('plays every track through the scheduler', () => {
    const ctx = new MockAudioContext();
    const c = ctx as unknown as BaseAudioContext;
    const res = resources(c);
    const buses = { music: c.createGain(), reverb: c.createGain() };
    for (const id of allTrackIds()) {
      const p = new TrackPlayer(c, res, buses, id, 0, 0.5);
      // render the whole song plus a loop wrap, at full intensity
      const total = (songLengthSteps(p.song) + 64) * p.stepDur;
      for (let t = 0; t < total; t += 0.1) {
        ctx.currentTime = t;
        p.tick(t + 0.15, 1);
      }
      expect(p.position.orderPos).toBeGreaterThanOrEqual(p.song.loopFrom);
      p.fadeOut(ctx.currentTime, 0.5);
      p.dispose();
    }
  });
});

describe('engine', () => {
  it('is a safe no-op without Web Audio', () => {
    const a = new AudioEngine();
    expect(() => {
      a.sfx('brick');
      a.playMusic('level-1');
      a.setVolumes({ master: 1, music: 0.5, sfx: 0.5 });
      a.setMuted(true);
      a.setMusicIntensity(0.7);
      a.suspend();
      a.resume();
      a.stopMusic();
      a.unlock();
    }).not.toThrow();
    expect(a.currentTrack).toBe(null);
  });

  it('crossfades, ignores repeat requests and plays sfx', () => {
    const ctx = new MockAudioContext();
    const a = new AudioEngine();
    a.attachContext(ctx as unknown as BaseAudioContext);
    a.playMusic('title');
    expect(a.currentTrack).toBe('title');
    a.playMusic('title');
    a.playMusic('level-3', { fade: 0.5 });
    expect(a.currentTrack).toBe('level-3');
    for (let i = 0; i < 20; i++) {
      ctx.currentTime += 0.05;
      a.sfx('brick', { pitch: 1 + i * 0.05, pan: -0.5 });
      a.sfx('paddle', { pan: 2, volume: 5, pitch: NaN });
      a.tick();
    }
    a.setMusicIntensity(1);
    a.stopMusic(0.2);
    expect(a.currentTrack).toBe(null);
  });
});
