import { describe, expect, it } from "vitest";

import { DEFAULT_ROOM_MAP, type RoomMapConfig, stripPath, type UsbStripPlacement } from "@/shared/contracts/roomMap";

import { drawnStripPath } from "@/features/room-map/model/stripPath";

import { gripped, type GripOnScreen, gripUnder, raisePoint, redrawnStrip, sameRun, slidePoint, stripGrips } from "../stripDrag";

const ROOM: RoomMapConfig = { ...DEFAULT_ROOM_MAP, dimensions: { widthMeters: 5, depthMeters: 4, heightMeters: 2.6 }, tvAnchor: undefined };
const flat: UsbStripPlacement = { stripId: "s", startX: 1, startY: 2, endX: 3, endY: 2, ledCount: 60, mountHeightMeters: 0.5 };
const door: UsbStripPlacement = {
  ...flat,
  startX: 2,
  startY: 0.01,
  corners: [{ x: 2, y: 0.01 }, { x: 3, y: 0.01 }],
  endX: 3,
  endY: 0.01,
  mountHeightMeters: 0,
  rises: [2.1, 2.1, 0],
};
const heights = (strip: UsbStripPlacement) => stripPath(strip).map((p) => Number((p.z + (strip.mountHeightMeters ?? 0)).toFixed(3)));

describe("a strip's squares", () => {
  it("stand on every point at its height and in the middle of every leg", () => {
    const grips = stripGrips(ROOM, door);
    expect(grips.filter((g) => g.kind === "point").map((g) => g.at.z)).toEqual([0, 2.1, 2.1, 0]);
    expect(grips.filter((g) => g.kind === "leg").map(({ at }) => [at.x, at.z])).toEqual([[2, 1.05], [2.5, 2.1], [3, 1.05]]);
  });

  it("offer no new corner once the strip has as many as it may", () => {
    const full = { ...flat, corners: Array.from({ length: 8 }, (_, i) => ({ x: 1 + i * 0.2, y: 2.5 })) };
    expect(stripGrips(ROOM, full).filter((g) => g.kind === "leg")).toEqual([]);
  });

  describe("under a press", () => {
    const seen = (at: readonly (readonly [number, number])[], strip = door): GripOnScreen[] => {
      const grips = stripGrips(ROOM, strip).filter((g) => g.kind === "point");
      return at.map(([x, y], i) => ({ grip: grips[i]!, x, y }));
    };

    /** A leg `length` px long from (0, 0), with the square in its middle when it has one. */
    const leg = (length: number, middle = false): GripOnScreen[] => {
      const grips = stripGrips(ROOM, flat);
      const [mid, a, b] = [grips[0]!, grips[1]!, grips[2]!];
      return [...(middle ? [{ grip: mid, x: length / 2, y: 0 }] : []), { grip: a, x: 0, y: 0 }, { grip: b, x: length, y: 0 }];
    };
    const free = (seen: GripOnScreen[], length: number, reach: number) => Array.from({ length: length + 1 }, (_, x) => x).filter((x) => !gripUnder(seen, { x, y: 0 }, reach, flat, null)).length;

    // A shelf's boards are 62 px in a 900 x 620 window, and every press on them pulled a corner out.
    it.each([
      ["the mouse", 16],
      ["a finger", 22],
    ])("leave %s a third of every leg to carry the strip by", (_, reach) => {
      for (const length of [48, 62, 90]) expect(free(leg(length), length, reach)).toBeGreaterThanOrEqual(length / 3 - 1);
      for (const length of [96, 130, 300]) expect(free(leg(length, true), length, reach)).toBeGreaterThanOrEqual(length / 3 - 2);
      // Beside the tape the whole reach is the square's, and on the square itself whatever runs under it.
      expect(gripUnder(leg(62), { x: 12, y: 10 }, reach, flat, null)?.grip).toMatchObject({ kind: "point", index: 0 });
      expect(gripUnder(leg(62), { x: 8, y: 0 }, reach, flat, null)?.grip).toMatchObject({ kind: "point", index: 0 });
      // One too short to be carried by is its squares'.
      expect(free(leg(19), 19, reach)).toBe(0);
    });

    it("are taken within reach, a point before the middle of a leg that is nearer", () => {
      const legs = stripGrips(ROOM, door).filter((g) => g.kind === "leg");
      const both = [...seen([[100, 100]]), { grip: legs[0]!, x: 112, y: 100 }];
      expect(gripUnder(both, { x: 110, y: 100 }, 16, door, null)?.grip).toMatchObject({ kind: "point", index: 0 });
      expect(gripUnder(both, { x: 126, y: 100 }, 16, door, null)?.grip).toMatchObject({ kind: "leg", index: 0 });
      expect(gripUnder(both, { x: 140, y: 100 }, 16, door, null)).toBeNull();
    });

    // Looked at from above the foot of a door's side and its top are one spot.
    it("give the highest of a pile first, then the picked one, and say which comes next", () => {
      const pile = seen([[100, 100], [101, 100]]);
      expect(gripUnder(pile, { x: 100, y: 100 }, 16, door, null)).toEqual({ grip: pile[1]!.grip });
      expect(gripUnder(pile, { x: 100, y: 100 }, 16, door, 1)).toEqual({ grip: pile[1]!.grip, next: 0 });
      expect(gripUnder(pile, { x: 100, y: 100 }, 16, door, 0)).toEqual({ grip: pile[0]!.grip, next: 1 });
    });
  });

  it("draw a corner out of the middle of a leg, as high as the leg is there", () => {
    const leg = stripGrips(ROOM, door).find((g) => g.kind === "leg" && g.index === 0)!;
    const held = gripped(door, leg)!;
    expect(held.point).toBe(1);
    expect(heights(held.strip)).toEqual([0, 1.05, 2.1, 2.1, 0]);
    expect(gripped(door, stripGrips(ROOM, door)[6]!)).toEqual({ strip: door, point: 3 });
  });
});

