import { describe, expect, it } from "vitest";

import { PAINT_LENGTH, type Painted, type PaintLook } from "@/shared/contracts/painting";

import { colourLights, dimLights, likeTheOthers, ownBackground, ownLook } from "../lightColours";

const RED = { r: 255, g: 0, b: 0 };
const BLUE = { r: 0, g: 0, b: 255 };
const whole = (look: PaintLook) => [{ from: 0, to: PAINT_LENGTH, ...look }];
const HALF = { desk: [{ from: 5000, to: PAINT_LENGTH, ...RED }] };

describe("a colour for the lights that are picked", () => {
  it("is laid whole on each, and leaves each as bright as it was and the others alone", () => {
    const painted = { desk: whole({ ...RED, share: 30 }), hall: whole(RED) };
    expect(colourLights(painted, ["desk", "hue:a"], BLUE)).toEqual({ desk: whole({ ...BLUE, share: 30 }), hall: whole(RED), "hue:a": whole(BLUE) });
  });

  it("is a white by its temperature", () => {
    expect(colourLights(undefined, ["desk"], { ...RED, kelvin: 2700 })!.desk![0]).toMatchObject({ kelvin: 2700 });
  });
});

describe("a brightness for the lights that are picked", () => {
  it("is a share beside the colour they have, that of all where they have none", () => {
    expect(dimLights({ desk: whole(RED) }, ["desk", "hall"], 30, BLUE)).toEqual({ desk: whole({ ...RED, share: 30 }), hall: whole({ ...BLUE, share: 30 }) });
  });

  it("keeps the stretches of a light, and dims what is between them too", () => {
    expect(dimLights(HALF, ["desk"], 50, BLUE)!.desk).toEqual([
      { from: 0, to: 5000, ...BLUE, share: 50 },
      { from: 5000, to: PAINT_LENGTH, ...RED, share: 50 },
    ]);
  });

  it("is nothing of its own at full where there was nothing", () => {
    expect(dimLights({}, ["desk"], 100, BLUE)).toEqual({});
    expect(dimLights({ desk: whole({ ...RED, share: 30 }) }, ["desk"], 100, BLUE)).toEqual({ desk: whole(RED) });
  });
});

it("goes along with the others again once a light only dimmed is back at full", () => {
  const dimmed = dimLights({}, ["desk"], 30, BLUE);
  expect(dimLights(dimmed, ["desk"], 100, BLUE)).toEqual({});
  const white = { ...BLUE, kelvin: 2700 };
  expect(dimLights(dimLights({}, ["desk"], 30, white), ["desk"], 100, white)).toEqual({});
  expect(dimLights(dimmed, ["desk"], 100, RED)).toEqual({ desk: whole(BLUE) });
});

describe("at the limit of what a painting holds", () => {
  const lines = (count: number) => Array.from({ length: count }, (_, i) => ({ from: i * 200, to: i * 200 + 100, r: i, g: 0, b: 0 }));

  it("does nothing to any of the lights where one of them can take no more", () => {
    const painted: Painted = { a: lines(32), b: lines(31) };
    expect(colourLights(painted, ["desk", "hall"], RED)).toBeNull();
    expect(dimLights(painted, ["desk", "hall"], 50, RED)).toBeNull();
    // The gaps of a light that is dimmed are stretches of their own.
    expect(dimLights({ a: lines(20) }, ["a"], 50, BLUE)).toBeNull();
    expect(colourLights(painted, ["desk"], RED)).toMatchObject({ desk: whole(RED) });
  });

  it("says so too where a stretch would come apart in two", () => {
    expect(likeTheOthers({ a: lines(32) }, ["a"], { from: 20, to: 40 })).toBeNull();
    expect(likeTheOthers({ a: lines(32) }, ["a"], { from: 0, to: 100 })!.a).toHaveLength(31);
  });
});

it("gives back the colour of all, and says nothing is painted once none is left", () => {
  expect(likeTheOthers({ desk: whole(RED) }, ["desk", "hall"])).toEqual({});
});

it("shows what a light has: one colour whole, stretches over the colour of all, nothing with none", () => {
  const painted: Painted = { ...HALF, hall: whole(RED) };
  expect(ownBackground(painted, "hall", BLUE)).toEqual({ css: "#ff0000", isWhole: true });
  expect(ownBackground(painted, "desk", BLUE)).toEqual({ css: "linear-gradient(90deg, #0000ff 0% 50%, #ff0000 50% 100%)", isWhole: false });
  expect([ownBackground(painted, "bed", BLUE), ownBackground(painted, null, BLUE), ownLook(painted, "bed")]).toEqual([null, null, null]);
  expect(ownLook(painted, "desk")).toMatchObject(RED);
});
