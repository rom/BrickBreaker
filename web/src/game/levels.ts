// The 40-level campaign. Each map row is 14 columns wide.
//
// Legend:
//   .        empty
//   a..h     normal brick, colour slot a..h (theme palette)
//   A..H     tough brick (2 hits, 3 from level 21), colour slot a..h
//   M        metal (silver) brick – many hits
//   G        gold brick – indestructible
//   X        explosive brick – takes its neighbours with it
//   I        ice brick – shatters and cools the ball down
//   J        jelly brick – wobbles and speeds the ball up
//   ?        gift brick – always drops a capsule
//   C        captive brick – holds a sleeping ball (cavity variant)
//   ~        a normal brick that sways from side to side (colour from row)
import { isBossLevel } from './rules';
import type { BossId, CritterId, LevelDef, SceneId } from './types';
import { BRICK_COLS } from './types';
import { rng } from './vec';

interface RawLevel {
  scene: SceneId;
  map: string[];
  boss?: BossId;
}

const RAW: RawLevel[] = [
  // ---------------------------------------------------------------- arcade hall
  { scene: 'arcade', map: ['', '.aaaaaaaaaaaa.', '.bbbbbbbbbbbb.', '.cccccccccccc.', '.dddddddddddd.', '.eeeeeeeeeeee.', '.ffffffffffff.'] }, // 1
  { scene: 'arcade', map: ['', '...g......g...', '....g....g....', '...gggggggg...', '..gg.gggg.gg..', '.gggggggggggg.', '.g.gggggggg.g.', '.g.g......g.g.', '....hh..hh....'] }, // 2
  { scene: 'arcade', map: ['', '..hhhh..hhhh..', '.hhhhhhhhhhhh.', '.hhhhh??hhhhh.', '.ahhhhhhhhhha.', '..aahhhhhhaa..', '...aahhhhaa...', '....aahhaa....', '.....aaaa.....', '......aa......'] }, // 3
  { scene: 'arcade', map: ['', 'ffffffffffffff', 'eeeeeeeeeeeeee', '..............', 'XcccccXXcccccX', 'cccccccccccccc', '..............', 'MMMMMMMMMMMMMM', 'dddddddddddddd'] }, // 4
  { scene: 'arcade', map: ['', '.a.b.c.d.e.f.g', 'b.c.d.e.f.g.h.', '.c.d.e.f.g.h.a', 'd.e.f.g.h.a.b.', '.e.f.g.h.a.b.c', 'f.g.h.a.b.c.d.', '.g.h.a.b.c.d.e', '??..........??'] }, // 5
  // ---------------------------------------------------------------- game room
  { scene: 'gameRoom', map: ['', '..dddddddddd..', '.dGddddddddGd.', '.dd..aaaa..dd.', '.dd.abbbba.dd.', '.dd.ab??ba.dd.', '.dd.abbbba.dd.', '.dd..aaaa..dd.', '.dGddddddddGd.', '..dddddddddd..'] }, // 6 pool table
  { scene: 'gameRoom', map: ['', '......aa......', '....aaaaaa....', '...aaXaaXaa...', '..aaaaaaaaaa..', '..cccc??cccc..', '..aaaaaaaaaa..', '...aaaaaaaa...', '....aaaaaa....', '......aa......'] }, // 7 dartboard-ish
  { scene: 'gameRoom', map: ['', 'BBBBBBBBBBBBBB', 'b............b', 'b.MMMMMMMMMM.b', 'b.M.eeeeee.M.b', 'b.M.e?JJ?e.M.b', 'b.M.eeeeee.M.b', 'b.MMMM..MMMM.b', 'b............b', 'bbbbbb..bbbbbb'] }, // 8 pinball cabinet
  { scene: 'gameRoom', map: ['', 'a.a.a.a.a.a.a.', '.b.b.b.b.b.b.b', 'c.c.c.c.c.c.c.', '.d.d.d.d.d.d.d', '~~~~~~~~~~~~~~', 'XX..........XX', 'GG..GGGGGG..GG'] }, // 9 foosball
  { scene: 'gameRoom', boss: 'bruno', map: ['', '', '', '', '', '', '..a..b..c..d..', 'GG..MMMMMM..GG'] }, // 10 BOSS Bruno
  // ---------------------------------------------------------------- living room
  { scene: 'livingRoom', map: ['', '..ffffffffff..', '..f........f..', '..f.eeeeee.f..', '..f.e????e.f..', '..f.eeeeee.f..', '..ffffffffff..', '.....gggg.....', '...gggggggg...'] }, // 11 TV
  { scene: 'livingRoom', map: ['', '..bb......bb..', '.bbbb....bbbb.', 'bbbbbbbbbbbbbb', 'bAAAAAAAAAAAAb', 'bAAAAAAAAAAAAb', 'bbbbbbbbbbbbbb', 'b.b........b.b'] }, // 12 sofa
  { scene: 'livingRoom', map: ['', 'hghghghghghghg', 'ghghghghghghgh', 'hghgXhghgXhghg', 'ghghghghghghgh', 'hghghg??ghghgh', 'ghghghghghghgh', 'IIIIIIIIIIIIII'] }, // 13 rug
  { scene: 'livingRoom', map: ['', 'MaMbMcMdMeMfMg', 'MaMbMcMdMeMfMg', 'MaMbMcMdMeMfMg', 'MaMbMcMdMeMfMg', 'MMMMMMMMMMMMMM', '..............', 'dddddd??dddddd'] }, // 14 bookshelf
  { scene: 'livingRoom', map: ['', '......cc......', '.....cbbc.....', '....cbaabc....', '....cbaabc....', '.....cbbc.....', '......dd......', '...dd.dd.dd...', '....dddddd....', '.....MMMM.....', '.....MMMM.....'] }, // 15 potted plant
  // ---------------------------------------------------------------- amusement park
  { scene: 'amusementPark', map: ['', '.....hhhh.....', '...hh....hh...', '..h..cccc..h..', '.h..c....c..h.', '.h.c..??..c.h.', '.h..c....c..h.', '..h..cccc..h..', '...hh....hh...', '.....hhhh.....', '......MM......', '.....MMMM.....'] }, // 16 Ferris wheel
  { scene: 'amusementPark', map: ['', 'a.....aa.....a', 'aa...aaaa...aa', 'aaa.aaaaaa.aaa', 'aaaaaaaaaaaaaa', 'cJcJcJcJcJcJcJ', 'bbbbbbbbbbbbbb', 'b.b.b.b.b.b.b.'] }, // 17 circus tent
  { scene: 'amusementPark', map: ['', '..a....e....g.', '.aaa..eee..ggg', '.aaa..eee..ggg', '..a....e....g.', '..|....|....|.', '...?..........', '~~~~~~~~~~~~~~', '~~~~~~~~~~~~~~'] }, // 18 balloons
  { scene: 'amusementPark', map: ['', 'X............X', '.cc........cc.', '..cc......cc..', '...cc....cc...', '....ccccc.....', '...dd.XX.dd...', '..dd......dd..', '.dd........dd.', 'GGG........GGG'] }, // 19 roller coaster
  { scene: 'amusementPark', boss: 'purrsula', map: ['', '', '', '', '', 'h.h.h.h.h.h.h.', '.?..........?.', 'GG.MM.MM.MM.GG'] }, // 20 BOSS Purrsula
  // ---------------------------------------------------------------- beach
  { scene: 'beach', map: ['', '......cc......', '.....cccc.....', '....cccccc....', '.....cccc.....', '......cc......', '..............', 'eeeeeeeeeeeeee', 'IeIeIeIeIeIeIe', 'ffffffffffffff'] }, // 21 sun over sea
  { scene: 'beach', map: ['', '..dd..dd..dd..', '.dddddddddddd.', 'dd..dddddd..dd', '......bb......', '......bb......', '......bb......', '.....bbbb.....', '....cccccc....', '..cccccccccc..'] }, // 22 palm tree
  { scene: 'beach', map: ['', '...a......a...', '..aa......aa..', '.aaa.AAAA.aaa.', '..aAAAAAAAAa..', '...AA?AA?AA...', '...AAAAAAAA...', '..a.a....a.a..', '.a..a....a..a.'] }, // 23 crab
  { scene: 'beach', map: ['', 'aaaaaaaaaaaaaa', 'hhhhhhhhhhhhhh', 'aaaaaaaaaaaaaa', 'hhhhhhhhhhhhhh', '......||......', '......||......', 'JJJJJJJJJJJJJJ', 'cccccccccccccc'] }, // 24 beach umbrella
  { scene: 'beach', map: ['', '.e..e..e..e..e', 'e..e..e..e..e.', '..e..e..e..e..', 'ffffffffffffff', 'FFFFFFFFFFFFFF', 'f?ff?ff?ff?ff?', 'IIIIIIIIIIIIII'] }, // 25 waves
  // ---------------------------------------------------------------- woods
  { scene: 'woods', map: ['', '......dd......', '.....dddd.....', '....dddddd....', '.....dddd.....', '....dddddd....', '...dddddddd...', '....dddddd....', '...dddddddd...', '..dddddddddd..', '......bb......', '......bb......'] }, // 26 pine
  { scene: 'woods', map: ['', '...aaaaaaaa...', '..aaAaaaaAaa..', '.aaaaaaaaaaaa.', 'aaAaaaAaaaAaaa', '....cccccc....', '....cccccc....', '....cc??cc....'] }, // 27 toadstool
  { scene: 'woods', map: ['', 'b.b.b.b.b.b.b.', 'BBBBBBBBBBBBBB', '..............', '.d.d.d.d.d.d.d', 'DDDDDDDDDDDDDD', '..............', 'X.X.X.X.X.X.X.', 'MMMMMMMMMMMMMM'] }, // 28 logs
  { scene: 'woods', map: ['', 'b............b', 'bb..........bb', '.bb...bb...bb.', '..bb.bbbb.bb..', '...bbbbbbbb...', '....bb??bb....', '...bbbbbbbb...', '..bb..bb..bb..', '.bb........bb.'] }, // 29 antlers
  { scene: 'woods', boss: 'hootsworth', map: ['', '', '', '', 'f.f.f.f.f.f.f.', '.F.F.F.F.F.F.F', '', 'GG.MMMMMMMM.GG'] }, // 30 BOSS Hootsworth
  // ---------------------------------------------------------------- jungle
  { scene: 'jungle', map: ['', '...........cc.', '..........cc..', '........ccc...', '.....cccccc...', '..ccccccccc...', '.cccccccc.....', 'cccccc........', '.cc...........', 'b.............'] }, // 31 banana
  { scene: 'jungle', map: ['', 'd~d~d~d~d~d~d~', '|.|.|.|.|.|.|.', 'D.D.D.D.D.D.D.', '|.|.|.|.|.|.|.', 'dXdXdXdXdXdXdX', '..............', 'JJJJJJJJJJJJJJ'] }, // 32 vines
  { scene: 'jungle', map: ['', '.....GGGG.....', '....GaaaaG....', '...GaabbaaG...', '..GaabccbaaG..', '.GaabcXXcbaaG.', 'GaabcX??XcbaaG', 'MMMMMMMMMMMMMM'] }, // 33 temple
  { scene: 'jungle', map: ['', '.ee.......e...', 'eeee.....eee..', '.eeIIIIIIIee..', '..IIIIIIIIII..', '..IIIIIIIIII..', '...IIIIIIII...', '...f.f..f.f...', '..ffffffffff..'] }, // 34 waterfall
  { scene: 'jungle', map: ['', 'g.h.g.h.g.h.g.', 'XgXhXgXhXgXhXg', 'g.h.g.h.g.h.g.', '?MMMMMMMMMMMM?', 'a.b.c.d.e.f.g.', 'AaBbCcDdEeFfGg'] }, // 35 parrot party
  // ---------------------------------------------------------------- grand tour
  { scene: 'arcade', map: ['', 'GaGaGaGaGaGaGa', 'aMaMaMaMaMaMaM', 'GXGXGXGXGXGXGX', 'bMbMbMbMbMbMbM', 'GbGbGbGbGbGbGb', '..............', '??..??..??..??'] }, // 36
  { scene: 'livingRoom', map: ['', 'IIIIIIIIIIIIII', 'IJJJJJJJJJJJJI', 'IJAAAAAAAAAAJI', 'IJAMMMMMMMMAJI', 'IJAM?XXXX?MAJI', 'IJAMMMMMMMMAJI', 'IJAAAAAAAAAAJI', 'IJJJJJJJJJJJJI', 'IIIIIIIIIIIIII'] }, // 37
  { scene: 'beach', map: ['', '~~~~~~~~~~~~~~', 'MMMMMMMMMMMMMM', '~~~~~~~~~~~~~~', 'XXXXXXXXXXXXXX', 'FFFFFFFFFFFFFF', 'EEEEEEEEEEEEEE', 'G.G.G.G.G.G.G.'] }, // 38
  { scene: 'woods', map: ['', 'M.M.M.M.M.M.M.', '.X.X.X.X.X.X.X', 'G.A.G.B.G.C.G.', '.D.E.F.G.H.A.B', 'MMMMMM??MMMMMM', 'AAAAAAAAAAAAAA', 'BBBBBBBBBBBBBB', 'GG..........GG'] }, // 39
  { scene: 'jungle', boss: 'kongo', map: ['', '', '', '', 'c.c.c.c.c.c.c.', '.X.........X..', 'GMMMG.??.GMMMG'] }, // 40 MEGABOSS King Kongo
];

