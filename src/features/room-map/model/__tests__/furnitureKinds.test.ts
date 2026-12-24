import { describe, expect, it } from "vitest";

import { FURNITURE_TYPES, type FurniturePlacement } from "@/shared/contracts/roomMap";

import { FURNITURE_DEFAULT_SIZE, remodelFurniture, retypeFurniture } from "../furnitureKinds";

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
