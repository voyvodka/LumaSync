import { Box3, type BufferAttribute } from "three";
import { describe, expect, it } from "vitest";

import type { FurniturePlacement } from "@/shared/contracts/roomMap";

import { FURNITURE_TONE_COLORS, type FurnitureModel } from "../../../model/furnitureModel";
import * as accents from "../accents";
import { furnitureParts, groundShade } from "../furniture";
import { PALETTE } from "../palette";
import type { Part } from "../parts";

const piece = (id: string, type: FurniturePlacement["type"], x: number, y: number, width: number, height: number, rotation = 0): FurniturePlacement => ({
  id,
  type,
  x,
  y,
  width,
  height,
  rotation,
});

describe("furnitureParts — every model stays inside its footprint", () => {
  const MODELS: FurnitureModel[] = [
    { kind: "upholstered", seats: 1, arms: false, corner: null },
    { kind: "upholstered", seats: 1, arms: true, corner: null },
    { kind: "upholstered", seats: 3, arms: true, corner: null },
    { kind: "upholstered", seats: 3, arms: true, corner: "left" },
    { kind: "upholstered", seats: 3, arms: true, corner: "right" },
    { kind: "diningChair" },
    { kind: "officeChair" },
    { kind: "bench" },
    { kind: "desk", screenX: 0.2 },
    { kind: "desk", screenX: null },
    { kind: "coffeeTable" },
    { kind: "sideTable", round: true },
    { kind: "sideTable", round: false },
    { kind: "diningTable" },
    { kind: "cabinet", doors: 3 },
    { kind: "bookshelf" },
    { kind: "wardrobe" },
    { kind: "nightstand" },
    { kind: "tvUnit" },
    { kind: "bed" },
    { kind: "plant", style: "topiary" },
    { kind: "plant", style: "leafy" },
    { kind: "plant", style: "palm" },
    { kind: "rug", round: false },
    { kind: "rug", round: true },
    { kind: "stool" },
    { kind: "beanbag" },
    { kind: "dresser" },
    { kind: "counter" },
    { kind: "island" },
    { kind: "fridge" },
    { kind: "box" },
  ];
  // Including the maintainer's own 3.81 × 0.17 m piece, a shape no template makes.
  const SIZES: Array<[number, number]> = [
    [0.4, 0.4],
    [0.55, 0.5],
    [0.9, 0.85],
    [2.1, 0.9],
    [2.8, 1.7],
    [1.6, 2.05],
    [3.81, 0.17],
  ];
  const EPS = 0.0015;

  for (const model of MODELS) {
    for (const [w, d] of SIZES) {
      it(`${JSON.stringify(model)} at ${w} × ${d} m`, () => {
        const parts = furnitureParts(piece("p", "other", 0, 0, w, d), model);
        expect(parts.length).toBeGreaterThan(0);
        const box = new Box3();
        for (const part of parts) {
          part.geometry.computeBoundingBox();
          if (part.geometry.boundingBox) box.union(part.geometry.boundingBox);
          part.geometry.dispose();
        }
        expect(box.min.x).toBeGreaterThanOrEqual(-w / 2 - EPS);
        expect(box.max.x).toBeLessThanOrEqual(w / 2 + EPS);
        expect(box.min.z).toBeGreaterThanOrEqual(-d / 2 - EPS);
        expect(box.max.z).toBeLessThanOrEqual(d / 2 + EPS);
        expect(box.min.y).toBeGreaterThanOrEqual(-EPS);
        expect(box.max.y).toBeLessThanOrEqual(2.05);
      });
    }
  }
});