const CRITTERS: Record<SceneId, CritterId[]> = {
  arcade: ['bee', 'bat'],
  gameRoom: ['bat', 'duck'],
  livingRoom: ['snail', 'squirrel'],
  amusementPark: ['duck', 'parrot'],
  beach: ['crab', 'parrot'],
  woods: ['squirrel', 'frog'],
  jungle: ['parrot', 'frog', 'bee'],
};

function normaliseMap(map: string[]): string[] {
  return map.map((row) => (row.replace(/\|/g, '.') + '.'.repeat(BRICK_COLS)).slice(0, BRICK_COLS));
}

export function levelDef(n: number): LevelDef {
  if (n >= 1 && n <= RAW.length) {
    const raw = RAW[n - 1];
    return {
      number: n,
      name: `level.${n}`,
      scene: raw.scene,
      map: normaliseMap(raw.map),
      boss: raw.boss,
      music: isBossLevel(n) ? (n === 40 ? 'megaboss' : 'boss') : `level-${n}`,
      speed: 1 + (n - 1) * 0.012,
      critters: CRITTERS[raw.scene],
    };
  }
  return endlessLevel(n);
}

/** Survival / beyond-40 waves: a seeded random symmetric wall. */
export function endlessLevel(n: number): LevelDef {
  const scenes: SceneId[] = ['arcade', 'gameRoom', 'livingRoom', 'amusementPark', 'beach', 'woods', 'jungle'];
  const scene = scenes[(n - 1) % scenes.length];
  return {
    number: n,
    name: 'level.endless',
    scene,
    map: randomMap(n * 7919, 7 + Math.min(5, Math.floor(n / 4))),
    music: n % 5 === 0 ? 'survival' : `level-${((n - 1) % 39) + 1}`,
    speed: Math.min(1.6, 1 + (n - 1) * 0.02),
    critters: CRITTERS[scene],
  };
}

