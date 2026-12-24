import { describe, expect, it } from "vitest";

import { DEFAULT_ROOM_MAP, resolveStripRises, stripRunLength, type UsbStripPlacement } from "@/shared/contracts/roomMap";

import { addStripCorner, legsThrough, removeStripCorner } from "../stripCorners";
import { fitStrip, refitRetapedStrip, stripFitOffer } from "../stripFit";
import { drawnStripPath, layTape, pointsAt, straightened, stripStartRange, stripTapeGap, withPointHeight } from "../stripPath";

const ROOM = { dimensions: { ...DEFAULT_ROOM_MAP.dimensions, widthMeters: 5, depthMeters: 4, heightMeters: 2.6 }, usbStrips: [] };
const strip = (over: Partial<UsbStripPlacement> = {}): UsbStripPlacement => ({ stripId: "s", ledCount: 60, startX: 1, startY: 2, endX: 3, endY: 2, ...over });
/** 2.1 m up, 1 m across and down again: 5.2 m. */
const door = (over: Partial<UsbStripPlacement> = {}) => strip({ startY: 0.01, startX: 2, endY: 0.01, corners: [{ x: 2, y: 0.01 }, { x: 3, y: 0.01 }], mountHeightMeters: 0, rises: [2.1, 2.1, 0], ledCount: 156, ledsPerMeter: 30, ...over });
/** Three boards 0.96 m wide, two sides 0.35 m and 0.34 m high. */
const shelf = strip({ startY: 0.335, startX: 0.62, endX: 1.58, endY: 0.335, corners: [{ x: 1.58, y: 0.335 }, { x: 1.58, y: 0.335 }, { x: 0.62, y: 0.335 }, { x: 0.62, y: 0.335 }], mountHeightMeters: 0.72, rises: [0, 0.35, 0.35, 0.69, 0.69] });
/** 0.72 m along the side, 1.64 m along the front, 0.64 m down the leg. */
const desk = strip({ startX: 0.88, startY: 0.05, corners: [{ x: 0.88, y: 0.77 }, { x: 2.52, y: 0.77 }], endX: 2.52, endY: 0.77, mountHeightMeters: 0.7, rises: [0, 0, -0.64] });

const drawn = (s: UsbStripPlacement, density = s.ledsPerMeter ?? undefined) => layTape(legsThrough(drawnStripPath(ROOM, s)), s.ledCount, density);
const length = (legs: { length: number }[]) => legs.reduce((sum, leg) => sum + leg.length, 0);

describe("a run with heights", () => {
  it("is as long as a tape along it: a door frame, a shelf, a desk", () => {
    expect(stripRunLength(door())).toBeCloseTo(5.2, 9);
    expect(stripRunLength(shelf)).toBeCloseTo(3.57, 9);
    expect(stripRunLength(desk)).toBeCloseTo(3, 9);
    expect(stripRunLength(strip({ endX: 1, rises: [1.5] }))).toBe(1.5);
  });

  it("reads a list of the wrong length, or with a number missing, as level", () => {
    for (const rises of [[1], [1, 1, 1, 1], [1, Number.NaN, 0], [1, null, 0], "x", {}, [0, 0, 0]] as unknown as number[][]) {
      expect(resolveStripRises(door({ rises }))).toBeNull();
      expect(stripRunLength(door({ rises }))).toBe(1);
    }
  });

  it("is held between the floor and the ceiling as drawn, its stored heights kept", () => {
    const tall = door({ rises: [4, 4, -1] });
    expect(drawnStripPath(ROOM, tall).map((p) => p.z)).toEqual([0, 2.588, 2.588, 0]);
    expect(tall.rises).toEqual([4, 4, -1]);
  });
});