describe("furnitureParts — every model stands on the floor", () => {
  const REAL: ReadonlyArray<readonly [FurnitureModel, number, number]> = [
    [{ kind: "upholstered", seats: 1, arms: false, corner: null }, 0.55, 0.7],
    [{ kind: "upholstered", seats: 1, arms: true, corner: null }, 0.85, 0.85],
    [{ kind: "upholstered", seats: 3, arms: true, corner: null }, 2.1, 0.9],
    [{ kind: "upholstered", seats: 3, arms: true, corner: "left" }, 2.6, 1.6],
    [{ kind: "diningChair" }, 0.48, 0.5],
    [{ kind: "officeChair" }, 0.62, 0.62],
    [{ kind: "bench" }, 1.2, 0.4],
    [{ kind: "stool" }, 0.4, 0.4],
    [{ kind: "beanbag" }, 0.9, 0.9],
    [{ kind: "desk", screenX: 0 }, 1.4, 0.7],
    [{ kind: "coffeeTable" }, 1.1, 0.6],
    [{ kind: "diningTable" }, 1.6, 0.9],
    [{ kind: "sideTable", round: true }, 0.5, 0.5],
    [{ kind: "sideTable", round: false }, 0.6, 0.4],
    [{ kind: "bed" }, 1.6, 2.05],
    [{ kind: "cabinet", doors: 4 }, 1.6, 0.45],
    [{ kind: "bookshelf" }, 1, 0.32],
    [{ kind: "wardrobe" }, 2, 0.6],
    [{ kind: "nightstand" }, 0.45, 0.4],
    [{ kind: "tvUnit" }, 2, 0.45],
    [{ kind: "dresser" }, 1, 0.5],
    [{ kind: "counter" }, 2.4, 0.62],
    [{ kind: "island" }, 1.8, 0.9],
    [{ kind: "fridge" }, 0.7, 0.68],
    [{ kind: "plant", style: "palm" }, 0.7, 0.7],
    [{ kind: "box" }, 0.6, 0.6],
  ];

  it.each(REAL.map(([model, w, d]) => [JSON.stringify(model), model, w, d] as const))("%s", (_name, model, w, d) => {
    let lowest = Number.POSITIVE_INFINITY;
    for (const { geometry } of furnitureParts(piece("p", "other", 0, 0, w, d), model)) {
      geometry.computeBoundingBox();
      lowest = Math.min(lowest, geometry.boundingBox!.min.y);
      geometry.dispose();
    }
    expect(lowest).toBeGreaterThan(-0.0015);
    expect(lowest).toBeLessThan(0.004);
  });
});

const boxOf = ({ geometry }: Part) => {
  geometry.computeBoundingBox();
  return geometry.boundingBox!;
};

describe("furnitureParts — what faces whom", () => {
  // An island's fronts are turned to the cook, which carried its oven to the sink's end.
  it.each([
    ["counter", 2.4],
    ["counter", 1.8],
    ["island", 1.8],
    ["island", 2.4],
  ] as const)("keeps the oven under the hob: %s, %s m", (kind, w) => {
    const black = furnitureParts(piece("k", "kitchen", 0, 0, w, 0.9), { kind }).filter((part) => part.color === PALETTE.glassBlack).map(boxOf);
    const oven = black.find((box) => box.max.y < 0.8)!;
    const hob = black.find((box) => box.min.y > 0.8)!;
    const middle = (oven.min.x + oven.max.x) / 2;
    expect(middle).toBeGreaterThan(hob.min.x);
    expect(middle).toBeLessThan(hob.max.x);
  });

  // The screen faces the room whichever way the desk is turned, so the sitter is on that side: the
  // drawer opened into the wall.
  it.each([0, 180])("opens a desk's drawer toward the sitter, the desk turned %s°", (rotation) => {
    const parts = furnitureParts(piece("d", "table", 0, 0, 1.4, 0.7, rotation), { kind: "desk", screenX: 0 });
    const handle = boxOf(parts.find((part) => part.color === PALETTE.handle)!);
    const toRoom = ((handle.min.z + handle.max.z) / 2) * (rotation === 0 ? 1 : -1);
    expect(toRoom).toBeGreaterThan(0.25);
  });
});

describe("groundShade", () => {
  // One shadow the size of the box darkened the floor in an L's open corner, where nothing stands.
  it("leaves the open corner of an L in the light, whichever side its chaise is on", () => {
    for (const corner of ["left", "right"] as const) {
      const [w, d] = [2.6, 1.6];
      const patches = groundShade(piece("p", "sofa", 0, 0, w, d), { kind: "upholstered", seats: 3, arms: true, corner });
      const under = (x: number, z: number) => patches.some((p) => Math.abs(x - p.x) <= p.hw && Math.abs(z - p.z) <= p.hd);
      const side = corner === "left" ? -1 : 1;
      expect(under(side * (w / 2 - 0.1), -d / 2 + 0.1)).toBe(true);
      expect(under(-side * (w / 2 - 0.1), -d / 2 + 0.1)).toBe(false);
      expect(under(0, d / 2 - 0.1)).toBe(true);
    }
  });

  it("shades a round piece round, and a plant by its pot rather than its spread", () => {
    expect(groundShade(piece("p", "chair", 0, 0, 0.4, 0.4), { kind: "stool" })[0]!.round).toBe(true);
    const [pot] = groundShade(piece("p", "plant", 0, 0, 0.7, 0.7), { kind: "plant", style: "palm" });
    expect(pot!.hw).toBeLessThan(0.2);
  });
});