const SLOTS = 'abcdefgh';

/** Random mirrored wall, used by survival rows and endless waves. */
export function randomMap(seed: number, rows: number): string[] {
  const r = rng(seed);
  const out: string[] = [''];
  for (let y = 0; y < rows; y++) {
    const half: string[] = [];
    const slot = SLOTS[Math.floor(r() * SLOTS.length)];
    for (let x = 0; x < BRICK_COLS / 2; x++) {
      const p = r();
      let ch = '.';
      if (p < 0.62) ch = slot;
      else if (p < 0.72) ch = slot.toUpperCase();
      else if (p < 0.76) ch = 'M';
      else if (p < 0.79) ch = 'X';
      else if (p < 0.81) ch = '?';
      else if (p < 0.83) ch = 'I';
      else if (p < 0.85) ch = 'J';
      half.push(ch);
    }
    out.push(half.join('') + half.slice().reverse().join(''));
  }
  return out;
}

/** One random row for survival / progressive mode, pushed in at the top. */
export function randomRow(seed: number): string {
  return randomMap(seed, 1)[1];
}

/** Breakout 1976 wall: 8 rows, two of each colour, used by the classic variant. */
export function classicMap(): string[] {
  return ['', '', 'aaaaaaaaaaaaaa', 'aaaaaaaaaaaaaa', 'bbbbbbbbbbbbbb', 'bbbbbbbbbbbbbb', 'dddddddddddddd', 'dddddddddddddd', 'cccccccccccccc', 'cccccccccccccc'];
}
