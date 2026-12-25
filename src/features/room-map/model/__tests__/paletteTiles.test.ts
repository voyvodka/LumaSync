import { describe, expect, it } from "vitest";

import { FURNITURE_TYPES } from "@/shared/contracts/roomMap";

import { furnitureTile } from "../paletteTiles";

describe("furnitureTile", () => {
  it("reads each type alone at its default size as the 3D room would", () => {
    expect(Object.values(FURNITURE_TYPES).map((type) => [type, furnitureTile(type).model])).toEqual([
      ["sofa", { kind: "upholstered", seats: 3, arms: true, corner: null }],
      ["table", { kind: "diningTable" }],
      ["chair", { kind: "diningChair" }],
      ["bed", { kind: "bed" }],
      ["storage", { kind: "cabinet", doors: 3 }],
      ["plant", { kind: "plant", style: "topiary" }],
      ["rug", { kind: "rug", round: false }],
      ["kitchen", { kind: "counter" }],
      ["other", { kind: "box" }],
    ]);
  });

  it("finds a tile by its type", () => {
    expect(furnitureTile("bed").piece).toMatchObject({ width: 1.6, height: 2.05 });
  });

  it("reads a named model as itself, at its own size", () => {
    expect(furnitureTile("table", "desk")).toMatchObject({ model: { kind: "desk" }, piece: { variant: "desk", width: 1.4, height: 0.7 } });
    expect(furnitureTile("storage", "bookshelf")).toMatchObject({ model: { kind: "bookshelf" }, piece: { width: 0.9, height: 0.32 } });
    expect(furnitureTile("other", "speaker").model.kind).toBe("speaker");
  });
});