describe("withPointHeight", () => {
  it("lifts one point and leaves the others, writing the start's own height with the first", () => {
    const level = strip({ startY: 0.05, endY: 0.05 });
    // Drawn at the skirting with no height of its own.
    const up = withPointHeight(ROOM, level, 1, 1.2);
    expect(up).toMatchObject({ mountHeightMeters: 0.08, rises: [1.12] });
    expect(drawnStripPath(ROOM, { ...up, startY: 2, endY: 2 }).map((p) => p.z)).toEqual([0.08, expect.closeTo(1.2, 9)]);
  });

  it("lifts the start alone: every other point stays where it was", () => {
    const up = withPointHeight(ROOM, door(), 0, 0.5);
    expect(up).toMatchObject({ mountHeightMeters: 0.5, rises: [1.6, 1.6, -0.5] });
    expect(drawnStripPath(ROOM, up).map((p) => p.z)).toEqual([0.5, 2.1, 2.1, 0]);
  });

  it("goes back to a level strip when the last bend is taken out", () => {
    const up = withPointHeight(ROOM, strip({ mountHeightMeters: 0.7 }), 1, 1);
    expect(withPointHeight(ROOM, up, 1, 0.7).rises).toBeNull();
  });

  it("takes the whole strip only as far as its lowest and highest points let it", () => {
    expect(stripStartRange(ROOM, door())).toEqual({ min: 0, max: 0.5 });
    expect(stripStartRange(ROOM, desk)).toEqual({ min: 0.64, max: 2.6 });
    expect(stripStartRange(ROOM, strip())).toEqual({ min: 0, max: 2.6 });
  });
});

describe("corners on a run with heights", () => {
  it("puts a new one as high as the run is there, halfway up a leg that stands", () => {
    expect(addStripCorner(door(), 0, { x: 2, y: 3 })).toMatchObject({ corners: [{ x: 2, y: 0.01 }, { x: 2, y: 0.01 }, { x: 3, y: 0.01 }], rises: [1.05, 2.1, 2.1, 0] });
    expect(addStripCorner(strip({ rises: [1] }), 0, { x: 1.5, y: 2 })).toMatchObject({ corners: [{ x: 1.5, y: 2 }], rises: [0.25, 1] });
    // The longest leg stands here, though it is a point on the plan.
    expect(addStripCorner(door({ rises: [2.1, 2.1, 1] }))?.rises).toEqual([1.05, 2.1, 2.1, 1]);
  });

  it("takes a corner's height out with it, and keeps the end's when straightened", () => {
    expect(removeStripCorner(door(), 0)).toMatchObject({ corners: [{ x: 3, y: 0.01 }], rises: [2.1, 0] });
    expect(straightened(door()).rises).toBeNull();
    expect(straightened(desk)).toMatchObject({ corners: null, rises: [-0.64] });
  });

  it("adds no heights to a strip that never had any", () => {
    const bent = addStripCorner(strip())!;
    expect("rises" in bent).toBe(false);
    expect("rises" in removeStripCorner(bent, 0)).toBe(false);
    expect("rises" in straightened(bent)).toBe(false);
    expect("rises" in fitStrip({ ...bent, ledsPerMeter: 20 }, ROOM)).toBe(false);
  });

  it("knows the points that lie on one spot of the plan, the highest first", () => {
    expect(pointsAt(door(), 0)).toEqual([1, 0]);
    expect(pointsAt(door(), 3)).toEqual([2, 3]);
    expect(pointsAt(desk, 1)).toEqual([1]);
    expect(pointsAt(door({ rises: null }), 0)).toEqual([1, 0]);
    expect(pointsAt(door({ rises: null }), 3)).toEqual([2, 3]);
  });
});

