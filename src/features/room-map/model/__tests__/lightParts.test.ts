import { describe, expect, it } from "vitest";

import { PAINT_LENGTH } from "@/shared/contracts/painting";
import { LAYOUT } from "@/test/lights";

import { caughtAt, partsIn, reachBetween, sideAt, stepped, stripParts, zoneParts } from "../lightParts";

const STRIP = stripParts(LAYOUT)!;
const LAMP = zoneParts(3)!;

describe("a strip end to end", () => {
  it("has its sides in the order of the wire", () => {
    expect(STRIP.sides.map(({ name }) => name)).toEqual(["top", "right", "bottom", "left"]);
    expect(stripParts({ ...LAYOUT, startAnchor: "bottom-end", direction: "ccw" })!.sides.map(({ name }) => name).slice(0, 2)).not.toEqual(["top", "right"]);
  });

  it("has the side it begins in the middle of at both ends, and none that has no LEDs", () => {
    const { sides } = stripParts({ ...LAYOUT, counts: { ...LAYOUT.counts, left: 0 }, totalLeds: 30, startAnchor: "bottom-start", startLocalIndex: 4 })!;
    expect(sides.map(({ name }) => name)).toEqual(["bottom", "top", "right", "bottom"]);
    expect([sides[0]!.from, sides[3]!.to]).toEqual([0, PAINT_LENGTH]);
  });

  it("has no ends without a layout", () => {
    expect([stripParts(null), stripParts(undefined), zoneParts(1)]).toEqual([null, null, null]);
  });
});

it("is caught by a corner and the edge of a colour, and lies between two LEDs elsewhere", () => {
  expect(caughtAt(2620, STRIP, [], 200)).toBe(2500);
  expect(caughtAt(2620, STRIP, [], 50)).toBe(2500);
  expect(caughtAt(3900, STRIP, [{ from: 0, to: 3777 }], 200)).toBe(3750);
  expect(caughtAt(3900, STRIP, [], 200)).toBe(4000);
});

it("holds an LED between a corner and the edge of a colour from another LED count", () => {
  const colours = [{ from: 0, to: 2560 }];
  const reach = reachBetween(caughtAt(2500, STRIP, colours, 40), caughtAt(2570, STRIP, colours, 40), STRIP)!;
  expect(partsIn(reach, STRIP)).toEqual({ first: 10, last: 10 });
  expect(reach).toEqual({ from: 2500, to: 2750 });
});

it("is a part long at least, and the whole light when it reaches both ends", () => {
  expect(reachBetween(5000, 2500, STRIP)).toEqual({ from: 2500, to: 5000 });
  expect(reachBetween(PAINT_LENGTH, PAINT_LENGTH, STRIP)).toEqual({ from: 9750, to: PAINT_LENGTH });
  expect(reachBetween(0, PAINT_LENGTH, STRIP)).toBeNull();
});

it("has whole numbers at the edges of three zones, each of which is found again", () => {
  expect(LAMP.sides.map(({ from, to }) => [from, to])).toEqual([[0, 3333], [3333, 6667], [6667, PAINT_LENGTH]]);
  expect(LAMP.sides.map((side) => partsIn(side, LAMP))).toEqual([{ first: 0, last: 0 }, { first: 1, last: 1 }, { first: 2, last: 2 }]);
  expect(sideAt(6000, LAMP).name).toBe(2);
});

it("stops at the ends as it is moved, and at one part as it is made shorter", () => {
  const reach = { from: 0, to: 750 };
  expect(stepped(reach, -1, STRIP, false)).toEqual(reach);
  expect(stepped(reach, 99, STRIP, false)).toEqual({ from: 9250, to: PAINT_LENGTH });
  expect(stepped(reach, -9, STRIP, true)).toEqual({ from: 0, to: 250 });
  expect(stepped(reach, 1, STRIP, true)).toEqual({ from: 0, to: 1000 });
});