describe("a point slid across the room", () => {
  it("moves alone, at its height, and stops at the walls of the room", () => {
    const { strip, at } = slidePoint(ROOM, door, 2, { x: 3.7, y: 1.2 }, 0.1);
    expect(strip.corners).toEqual([{ x: 2, y: 0.01 }, { x: 3.7, y: 1.2 }]);
    expect(at.z).toBe(2.1);
    expect(heights(strip)).toEqual([0, 2.1, 2.1, 0]);
    expect(slidePoint(ROOM, flat, 1, { x: 9, y: -3 }, 0)).toMatchObject({ at: { x: 5, y: 0 }, guides: [] });
  });

  it("lands on a wall and level with the point beside it, and says what it is level with", () => {
    expect(slidePoint(ROOM, flat, 1, { x: 4.4, y: 1.94 }, 0.1)).toMatchObject({ at: { x: 4.4, y: 2 }, guides: [{ axis: "y", position: 2, span: [1, 4.4] }] });
    expect(slidePoint(ROOM, flat, 1, { x: 4.95, y: 1.2 }, 0.1)).toMatchObject({ at: { x: 4.99, y: 1.2 }, guides: [] });
    expect(slidePoint(ROOM, flat, 1, { x: 4.95, y: 3.93 }, 0.1).at).toMatchObject({ x: 4.99, y: 3.99 });
  });

  it("lands right over the point beside it, so the run between goes straight up", () => {
    const leaning = { ...door, corners: [{ x: 2.3, y: 0.4 }, { x: 3, y: 0.01 }] };
    expect(slidePoint(ROOM, leaning, 1, { x: 2.06, y: 0.07 }, 0.1)).toMatchObject({ at: { x: 2, y: 0.01, z: 2.1 }, guides: [] });
  });

  it("lands on a wall inside the outline, not only on the room's box", () => {
    const cut = { ...ROOM, footprint: [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 2 }, { x: 3, y: 2 }, { x: 3, y: 4 }, { x: 0, y: 4 }] };
    expect(slidePoint(cut, { ...flat, startY: 3, endY: 3 }, 1, { x: 2.95, y: 3.4 }, 0.1).at.x).toBe(2.99);
    expect(slidePoint(cut, { ...flat, startY: 1, endY: 1 }, 1, { x: 4, y: 1.95 }, 0.1).at.y).toBe(1.99);
  });

  // Its height followed the middle of its box, so one end pulled off the wall dropped the other to the floor.
  it.each([
    ["an end pulled away from a wall", { startY: 0.01, endY: 0.01 }, 1, { x: 3, y: 1 }, 0.08],
    ["an end brought to a wall", { startY: 0.01, endY: 1 }, 1, { x: 3, y: 0.01 }, 0],
    ["a corner pulled out of a leg", { startY: 0.01, endY: 0.01, corners: [{ x: 2, y: 0.01 }] }, 1, { x: 2, y: 1.4 }, 0.08],
  ])("leaves every height of a strip with none of its own: %s", (_, over, point, to, height) => {
    const from = { ...flat, mountHeightMeters: undefined, ...over };
    const slid = slidePoint(ROOM, from, point, to, 0);
    expect(drawnStripPath(ROOM, from).map((p) => p.z)).toEqual(drawnStripPath(ROOM, from).map(() => height));
    expect(drawnStripPath(ROOM, slid.strip).map((p) => p.z)).toEqual(drawnStripPath(ROOM, from).map(() => height));
    expect(slid.at).toMatchObject({ ...to, z: height });
  });

  describe("in a room with an inner corner", () => {
    // No floor right of 3 m along the TV wall, down to 2 m.
    const cut: RoomMapConfig = { ...ROOM, footprint: [{ x: 0, y: 0 }, { x: 3, y: 0 }, { x: 3, y: 2 }, { x: 5, y: 2 }, { x: 5, y: 4 }, { x: 0, y: 4 }] };

    it("stops at the inner wall under a hand that is past it, on the wall where it lands on walls", () => {
      const along = { ...flat, startX: 0.5, startY: 1, endX: 2.5, endY: 1 };
      expect(slidePoint(cut, along, 1, { x: 4.5, y: 1.3 }, 0).at).toMatchObject({ x: 3, y: 1.3 });
      expect(slidePoint(cut, along, 1, { x: 4.5, y: 1.3 }, 0.1).at).toMatchObject({ x: 2.99, y: 1.3 });
    });

    it("is not drawn level with one beside it where that is past the wall", () => {
      const past = { ...flat, startX: 0.5, startY: 1.9, endX: 2.5, endY: 2.5 };
      const { at, guides } = slidePoint(cut, past, 1, { x: 4, y: 2.05 }, 0.2);
      expect(at).toMatchObject({ x: 4, y: 2.05 });
      expect(guides).toEqual([]);
    });
  });

  it("writes no height for one whose own is not in question", () => {
    expect(slidePoint(ROOM, { ...flat, mountHeightMeters: undefined }, 1, { x: 3.4, y: 2.2 }, 0).strip.mountHeightMeters).toBeUndefined();
  });

  it("goes free with no reach", () => {
    expect(slidePoint(ROOM, flat, 1, { x: 4.95, y: 1.97 }, 0).at).toMatchObject({ x: 4.95, y: 1.97 });
  });
});

