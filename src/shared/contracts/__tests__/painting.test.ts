import { describe, expect, it } from "vitest";

import { huePaintKey, paint, paintedParts } from "@/shared/lib/painting";

import { DEFAULT_SOLID_COLOR, normalizeSolidColorPayload, SOLID_KELVIN_RANGE } from "../mode";
import { isSamePainted, normalizePainted, PAINT_LENGTH, PAINT_LIMITS, type Painted, type PaintLook } from "../painting";
import fixture from "./fixtures/painting.parity.json";

const RED: PaintLook = { r: 255, g: 0, b: 0 };
const BLUE: PaintLook = { r: 0, g: 0, b: 255 };

describe("what is read of a painting", () => {
  it.each(fixture.read)("$name", ({ painted, kept }) => {
    expect(normalizePainted(painted) ?? null).toEqual(kept);
    // Read again it is what it was, and a colour carries it as it was said.
    expect(normalizePainted(kept) ?? null).toEqual(kept);
    const solid = normalizeSolidColorPayload({ ...DEFAULT_SOLID_COLOR, painted: painted as never });
    expect(solid).toEqual({ ...DEFAULT_SOLID_COLOR, ...(kept ? { painted: kept } : {}) });
  });

  it("has Solid's whites", () => {
    const [low, high] = [0, 9e9].map((kelvin) => normalizePainted({ a: [{ ...RED, kelvin, from: 0, to: 1 }] })!.a![0]!.kelvin);
    expect({ min: low, max: high }).toEqual(SOLID_KELVIN_RANGE);
  });
});

it.each(fixture.parts)("the parts of a light: $name", ({ painted, key, parts, looks, at }) => {
  const all = paintedParts(painted as unknown as Painted, key, parts);
  const own = (at ?? all.map((_, i) => i)).map((i) => all[i]);
  expect(own.map((look) => look && { share: 100, ...look })).toEqual(looks);
});

it.each(fixture.hueKeys)("a Hue lamp's own name from $lightKey", ({ lightKey, key }) => {
  expect(huePaintKey(lightKey)).toBe(key);
});

describe("paint", () => {
  it("lays a whole light, then a stretch over it, and takes both back", () => {
    const whole = paint(undefined, "desk", RED);
    expect(whole).toEqual({ desk: [{ ...RED, from: 0, to: PAINT_LENGTH }] });
    const third = paint(whole, "desk", { ...BLUE, share: 30 }, 0, 3333);
    expect(third).toEqual({ desk: [{ ...BLUE, share: 30, from: 0, to: 3333 }, { ...RED, from: 3333, to: PAINT_LENGTH }] });
    expect(paint(third, "desk", null, 3333)).toEqual({ desk: [{ ...BLUE, share: 30, from: 0, to: 3333 }] });
    // Nothing left is said, so that a request takes the painting back.
    expect(paint(third, "desk", null)).toEqual({});
    expect(whole).toEqual({ desk: [{ ...RED, from: 0, to: PAINT_LENGTH }] });
  });

  it("leaves the other lights alone, and all of it where a limit is reached", () => {
    let full: Painted = {};
    for (let i = 0; i < PAINT_LIMITS.stretchesOfALight; i += 1) {
      for (const key of ["b", "c"]) full = paint(full, key, { ...RED, g: i }, i * 100, i * 100 + 100);
    }
    expect(paint(full, "a", BLUE)).toEqual(full);
    expect(paint(full, "b", BLUE, 50, 60)).toEqual(full);
    expect(paint(full, "b", BLUE)).toEqual({ ...full, b: [{ ...BLUE, from: 0, to: PAINT_LENGTH }] });
  });

  it("changes nothing for a place or a colour that is none", () => {
    const whole = paint({}, "desk", RED);
    expect(paint(whole, "desk", BLUE, 10, 10)).toEqual(whole);
    expect(paint(whole, "desk", BLUE, 0.5, 10)).toEqual(whole);
    expect(paint(whole, "desk", null, 0.5, 10)).toEqual(whole);
    expect(paint(whole, "desk", { ...BLUE, b: Number.NaN })).toEqual(whole);
    expect(paint(whole, "", BLUE)).toEqual(whole);
  });
});

it("is the same painting whatever stands beside a white, and none is an empty one", () => {
  const white = (r: number, kelvin = 2700) => paint({}, "desk", { r, g: 1, b: 1, kelvin });
  expect(isSamePainted(white(1), white(9))).toBe(true);
  expect(isSamePainted(white(1), white(1, 3000))).toBe(false);
  expect(isSamePainted(white(1), paint({}, "shelf", { r: 1, g: 1, b: 1, kelvin: 2700 }))).toBe(false);
  expect(isSamePainted(paint({}, "desk", RED), paint({}, "desk", { ...RED, share: 99 }))).toBe(false);
  expect(isSamePainted(undefined, {})).toBe(true);
  expect(isSamePainted(null, white(1))).toBe(false);
});
