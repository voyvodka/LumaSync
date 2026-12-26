import { describe, expect, it } from "vitest";

import { DEFAULT_ROOM_MAP, FURNITURE_CATALOGUE, FURNITURE_TYPES, type FurniturePlacement, type FurnitureType, type FurnitureVariant } from "@/shared/contracts/roomMap";

import { FURNITURE_DEFAULT_SIZE, modelSize, remodelFurniture as remodelIn, retypeFurniture } from "../furnitureKinds";
import { buildFootprint } from "../roomFootprint";
import { boxAround } from "../roomGroups";

const room = { ...DEFAULT_ROOM_MAP, dimensions: { widthMeters: 5, depthMeters: 4, heightMeters: 2.5 } };
const remodelFurniture = (item: FurniturePlacement, variant: FurnitureVariant | undefined, walls: Parameters<typeof remodelIn>[2] = room) => remodelIn(item, variant, walls);

const table: FurniturePlacement = { id: "t", type: "table", x: 0, y: 0, width: 1, height: 0.6, variant: "dining", tone: "oak" };

describe("retypeFurniture", () => {
  it("drops the height, which belonged to what the piece was", () => {
    expect(retypeFurniture({ ...table, type: "storage", topMeters: 2.2 }, "chair").topMeters).toBeUndefined();
  });

  it("clears a variant and a tone the new type does not take", () => {
    // `dining` is a chair's variant too, but oak is no chair's tone.
    expect(retypeFurniture(table, "chair")).toEqual({ type: "chair", variant: "dining", tone: undefined, topMeters: undefined });
    expect(retypeFurniture(table, "bed")).toEqual({ type: "bed", variant: undefined, tone: undefined, topMeters: undefined });
  });

  it("keeps what still fits", () => {
    expect(retypeFurniture(table, "storage")).toEqual({ type: "storage", variant: undefined, tone: "oak", topMeters: undefined });
  });
});

describe("a monitor that becomes something else", () => {
  const monitor: FurniturePlacement = { id: "m", type: "other", variant: "monitor", x: 1, y: 1, width: 0.336, height: 0.2, screenAspect: "9:16", screenStyle: "arm" };
  const room = { dimensions: { widthMeters: 5, depthMeters: 4, heightMeters: 2.5 } };

  // Made a monitor again at a monitor's own width, the shape kept from before drew a panel over a metre tall.
  it("gives up its shape and its stand, and is a 16:9 one when it is made a monitor again", () => {
    const box = { ...monitor, ...remodelFurniture(monitor, "computer", room) };
    expect([box.screenAspect, box.screenStyle]).toEqual([undefined, undefined]);
    expect({ ...box, ...remodelFurniture(box, "monitor", room) }).toMatchObject({ width: 0.598, height: 0.2, screenAspect: undefined });
    expect({ ...monitor, ...retypeFurniture(monitor, "table") }).toMatchObject({ screenAspect: undefined, screenStyle: undefined });
  });

  it("changes nothing of a piece that names neither", () => {
    expect(retypeFurniture({ ...monitor, screenAspect: undefined, screenStyle: undefined }, "sofa")).not.toHaveProperty("screenAspect");
  });
});

describe("a desk that becomes something else", () => {
  const corner: FurniturePlacement = { id: "d", type: "table", variant: "desk", x: 1, y: 0, width: 1.6, height: 1.4, deskShape: "cornerLeft", deskLegs: "lift" };

  // At the size of the box round both its arms it was a slab over the chair in its open corner.
  it("keeps its run and gives up its wing, its shape and its legs", () => {
    const run = { x: 1, y: 0, width: 1.6, height: 0.7, deskShape: undefined, deskLegs: undefined };
    expect(remodelFurniture(corner, "dining")).toEqual({ variant: "dining", ...run });
    expect(retypeFurniture(corner, "storage")).toMatchObject({ type: "storage", ...run });
  });

  it("keeps the edge it had its back to, turned as it is", () => {
    // Turned a quarter, its back is the plan's right: the run stays there.
    const turned = remodelFurniture({ ...corner, rotation: 90 }, "dining");
    expect(turned.x! + turned.width! / 2 + turned.height! / 2).toBeCloseTo(1.8 + 0.7);
  });

  it("changes nothing else of a table with none of them, or of one read again", () => {
    expect(remodelFurniture(table, "coffee")).toEqual({ variant: "coffee" });
    expect(remodelFurniture(corner, undefined)).toEqual({ variant: undefined });
  });
});

