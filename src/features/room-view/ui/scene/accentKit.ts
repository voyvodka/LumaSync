// What the accents' own chunk builds from. Handed to it rather than imported by it: a static import back
// into the 3D room's chunk has to be fetched with it, and `chunk-budget.mjs` fails the build for one.
import { BufferAttribute, Color } from "three";

import { CURTAIN_FOLD, CURTAIN_OUT } from "../../model/curtains";
import { FURNITURE_TONE_COLORS } from "../../model/furnitureModel";
import { armPost } from "../../model/screenHold";
import { PALETTE } from "./palette";
import { ball, bar, block, type Part, ring, rounded, strap, turned } from "./parts";

export const KIT = { PALETTE, TONES: FURNITURE_TONE_COLORS, CURTAIN_FOLD, CURTAIN_OUT, armPost, ball, bar, block, ring, rounded, strap, turned, shaded, shade };

export function shade(hex: number, factor: number): number {
  return new Color(hex).multiplyScalar(factor).getHex();
}

/** `part` darkened point by point, by what `shade` says of its place: 1 leaves the colour as it is. */
function shaded(part: Part, shade: (x: number, y: number, z: number) => number): Part {
  const at = part.geometry.getAttribute("position");
  const tones = new Float32Array(at.count * 3);
  for (let i = 0; i < at.count; i++) tones.fill(shade(at.getX(i), at.getY(i), at.getZ(i)), i * 3, i * 3 + 3);
  part.geometry.setAttribute("color", new BufferAttribute(tones, 3));
  return part;
}

export type AccentKit = typeof KIT;