describe("the fit of a run with heights", () => {
  it("moves the end along the leg it is on, up or down", () => {
    expect(fitStrip(door({ ledCount: 150 }), ROOM)).toMatchObject({ endX: 3, endY: 0.01, rises: [2.1, 2.1, 0.2] });
    expect(stripRunLength(fitStrip(door({ ledCount: 150 }), ROOM))).toBeCloseTo(5, 6);
    expect(refitRetapedStrip(door(), door({ ledCount: 75 }), ROOM)).toMatchObject({ corners: [{ x: 2, y: 0.01 }], endX: 2.4, rises: [2.1, 2.1] });
  });

  it("stops at the floor and the ceiling, and is not offered where they are in the way", () => {
    expect(fitStrip(door({ ledCount: 180 }), ROOM).rises).toEqual([2.1, 2.1, 0]);
    expect(stripFitOffer(door({ ledCount: 180 }), ROOM)).toBeUndefined();
    expect(stripFitOffer(door({ ledCount: 150 }), ROOM)).toBe(5);
    const up = strip({ endX: 1, mountHeightMeters: 0, rises: [2], ledCount: 300, ledsPerMeter: 60 });
    expect(stripRunLength(fitStrip(up, ROOM))).toBeCloseTo(2.588, 9);
  });
});

describe("layTape", () => {
  it("covers the whole run when the tape is as long, one that only stands among them", () => {
    const { taped, bare, spare } = drawn(door());
    expect(taped.map((t) => t.leds)).toEqual([63, 30, 63]);
    expect([bare, spare]).toEqual([[], null]);
    expect(drawn(strip({ endX: 1, mountHeightMeters: 0, rises: [1], ledsPerMeter: 60 })).taped.map((t) => t.leds)).toEqual([60]);
  });

  it("keeps the LEDs' spacing on a run too long for the tape and leaves the rest bare", () => {
    const { taped, bare, spare } = drawn(door({ ledCount: 150 }));
    expect(taped.reduce((sum, t) => sum + t.leds, 0)).toBe(150);
    expect(length(taped.map((t) => t.leg))).toBeCloseTo(5, 9);
    for (const { leg, leds } of taped) expect(leds / leg.length).toBeCloseTo(30, 0);
    expect(bare).toHaveLength(1);
    expect(bare[0]).toMatchObject({ a: { x: 3, z: expect.closeTo(0.2, 9) }, b: { x: 3, z: 0 } });
    expect(spare).toBeNull();
  });

  it("leaves whole legs bare past the tape's end", () => {
    const { taped, bare } = drawn(door({ ledCount: 63 }));
    expect(taped.map((t) => t.leds)).toEqual([63]);
    expect(length(bare)).toBeCloseTo(3.1, 9);
  });

  it("has tape over on a run too short for it, no LED lost", () => {
    const { taped, bare, spare } = drawn({ ...shelf, ledCount: 240, ledsPerMeter: 60 });
    const on = taped.reduce((sum, t) => sum + t.leds, 0);
    expect(on).toBe(214);
    expect(spare).toMatchObject({ leds: 26, metres: expect.closeTo(0.43, 9) });
    expect(bare).toEqual([]);
  });

  it("spreads the LEDs over the run while the tape's density is not known", () => {
    const { taped, bare, spare } = drawn(door({ ledsPerMeter: null }));
    expect(length(taped.map((t) => t.leg))).toBeCloseTo(5.2, 9);
    expect(taped.reduce((sum, t) => sum + t.leds, 0)).toBe(156);
    expect([bare, spare]).toEqual([[], null]);
  });
});

describe("stripTapeGap", () => {
  it("says how much tape is missing or over, and nothing where they agree or nobody knows", () => {
    expect(stripTapeGap(ROOM, door({ ledCount: 150 }))).toEqual({ run: expect.closeTo(5.2, 9), missing: expect.closeTo(0.2, 9) });
    expect(stripTapeGap(ROOM, { ...shelf, ledCount: 240, ledsPerMeter: 60 })?.missing).toBeCloseTo(-0.43, 9);
    expect(stripTapeGap(ROOM, door())).toBeUndefined();
    expect(stripTapeGap(ROOM, door({ ledCount: 150, ledsPerMeter: null }))).toBeUndefined();
  });

  it("measures the run as it is drawn under a lower ceiling", () => {
    const low = { ...ROOM, dimensions: { ...ROOM.dimensions, heightMeters: 2.012 } };
    expect(stripTapeGap(low, door())).toEqual({ run: expect.closeTo(5, 9), missing: expect.closeTo(-0.2, 9) });
  });
});
