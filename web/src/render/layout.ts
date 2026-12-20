// Responsive layout: where the playfield sits on screen for any viewport,
// from a portrait phone to a 4K TV. Shared by both renderers and the DOM HUD.
import { FIELD_H, FIELD_W } from '../game/types';

export const FRAME = 34; // frame thickness in field units

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Layout {
  width: number;
  height: number;
  /** css px per field unit */
  scale: number;
  /** screen position of field (0,0) */
  ox: number;
  oy: number;
  /** field rectangle in css px (without the frame) */
  field: Rect;
  landscape: boolean;
  /** side panels in landscape, top bar in portrait */
  left: Rect;
  right: Rect;
  top: Rect;
}

export function computeLayout(width: number, height: number): Layout {
  const landscape = width / height > 1.15;
  const pad = Math.max(6, Math.min(width, height) * 0.015);
  const fw = FIELD_W + FRAME * 2;
  const fh = FIELD_H + FRAME * 2 + 40; // + room for the hero's feet
  let scale: number;
  let topH = 0;
  if (landscape) {
    scale = Math.min((height - pad * 2) / fh, (width * 0.6) / fw);
  } else {
    topH = Math.max(56, Math.min(110, height * 0.085));
    scale = Math.min((height - topH - pad * 2) / fh, (width - pad * 2) / fw);
  }
  const fieldW = FIELD_W * scale;
  const fieldH = FIELD_H * scale;
  const ox = (width - fieldW) / 2;
  const oy = landscape ? (height - fh * scale) / 2 + FRAME * scale : topH + pad + FRAME * scale;
  const frameL = ox - FRAME * scale;
  const frameR = ox + fieldW + FRAME * scale;
  return {
    width,
    height,
    scale,
    ox,
    oy,
    field: { x: ox, y: oy, w: fieldW, h: fieldH },
    landscape,
    left: { x: pad, y: pad, w: Math.max(0, frameL - pad * 2), h: height - pad * 2 },
    right: { x: frameR + pad, y: pad, w: Math.max(0, width - frameR - pad * 2), h: height - pad * 2 },
    top: { x: pad, y: pad, w: width - pad * 2, h: topH },
  };
}