describe("a point raised", () => {
  it("leaves the others, and keeps the height a strip had none of its own for", () => {
    const { strip } = raisePoint(ROOM, { ...flat, mountHeightMeters: undefined }, 1, { x: 3, y: 2, z: 1.3 }, 0.1);
    expect(strip).toMatchObject({ mountHeightMeters: 0, rises: [1.3] });
    expect(heights(raisePoint(ROOM, door, 0, { x: 2, y: 0.01, z: 0.4 }, 0.1).strip)).toEqual([0.4, 2.1, 2.1, 0]);
  });

  it("stops level with the point beside it, at the floor and just under the ceiling", () => {
    const low = { ...door, rises: [2.1, 1.2, 0] };
    expect(raisePoint(ROOM, low, 2, { x: 3, y: 0.01, z: 2.04 }, 0.1)).toMatchObject({ at: { z: 2.1 }, guides: [{ axis: "y", position: 0.01, span: [2, 3] }] });
    expect(raisePoint(ROOM, door, 3, { x: 3, y: 0.01, z: 0.06 }, 0.1).at.z).toBe(0);
    expect(raisePoint(ROOM, door, 3, { x: 3, y: 0.01, z: -1 }, 0).at.z).toBe(0);
    expect(raisePoint(ROOM, door, 2, { x: 3, y: 0.01, z: 9 }, 0).at.z).toBe(2.588);
  });

  it("is no edit once it is back where it was", () => {
    const up = raisePoint(ROOM, flat, 1, { x: 3, y: 2, z: 1 }, 0).strip;
    expect(sameRun(ROOM, flat, up)).toBe(false);
    expect(sameRun(ROOM, flat, raisePoint(ROOM, up, 1, { x: 3, y: 2, z: 0.5 }, 0).strip)).toBe(true);
    expect(sameRun(ROOM, flat, gripped(flat, stripGrips(ROOM, flat)[0]!)!.strip)).toBe(false);
  });
});

describe("a strip drawn alone in the room as it stands", () => {
  const room = (over: Partial<RoomMapConfig> = {}): RoomMapConfig => ({ ...ROOM, usbStrips: [flat, door], ...over });

  it("is the one strip that changed", () => {
    const built = { ...room(), usbStrips: [flat, { ...door, stripId: "d" }] };
    const bent = { ...flat, corners: [{ x: 2, y: 3 }] };
    expect(redrawnStrip(built, { ...built, usbStrips: [bent, built.usbStrips[1]!] })).toBe(bent);
    expect(redrawnStrip(built, { ...built, usbStrips: [bent] })).toBeNull();
    expect(redrawnStrip(built, { ...built, usbStrips: [bent, door] })).toBeNull();
    expect(redrawnStrip(built, { ...built, usbStrips: [bent, built.usbStrips[1]!], furniture: [] })).toBeNull();
    expect(redrawnStrip(built, { ...built })).toBeNull();
  });

  it("is never the screen's light, nor one that becomes it or stops being it", () => {
    const tvAnchor = { x: 1.2, y: 1.95, width: 1.4, height: 0.1 };
    const plain = { ...flat, mountHeightMeters: undefined };
    const built = { ...ROOM, tvAnchor, usbStrips: [plain] };
    expect(redrawnStrip(built, { ...built, usbStrips: [{ ...plain, endX: 3.1 }] })).toBeNull();
    expect(redrawnStrip(built, { ...built, usbStrips: [flat] })).toBeNull();
    expect(redrawnStrip({ ...built, usbStrips: [flat] }, built)).toBeNull();
  });
});