describe("a piece that takes another model", () => {
  const box = (item: FurniturePlacement) => {
    const { x0, x1, y0, y1 } = boxAround(item);
    return [x0, x1, y0, y1].map((v) => Math.round(v * 1000) / 1000 + 0);
  };
  const counter: FurniturePlacement = { id: "k", type: "kitchen", variant: "counter", x: 1, y: 1.5, width: 2.4, height: 0.62 };

  // A fridge picked from a counter was 2.4 m wide.
  it("takes that one's size about its middle, and its first size back with its first model", () => {
    const fridge = { ...counter, ...remodelFurniture(counter, "fridge") };
    expect(fridge).toMatchObject({ variant: "fridge", width: 0.7, height: 0.68, x: 1.85, y: 1.47 });
    expect({ ...fridge, ...remodelFurniture(fridge, "counter") }).toEqual(counter);
    expect({ ...fridge, ...remodelFurniture(fridge, undefined) }).toMatchObject({ variant: undefined, width: 2.4, height: 0.62 });
  });

  it("keeps a size the user set, however little it differs past a centimetre", () => {
    expect(remodelFurniture({ ...counter, width: 2.42 }, "fridge")).toEqual({ variant: "fridge" });
    expect(remodelFurniture({ ...counter, height: 0.6 }, "island")).toEqual({ variant: "island" });
    expect(remodelFurniture({ ...counter, width: 2.409 }, "fridge")).toMatchObject({ width: 0.7 });
  });

  const chest: FurniturePlacement = { id: "c", type: "storage", variant: "sideboard", x: 1, y: 0, width: 1.6, height: 0.45 };
  it.each([
    ["the TV wall", { x: 1, y: 0, rotation: 180 }, [1.35, 2.25, 0, 0.32]],
    ["the back wall", { x: 1, y: 3.55, rotation: 0 }, [1.35, 2.25, 3.68, 4]],
    ["the left wall", { x: -0.575, y: 1.275, rotation: 90 }, [0, 0.32, 1.05, 1.95]],
    ["the right wall", { x: 3.975, y: 1.275, rotation: 270 }, [4.68, 5, 1.05, 1.95]],
    // Its side to the corner too: both stay.
    ["a corner", { x: 0, y: 0, rotation: 180 }, [0, 0.9, 0, 0.32]],
  ])("keeps its back on %s", (_, at, now) => {
    const item = { ...chest, ...at };
    expect(box({ ...item, ...remodelFurniture(item, "bookshelf") })).toEqual(now);
  });

  it("is held out of the walls and a room's cut corner as it grows", () => {
    const shelf: FurniturePlacement = { ...chest, variant: "nightstand", x: 0.1, y: 1, width: 0.45, height: 0.4 };
    expect(box({ ...shelf, ...remodelFurniture(shelf, "tvUnit") }).slice(0, 2)).toEqual([0.1, 1.9]);
    const L = { ...room, footprint: buildFootprint({ kind: "L", corner: "topRight", width: 2, depth: 2 }, room.dimensions) };
    const beside: FurniturePlacement = { ...shelf, x: 2.3, y: 1 };
    expect(box({ ...beside, ...remodelFurniture(beside, "tvUnit", L) }).slice(0, 2)).toEqual([0.95, 2.75]);
  });

  it("gives up a wing and takes its new size in the same step", () => {
    const desk: FurniturePlacement = { id: "d", type: "table", variant: "desk", x: 1.8, y: 0, width: 1.4, height: 0.7, deskLegs: "wood" };
    expect(remodelFurniture(desk, "dining")).toEqual({ variant: "dining", deskLegs: undefined, x: 1.7, y: 0, width: 1.6, height: 0.9 });
  });
});

describe("modelSize", () => {
  const all = Object.entries(FURNITURE_CATALOGUE).flatMap(([type, { variants }]) => variants.map((variant) => [type as FurnitureType, variant as FurnitureVariant] as const));

  it.each(all)("has a real one for %s %s", (type, variant) => {
    const { width, depth } = modelSize(type, variant);
    for (const side of [width, depth]) expect(side >= (variant === "mirror" || variant === "radiator" ? 0.05 : 0.15) && side <= 2.6).toBe(true);
  });

  it("gives a type with no model picked its own", () => {
    for (const type of Object.values(FURNITURE_TYPES)) expect(modelSize(type)).toBe(FURNITURE_DEFAULT_SIZE[type]);
  });
});

describe("FURNITURE_DEFAULT_SIZE", () => {
  it("gives every type a real footprint, a sofa wider than deep and a bed deeper than wide", () => {
    for (const type of Object.values(FURNITURE_TYPES)) {
      expect(FURNITURE_DEFAULT_SIZE[type].width).toBeGreaterThan(0);
      expect(FURNITURE_DEFAULT_SIZE[type].depth).toBeGreaterThan(0);
    }
    expect(FURNITURE_DEFAULT_SIZE.sofa.width).toBeGreaterThan(FURNITURE_DEFAULT_SIZE.sofa.depth);
    expect(FURNITURE_DEFAULT_SIZE.bed.depth).toBeGreaterThan(FURNITURE_DEFAULT_SIZE.bed.width);
  });
});