describe("furnitureParts — the throw over a sofa's arm", () => {
  it("lays no face on a face of the sofa it covers", () => {
    const parts = furnitureParts(piece("p", "sofa", 0, 0, 2.1, 0.9), { kind: "upholstered", seats: 3, arms: true, corner: null });
    const boxes = parts.map((part) => {
      part.geometry.computeBoundingBox();
      return { box: part.geometry.boundingBox!.clone(), color: part.color };
    });
    const overlaps = (lo1: number, hi1: number, lo2: number, hi2: number) => Math.min(hi1, hi2) - Math.max(lo1, lo2) > 0.002;
    const coplanar: string[] = [];
    boxes.forEach((a, i) => {
      boxes.forEach((b, j) => {
        if (j <= i || a.color === b.color) return;
        if (!overlaps(a.box.min.y, a.box.max.y, b.box.min.y, b.box.max.y) || !overlaps(a.box.min.z, a.box.max.z, b.box.min.z, b.box.max.z)) return;
        for (const fa of [a.box.min.x, a.box.max.x]) {
          for (const fb of [b.box.min.x, b.box.max.x]) if (fa > 0 && Math.abs(fa - fb) < 0.001) coplanar.push(`${i}/${j} at x=${fa.toFixed(4)}`);
        }
      });
    });
    expect(coplanar).toEqual([]);
  });
});

describe("furnitureParts — a computer and a speaker", () => {
  const boxOf = (parts: Part[]) => {
    const box = new Box3();
    for (const part of parts) box.union(new Box3().setFromBufferAttribute(part.geometry.getAttribute("position") as BufferAttribute));
    return box;
  };
  const MODELS = [
    ["computer", { kind: "computer", base: 0, on: null, under: null }, 0.22, 0.45, 0.46],
    ["speaker", { kind: "speaker", base: 0.755, on: "furniture-desk" }, 0.17, 0.2, 0.27],
  ] as const satisfies ReadonlyArray<readonly ["computer" | "speaker", FurnitureModel, number, number, number]>;

  it.each(MODELS)("builds a %s inside its footprint and its height, from what it stands on up", (variant, model, w, d, tall) => {
    for (const [width, height, topMeters] of [[w, d, undefined], [w * 1.8, d * 0.7, 0.6], [0.1, 0.1, undefined]] as const) {
      const item = { ...piece("x", "other", 0, 0, width, height), variant, topMeters };
      for (const parts of [furnitureParts(item, model, accents), furnitureParts(item, model)]) {
        const box = boxOf(parts);
        expect(box.min.x).toBeGreaterThanOrEqual(-width / 2 - 1e-4);
        expect(box.max.x).toBeLessThanOrEqual(width / 2 + 1e-4);
        expect(box.min.z).toBeGreaterThanOrEqual(-height / 2 - 0.002);
        expect(box.max.z).toBeLessThanOrEqual(height / 2 + 1e-4);
        expect(box.min.y).toBeCloseTo(0, 4);
        expect(box.max.y).toBeCloseTo(topMeters ?? tall, 2);
      }
    }
  });

  // Placed facing the sitter, a case with one glass side showed the room its painted one.
  it("has a computer's glass on both sides, lighter than a black case", () => {
    const [, model] = MODELS[0];
    const parts = furnitureParts({ ...piece("x", "other", 0, 0, 0.22, 0.45), variant: "computer", tone: "black" }, model, accents);
    const sides = parts.filter((part) => boxOf([part]).max.x - boxOf([part]).min.x < 0.01);
    expect(sides.map((part) => Math.sign(boxOf([part]).max.x + boxOf([part]).min.x)).sort()).toEqual([-1, 1]);
    for (const side of sides) expect(side.color).toBeGreaterThan(FURNITURE_TONE_COLORS.black);
  });

  it("is a plain block of its colour until its model has been read", () => {
    const [, model] = MODELS[0];
    const parts = furnitureParts({ ...piece("x", "other", 0, 0, 0.22, 0.45), variant: "computer", tone: "white" }, model);
    expect(parts).toHaveLength(1);
    expect(parts[0]!.color).toBe(FURNITURE_TONE_COLORS.white);
  });
});
