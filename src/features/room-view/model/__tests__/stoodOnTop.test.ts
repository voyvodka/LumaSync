import { describe, expect, it } from "vitest";

import { DEFAULT_ROOM_MAP, type FurniturePlacement } from "@/shared/contracts/roomMap";

import { baseOf, classifyFurniture, drawnTop } from "../furnitureModel";

const wardrobe: FurniturePlacement = { id: "w", type: "storage", variant: "wardrobe", x: 1, y: 0, width: 1.6, height: 0.6 };
const read = (item: FurniturePlacement, host = wardrobe) => classifyFurniture({ ...DEFAULT_ROOM_MAP, furniture: [item, host] }).get(item.id)!;
const box: FurniturePlacement = { id: "b", type: "other", x: 1.2, y: 0.05, width: 0.5, height: 0.5 };

describe("small things on top of a piece", () => {
  it("stands a box and a plant on the wardrobe they are all within, no taller than leaves them in the room", () => {
    for (const item of [box, { ...box, type: "plant" as const, variant: "leafy" as const }]) {
      const model = read(item);
      expect(model).toMatchObject({ base: 2, on: "furniture-w" });
      expect(baseOf(model) + drawnTop(item, model)).toBeLessThan(2.5);
    }
    expect(drawnTop({ ...box, topMeters: 0.45 }, read(box))).toBe(0.45);
  });

  it("leaves one that reaches past it, and one within a desk's outline, on the floor", () => {
    expect(baseOf(read({ ...box, y: 0.3 }))).toBe(0);
    expect(baseOf(read(box, { ...wardrobe, type: "table", variant: "desk" }))).toBe(0);
  });
});
