import { describe, expect, it } from "vitest";

import { DEFAULT_ROOM_MAP, resolveStripRises, stripRunLength, type UsbStripPlacement } from "@/shared/contracts/roomMap";

import { addStripCorner, continueStrip, legsThrough, removeStripCorner } from "../stripCorners";
import { fitStrip, refitRetapedStrip, stripFitOffer } from "../stripFit";
import { drawnStripPath, layTape, pointsAt, straightened, stripStartRange, stripTapeGap, withPointAt, withPointHeight } from "../stripPath";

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
    expect(stripStartRange(ROOM, door())).toEqual({ min: 0, max: 0.488 });
    expect(stripStartRange(ROOM, desk)).toEqual({ min: 0.64, max: 2.588 });
    expect(stripStartRange(ROOM, strip())).toEqual({ min: 0, max: 2.6 });
  });
});

describe("heights stored over the ceiling", () => {
  // A level strip may stand at the ceiling itself, a tape's width over where it is drawn: bent, with its
  // end let down and fitted, its card still said 0.01 m.
  it("are held where they are drawn once one of them is set, so the fit leaves nothing over", () => {
    const bent = strip({ mountHeightMeters: 2.6, corners: [{ x: 2, y: 2 }], ledCount: 200, ledsPerMeter: 60 });
    const down = withPointHeight(ROOM, bent, 2, 0.5);
    expect(down).toMatchObject({ mountHeightMeters: 2.588, rises: [0, -2.088] });
    expect(stripTapeGap(ROOM, fitStrip(down, ROOM))).toBeUndefined();
  });

  it("are held for the fit too, under a ceiling lowered since", () => {
    const low = { ...ROOM, dimensions: { ...ROOM.dimensions, heightMeters: 2 } };
    const over = strip({ startX: 0.5, corners: [{ x: 0.5, y: 2 }], endX: 2, mountHeightMeters: 0, rises: [2.1, 2.1], ledCount: 120, ledsPerMeter: 30 });
    expect(stripFitOffer(over, low)).toBe(4);
    const fitted = fitStrip(over, low);
    expect(fitted.rises).toEqual([1.988, 1.988]);
    expect(stripTapeGap(low, fitted)).toBeUndefined();
  });
});

describe("a strip lifted as far as it goes", () => {
  // Its top points were stored a tape's width over where they are drawn, so its sides came out short.
  it("is still as long as its tape", () => {
    expect(stripTapeGap(ROOM, door())).toBeUndefined();
    expect(stripTapeGap(ROOM, door({ mountHeightMeters: stripStartRange(ROOM, door()).max }))).toBeUndefined();
  });
});

describe("withPointAt", () => {
  it("puts one point there and leaves the rest and every height", () => {
    const bent = door();
    expect(withPointAt(bent, 0, { x: 1.9, y: 0.2 })).toEqual({ ...bent, startX: 1.9, startY: 0.2 });
    expect(withPointAt(bent, 2, { x: 3.2, y: 0.2 })).toEqual({ ...bent, corners: [{ x: 2, y: 0.01 }, { x: 3.2, y: 0.2 }] });
    expect(withPointAt(bent, 3, { x: 3.2, y: 0.2 })).toEqual({ ...bent, endX: 3.2, endY: 0.2 });
  });
});

describe("continueStrip", () => {
  // Two boards of a shelf by hand: along it, up at its end, and on from there.
  it("turns the picked end into a corner as high as it is and runs on from it", () => {
    const up = strip({ corners: [{ x: 3, y: 2 }], mountHeightMeters: 0.7, rises: [0, 0.35] });
    expect(continueStrip(up, 2, ROOM)).toEqual({ strip: { ...up, corners: [{ x: 3, y: 2 }, { x: 3, y: 2 }], endX: 3.3, endY: 2, rises: [0, 0.35, 0.35] }, point: 3 });
  });

  it("runs back where the room ends, and along the wall from a strip that only stands", () => {
    expect(continueStrip(strip({ endX: 4.9 }), 1, ROOM)?.strip).toMatchObject({ corners: [{ x: 4.9, y: 2 }], endX: 4.6, endY: 2 });
    const post = strip({ startX: 0.01, endX: 0.01, mountHeightMeters: 0, rises: [1.8] });
    expect(continueStrip(post, 1, ROOM)?.strip).toMatchObject({ corners: [{ x: 0.01, y: 2 }], endX: 0.01, endY: 2.3, rises: [1.8, 1.8] });
  });

  it("stays inside the room's own outline, a notch cut into it included", () => {
    const cut = { ...ROOM, footprint: [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 2 }, { x: 3, y: 2 }, { x: 3, y: 4 }, { x: 0, y: 4 }] };
    expect(continueStrip(strip({ startY: 3, endX: 2.99, endY: 3 }), 1, cut)?.strip).toMatchObject({ endX: 2.69, endY: 3 });
    // Up the inner wall: along that one, which the room's box does not have.
    const post = strip({ startX: 4, startY: 1.99, endX: 4, endY: 1.99, mountHeightMeters: 0, rises: [1.8] });
    expect(continueStrip(post, 1, cut)?.strip).toMatchObject({ endX: 4.3, endY: 1.99 });
    // The far side of a wall's thin end is not reached through it.
    const notched = { ...ROOM, footprint: [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 4 }, { x: 3.2, y: 4 }, { x: 3.2, y: 1 }, { x: 3.05, y: 1 }, { x: 3.05, y: 4 }, { x: 0, y: 4 }] };
    expect(continueStrip(strip(), 1, notched)?.strip).toMatchObject({ endX: 2.7, endY: 2 });
    // Less than its own length free either way, it is shorter.
    const nook = { ...ROOM, footprint: [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 2 }, { x: 3.4, y: 2 }, { x: 3.4, y: 4 }, { x: 3, y: 4 }, { x: 3, y: 2 }, { x: 0, y: 2 }] };
    expect(continueStrip(strip({ startX: 3.1, startY: 3, endX: 3.2, endY: 3 }), 1, nook)?.strip.endX).toBeCloseTo(3.4, 6);
  });

  it("puts the next corner after any other picked point, on the way to the one that follows", () => {
    expect(continueStrip(strip({ corners: [{ x: 3, y: 2 }], endY: 3 }), 1, ROOM)).toMatchObject({ strip: { corners: [{ x: 3, y: 2 }, { x: 3, y: 2.5 }] }, point: 2 });
    expect(continueStrip(strip(), 0, ROOM)).toMatchObject({ strip: { corners: [{ x: 2, y: 2 }] }, point: 1 });
    expect(continueStrip(strip({ corners: Array.from({ length: 8 }, () => ({ x: 2, y: 2 })) }), 9, ROOM)).toBeNull();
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
  });

  it("is the user's to ask for: a new LED count leaves every corner and height", () => {
    const fewer = door({ ledCount: 75 });
    expect(refitRetapedStrip(door(), fewer, ROOM)).toBe(fewer);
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
