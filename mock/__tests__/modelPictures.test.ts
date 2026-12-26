import { describe, expect, it } from "vitest";

import madeLamps from "../../src/features/room-map/ui/objects/lampPictures/made.json";
import made from "../../src/features/room-map/ui/objects/modelPictures/made.json";
import { lampPicture, modelPicture } from "../../src/features/room-map/ui/objects/pictures";
import { FIXTURE_ORDER } from "../../src/features/room-view/model/lampFamily";
import { lampShape, PICTURED, type Shape, shapeOf } from "../modelPictures/shape";

// Fails for a new model, and for one that no longer looks as it did: `node scripts/build/model-pictures.mjs` draws them.
describe("the pictures of the furniture models and the lamps", () => {
  const isAsDrawn = (picture: string | undefined, drawn: number[] | undefined, now: Shape) => {
    expect(picture).toBeDefined();
    expect(drawn).toBeDefined();
    expect(now[0]).toBe(drawn![0]);
    // A hundredth to either side: a sine is not the same number on every machine.
    for (const [i, part] of now.entries()) expect(Math.abs(part - drawn![i]!)).toBeLessThan(0.0101);
  };
  it.each(PICTURED)("has $name, as the model is now", (one) => isAsDrawn(modelPicture(one.type, one.variant), (made as unknown as Record<string, number[]>)[one.name], shapeOf(one)));
  it.each(FIXTURE_ORDER)("has the lamp %s, as it is now", (family) => isAsDrawn(lampPicture(family), (madeLamps as unknown as Record<string, number[]>)[family], lampShape(family)));

  it("keeps none of a model that went", () => {
    expect(Object.keys(made).sort()).toEqual(PICTURED.map(({ name }) => name).sort());
    expect(Object.keys(madeLamps).sort()).toEqual([...FIXTURE_ORDER].sort());
  });
});
