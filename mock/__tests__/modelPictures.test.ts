import { describe, expect, it } from "vitest";

import { modelPicture } from "../../src/features/room-map/ui/objects/ModelGrid";
import made from "../../src/features/room-map/ui/objects/modelPictures/made.json";
import { PICTURED, shapeOf } from "../modelPictures/shape";

// Fails for a new model, and for one that no longer looks as it did: `node scripts/build/model-pictures.mjs` draws them.
describe("the furniture models' pictures", () => {
  it.each(PICTURED)("has $name, as the model is now", (pictured) => {
    expect(modelPicture(pictured.type, pictured.variant)).toBeDefined();
    const drawn = (made as unknown as Record<string, number[]>)[pictured.name];
    expect(drawn).toBeDefined();
    const now = shapeOf(pictured);
    expect(now[0]).toBe(drawn![0]);
    // A hundredth to either side: a sine is not the same number on every machine.
    for (const [i, part] of now.entries()) expect(Math.abs(part - drawn![i]!)).toBeLessThan(0.0101);
  });

  it("keeps none of a model that went", () => {
    expect(Object.keys(made).sort()).toEqual(PICTURED.map(({ name }) => name).sort());
  });
});
