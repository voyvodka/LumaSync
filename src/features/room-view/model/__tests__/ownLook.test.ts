import { Color } from "three";
import { describe, expect, it } from "vitest";

import { furnitureTile } from "@/features/room-map/model/paletteTiles";
import {
  CURTAIN_TONES,
  DESK_LEG_TONES,
  DESK_LEGS,
  FURNITURE_CATALOGUE,
  type FurnitureTone,
  type FurnitureType,
  type FurnitureVariant,
  PICTURE_TONES,
} from "@/shared/contracts/roomMap";

import { FURNITURE_TONE_COLORS, furnitureColours, type OwnLook, OWN_CURTAINS, OWN_FRAMES, ownCss, ownLegs, ownLook, toneCss } from "../furnitureModel";
import { WALL_PALETTE } from "../surfaceColours";

const rad = (degrees: number) => (degrees * Math.PI) / 180;

function lab(colour: string | number): [number, number, number] {
  const { r, g, b } = new Color(colour);
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const [x, y, z] = [f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047), f(0.2126 * r + 0.7152 * g + 0.0722 * b), f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883)];
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

/** How far two colours are apart to an eye, as CIEDE2000 has it: 1 is just to be seen side by side. The upholstery's
 *  cream beside the wood's white, which read as one, is 5.2. */
function apart(one: string | number, other: string | number): number {
  const [[l1, a1, b1], [l2, a2, b2]] = [lab(one), lab(other)];
  const mean = (Math.hypot(a1, b1) + Math.hypot(a2, b2)) / 2;
  const g = 1.5 - 0.5 * Math.sqrt(mean ** 7 / (mean ** 7 + 25 ** 7));
  const [c1, c2] = [Math.hypot(a1 * g, b1), Math.hypot(a2 * g, b2)];
  const hue = (a: number, b: number) => (((Math.atan2(b, a * g) * 180) / Math.PI) + 360) % 360;
  const [h1, h2] = [hue(a1, b1), hue(a2, b2)];
  const turn = ((h2 - h1 + 540) % 360) - 180;
  const [l, c, h] = [(l1 + l2) / 2, (c1 + c2) / 2, (h1 + turn / 2 + 360) % 360];
  const t = 1 - 0.17 * Math.cos(rad(h - 30)) + 0.24 * Math.cos(rad(2 * h)) + 0.32 * Math.cos(rad(3 * h + 6)) - 0.2 * Math.cos(rad(4 * h - 63));
  const dl = (l2 - l1) / (1 + (0.015 * (l - 50) ** 2) / Math.sqrt(20 + (l - 50) ** 2));
  const dc = (c2 - c1) / (1 + 0.045 * c);
  const dh = (2 * Math.sqrt(c1 * c2) * Math.sin(rad(turn / 2))) / (1 + 0.015 * c * t);
  const twist = -2 * Math.sqrt(c ** 7 / (c ** 7 + 25 ** 7)) * Math.sin(rad(60 * Math.exp(-(((h - 275) / 25) ** 2))));
  return Math.sqrt(dl ** 2 + dc ** 2 + dh ** 2 + twist * dc * dh);
}
const LEAST = 7;

const nearest = (colours: readonly (string | number)[]) => Math.min(...colours.flatMap((one, i) => colours.slice(i + 1).map((other) => apart(one, other))));
/** The discs a picker shows: its own, where that is one colour, and each tone that is not the same. */
const discs = (own: OwnLook, tones: readonly FurnitureTone[]) => [...(own.colours.length === 1 ? [ownCss(own)] : []), ...tones.filter((tone) => tone !== own.tone).map((tone) => toneCss(tone, own))];

const PIECES = Object.entries(FURNITURE_CATALOGUE).flatMap(([type, { variants, tones }]) =>
  (variants.length > 0 ? variants : [undefined]).map((variant) => [type as FurnitureType, variant as FurnitureVariant | undefined, tones as readonly FurnitureTone[]] as const),
);

describe("a picker's colours", () => {
  it.each(PIECES)("are told apart, each from each: %s %s", (type, variant, tones) => {
    const { piece, model } = furnitureTile(type, variant);
    expect(nearest(discs(ownLook(piece, model), tones))).toBeGreaterThan(LEAST);
  });

  it("are measured as the standard has it", () => {
    expect(apart(FURNITURE_TONE_COLORS.cream, FURNITURE_TONE_COLORS.white)).toBeCloseTo(5.2, 1);
    expect(apart(0xffffff, 0x000000)).toBeCloseTo(100, 0);
  });

  it("are for curtains, frames, a desk's legs and the walls too", () => {
    expect(nearest(discs(OWN_CURTAINS, CURTAIN_TONES))).toBeGreaterThan(LEAST);
    expect(nearest(discs(OWN_FRAMES, PICTURE_TONES))).toBeGreaterThan(LEAST);
    for (const legs of Object.values(DESK_LEGS))
      for (const top of FURNITURE_CATALOGUE.table.tones) expect(nearest(discs(ownLegs(legs, FURNITURE_TONE_COLORS[top]), DESK_LEG_TONES))).toBeGreaterThan(LEAST);
    expect(nearest(Object.values(WALL_PALETTE).map(({ wall }) => wall))).toBeGreaterThan(LEAST);
  });
});

describe("a piece's own look", () => {
  const own = (type: FurnitureType, variant?: FurnitureVariant) => {
    const { piece, model } = furnitureTile(type, variant);
    return ownLook(piece, model);
  };

  it("is the colour it is drawn in, whichever tone the piece has now, and names the tone that is the same", () => {
    expect(own("storage", "bookshelf")).toEqual({ colours: [FURNITURE_TONE_COLORS.oak], tone: "oak" });
    expect(own("storage", "wardrobe").tone).toBe("white");
    expect(own("chair", "armchair").tone).toBe("caramel");
    expect(own("chair", "dining").tone).toBe("sage");
    expect(own("plant").tone).toBe("cream");
    const { piece, model } = furnitureTile("storage", "bookshelf");
    expect(ownLook({ ...piece, tone: "black" }, model)).toEqual(ownLook(piece, model));
  });

  it("is of two colours, or none of the tones, where that is how the piece is made", () => {
    expect(own("storage", "sideboard")).toMatchObject({ colours: [expect.any(Number), FURNITURE_TONE_COLORS.oak] });
    expect(own("storage", "sideboard").tone).toBeUndefined();
    expect(own("kitchen", "fridge").tone).toBeUndefined();
  });

  // The picker offers it no more, and a room that has it is drawn as it was.
  it("leaves a stored tone that is the same as it is stored", () => {
    const { piece, model } = furnitureTile("storage", "bookshelf");
    expect(furnitureColours({ ...piece, tone: "oak" }, model)).toEqual({ ...furnitureColours(piece, model), woodToned: true });
  });
});
