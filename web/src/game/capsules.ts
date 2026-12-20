// Capsule appearance shared by both renderers and the help screen.
import type { PowerUpKind } from './types';

export const CAPSULE_LETTER: Record<PowerUpKind, string> = {
  expand: 'E',
  shrink: 'R',
  catch: 'C',
  laser: 'L',
  slow: 'S',
  fast: 'Q',
  multi: 'D',
  fire: 'F',
  life: 'P',
  warp: 'B',
  magnet: 'M',
  shield: 'N',
};

export const CAPSULE_COLOR: Record<PowerUpKind, string> = {
  expand: '#3e8bff',
  shrink: '#d63c3c',
  catch: '#38c76a',
  laser: '#ff4747',
  slow: '#ff9f2e',
  fast: '#b8323a',
  multi: '#33d1ff',
  fire: '#ff6a00',
  life: '#9a9aa6',
  warp: '#ff66d1',
  magnet: '#8a5cff',
  shield: '#2fd6c3',
};

export const BAD_CAPSULES: ReadonlySet<PowerUpKind> = new Set(['shrink', 'fast']);
