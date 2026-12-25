import { Box3, type BufferAttribute, Vector3 } from "three";
import { describe, expect, it } from "vitest";

import { furnitureTile } from "@/features/room-map/model/paletteTiles";
import { DEFAULT_ROOM_MAP, DESK_LEGS, DESK_SHAPES, FURNITURE_CATALOGUE, type FurniturePlacement, type FurnitureType, type FurnitureVariant } from "@/shared/contracts/roomMap";

import { needsAccents } from "../../../model/accentNeed";
import { autoVariant, classifyFurniture, FURNITURE_TONE_COLORS, type FurnitureModel } from "../../../model/furnitureModel";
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

describe("furnitureParts — every model at the size it comes in", () => {
  const all = Object.entries(FURNITURE_CATALOGUE).flatMap(([type, { variants }]) => variants.map((variant) => [type as FurnitureType, variant as FurnitureVariant] as const));

  it.each(all)("draws %s %s as itself, over nearly all of its footprint and not past it", (type, variant) => {
    const { piece, model } = furnitureTile(type, variant);
    expect(autoVariant(model)).toBe(variant);
    const box = new Box3();
    for (const part of furnitureParts(piece, model, accents)) {
      part.geometry.computeBoundingBox();
      box.union(part.geometry.boundingBox!);
      part.geometry.dispose();
    }
    const [w, d] = [box.max.x - box.min.x, box.max.z - box.min.z];
    expect(w).toBeLessThanOrEqual(piece.width + 0.003);
    expect(d).toBeLessThanOrEqual(piece.height + 0.003);
    // A plant's leaves are no box; anything else drawn much smaller would stand off the wall it is put against.
    if (type !== "plant") for (const share of [w / piece.width, d / piece.height]) expect(share).toBeGreaterThan(0.8);
  });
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

describe("furnitureParts — a desk of a picked shape on picked legs", () => {
  const desk = (over: Partial<FurniturePlacement> = {}): FurniturePlacement => ({ ...piece("d", "table", 0.5, 0, 1.6, 1.4), variant: "desk", ...over });
  const room = (...furniture: FurniturePlacement[]) => ({ ...DEFAULT_ROOM_MAP, furniture });
  const build = (item: FurniturePlacement, beside: FurniturePlacement[] = [], read = true) => furnitureParts(item, classifyFurniture(room(item, ...beside)).get(item.id)!, read ? accents : undefined);
  const boxOf = (parts: Part[]) => {
    const box = new Box3();
    for (const { geometry } of parts) {
      geometry.computeBoundingBox();
      box.union(geometry.boundingBox!);
    }
    return box;
  };
  const SIZES = [[0.3, 0.3], [0.4, 0.3], [0.7, 0.6], [0.8, 0.4], [0.9, 0.55], [1.2, 0.7], [1.2, 1.0], [1.6, 1.4], [2.4, 2.0], [3.2, 0.9]] as const;

  for (const deskShape of Object.values(DESK_SHAPES)) {
    for (const deskLegs of Object.values(DESK_LEGS)) {
      it(`keeps ${deskShape} on ${deskLegs} in its footprint, on the floor and at its height`, () => {
        for (const [width, height] of SIZES) {
          for (const topMeters of [undefined, 0.6, 1.2]) {
            // Its wall legs in the corner they need: one at the left wall, and one at the right.
            const x = deskShape === "cornerRight" ? DEFAULT_ROOM_MAP.dimensions.widthMeters - width : 0;
            const parts = build(desk({ x, width, height, deskShape, deskLegs, topMeters, deskLegTone: "white" }));
            const { min, max } = boxOf(parts);
            expect(max.x).toBeLessThanOrEqual(width / 2 + 0.0015);
            expect(min.x).toBeGreaterThanOrEqual(-width / 2 - 0.0015);
            expect(max.z).toBeLessThanOrEqual(height / 2 + 0.0015);
            expect(min.z).toBeGreaterThanOrEqual(-height / 2 - 0.0015);
            expect(max.y).toBeCloseTo(topMeters ?? 0.755);
            if (deskLegs === "wall") expect(min.y).toBeGreaterThan(0.2);
            else expect(min.y).toBeCloseTo(0, 2);
            for (const { geometry } of parts) for (const name of ["position", "normal"]) expect((geometry.getAttribute(name).array as Float32Array).every(Number.isFinite)).toBe(true);
          }
        }
      });
    }
  }

  // A stored height stretched the whole model: the keyboard and the top with it.
  it("lifts the top without stretching it", () => {
    const board = (topMeters: number) => boxOf([build(desk({ height: 0.7, deskLegs: "lift", topMeters }))[0]!]);
    for (const top of [0.6, 1.2]) expect(board(top).max.y - board(top).min.y).toBeCloseTo(0.03);
  });

  it("winds every face of the top and of a wall desk's cheeks outward", () => {
    for (const deskShape of Object.values(DESK_SHAPES)) {
      for (const { geometry } of build(desk({ x: deskShape === "cornerRight" ? DEFAULT_ROOM_MAP.dimensions.widthMeters - 1.6 : 0, deskShape, deskLegs: "wall" }))) {
        const [position, normal, index] = [geometry.getAttribute("position"), geometry.getAttribute("normal"), geometry.index!];
        const at = (attribute: typeof position, i: number) => new Vector3().fromBufferAttribute(attribute as BufferAttribute, index.getX(i));
        for (let i = 0; i < index.count; i += 3) {
          const [a, b, c] = [at(position, i), at(position, i + 1), at(position, i + 2)];
          const face = b.sub(a).cross(c.sub(a));
          if (face.length() > 1e-9) expect(face.normalize().dot(at(normal, i))).toBeGreaterThan(-0.05);
        }
      }
    }
  });

  it("keeps its chest and columns off a computer beneath, whichever came first", () => {
    const box = { hw: 0.11, hd: 0.225 };
    for (const deskLegs of ["lift", "drawers"] as const) {
      for (const width of [1.2, 1.4, 1.6]) {
        for (const x of [0.2, 0.5, width - 0.25]) {
          const item = desk({ width, height: 0.7, deskLegs });
          const computer: FurniturePlacement = { ...piece("pc", "other", item.x + x - box.hw, 0.1, 0.22, 0.45, 180), variant: "computer" };
          const at = { x: x - width / 2, z: 0.1 + box.hd - 0.35 };
          const meets = build(item, [computer]).filter((part) => {
            const { min, max } = boxOf([part]);
            const low = min.y < 0.45 && max.y > 0.04;
            return low && min.x < at.x + box.hw && max.x > at.x - box.hw && min.z < at.z + box.hd && max.z > at.z - box.hd;
          });
          expect(meets, `${deskLegs} ${width} ${x}`).toHaveLength(0);
        }
      }
    }
  });

  it("has its drawers at the sitter's side of a screen, though the desk is turned about under it", () => {
    const monitor = { x: 1, y: 0.1, width: 0.6, height: 0.05, screenKind: "monitor" as const };
    const item = desk({ height: 0.7, deskLegs: "drawers", rotation: 180 });
    const handles = furnitureParts(item, classifyFurniture({ ...room(item), tvAnchor: monitor }).get("d")!, accents).filter((part) => part.color === PALETTE.handle);
    // Built turned with the desk: its −z is the room's side.
    expect(handles.length).toBeGreaterThan(0);
    for (const part of handles) expect(boxOf([part]).min.z).toBeLessThan(-0.25);
  });

  it("lays the keyboard before a second monitor where the followed one is not on the desk, as it does before that", () => {
    const plain = { ...piece("d", "table", 0, 0, 1.6, 0.7), variant: "desk" as const };
    for (const look of [undefined, { shape: "straight" as const, legs: "wood" as const }]) {
      const spans = (model: FurnitureModel) => furnitureParts(plain, model, accents).map((part) => boxOf([part])).map(({ min, max }) => [min.toArray(), max.toArray()]);
      expect(spans({ kind: "desk", screenX: null, keys: { x: 0.2, turned: false }, ...(look && { look }) })).toEqual(spans({ kind: "desk", screenX: 0.2, ...(look && { look }) }));
    }
  });

  it("has its drawers at the room's side of the wall its front is at", () => {
    const { depthMeters } = DEFAULT_ROOM_MAP.dimensions;
    const item = desk({ x: -0.45, y: 1.5, height: 0.7, deskLegs: "drawers", rotation: 90 });
    for (const one of [item, { ...item, x: 1, y: depthMeters - 0.7, rotation: 0 }]) {
      const handles = build(one).filter((part) => part.color === PALETTE.handle);
      expect(handles.length).toBeGreaterThan(0);
      for (const part of handles) expect(boxOf([part]).min.z).toBeLessThan(-0.25);
    }
  });

  it("is the run alone, on the steel frame, until its models are read", () => {
    const { min, max } = boxOf(build(desk({ deskShape: "cornerLeft", topMeters: 1.1 }), [], false));
    expect(min.z).toBeCloseTo(-0.7);
    expect(max.z).toBeCloseTo(0);
    expect(max.y).toBeCloseTo(1.1);
  });

  it("leaves the open corner of an L in the light", () => {
    const item = desk({ deskShape: "cornerRight" });
    const shades = groundShade(item, classifyFurniture(room(item)).get("d")!);
    expect(shades).toHaveLength(2);
    expect(shades.some((s) => Math.abs(-0.4 - s.x) < s.hw && Math.abs(0.4 - s.z) < s.hd)).toBe(false);
  });

  it("asks for its models only where a desk has something picked", () => {
    expect(needsAccents(room(desk()))).toBe(false);
    expect(needsAccents(room(desk({ deskLegs: "frame", deskShape: "straight" })))).toBe(false);
    expect(needsAccents(room(desk({ deskLegTone: "white" })))).toBe(true);
    expect(needsAccents(room(desk({ variant: "dining", deskShape: "curved" })))).toBe(false);
  });
});
