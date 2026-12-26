import { describe, expect, it } from "vitest";

import type { StandingSpot } from "@/features/room-view/ui/standingSpot";

import { placeStick } from "../stickPlacement";

const INSETS = { top: 48, bottom: 88 };
const spot = (over: Partial<StandingSpot> = {}): StandingSpot => ({
  id: "hue-0",
  left: 400,
  right: 460,
  top: 200,
  bottom: 260,
  floorY: 420,
  ceilingY: 120,
  stageWidth: 1000,
  stageHeight: 700,
  ...over,
});

describe("placeStick", () => {
  it("runs from the floor under the light to the ceiling over it, on its right", () => {
    expect(placeStick(spot(), INSETS)).toEqual({ left: 474, top: 120, height: 300, side: "right", low: 0, high: 1 });
  });

  it("stops at the dock and at the top row", () => {
    const place = placeStick(spot({ floorY: 690, ceilingY: -40 }), INSETS);
    expect(place.top).toBe(48);
    expect(place.top + place.height).toBe(700 - 88);
    // Its ends are where the room's 730 px are cut, not the floor and the ceiling.
    expect(place.low).toBeCloseTo(78 / 730, 6);
    expect(place.high).toBeCloseTo(642 / 730, 6);
  });

  it("has a scale of its own only where the whole room is lower than a hand can stop in", () => {
    expect(placeStick(spot({ floorY: 300, ceilingY: 270 }), INSETS)).toMatchObject({ low: 0, high: 1 });
    // Mostly out of sight, but 540 px high: the stick reaches past the floor rather than change scale.
    const place = placeStick(spot({ floorY: 140, ceilingY: -400 }), INSETS);
    expect(place).toMatchObject({ top: 48, height: 120 });
    expect(place.low).toBeCloseTo(-28 / 540, 6);
    expect(place.high).toBeCloseTo(92 / 540, 6);
  });

  it("changes sides where its values would leave the stage", () => {
    const place = placeStick(spot({ left: 860, right: 920 }), INSETS);
    expect(place.side).toBe("left");
    expect(place.left + 32).toBeLessThanOrEqual(860);
  });

  it("stays inside a stage with room on neither side", () => {
    const place = placeStick(spot({ left: 40, right: 280, stageWidth: 320 }), INSETS);
    expect(place.left).toBeGreaterThanOrEqual(12);
    expect(place.left + 32 + 104).toBeLessThanOrEqual(320);
  });

  it("keeps a length a hand can stop on when the room is far away or runs under the dock", () => {
    expect(placeStick(spot({ floorY: 300, ceilingY: 270 }), INSETS).height).toBe(120);
    const low = placeStick(spot({ floorY: 690, ceilingY: 580 }), INSETS);
    expect(low.height).toBe(120);
    expect(low.top + low.height).toBeLessThanOrEqual(612);
  });

  it("waits at the edge a light went past, the only place its height is set", () => {
    const inside = ({ left, top, height }: ReturnType<typeof placeStick>) => left >= 12 && left + 32 <= 1000 - 12 && top >= 48 && top + height <= 612;
    for (const over of [{ left: -80, right: -5 }, { left: 1201, right: 1260 }, { ceilingY: 620, floorY: 900 }, { ceilingY: -300, floorY: 20 }]) {
      const place = placeStick(spot(over), INSETS);
      expect(inside(place)).toBe(true);
      expect([place.low, place.high].every((share) => share >= 0 && share <= 1)).toBe(true);
    }
    for (const over of [{ left: -80, right: -5 }, { left: 1001, right: 1060 }]) expect(inside(placeStick(spot({ ...over, above: true, floorY: 230, ceilingY: 230 }), INSETS))).toBe(true);
  });

  describe("from straight above, where floor and ceiling are one spot", () => {
    const above = (over: Partial<StandingSpot> = {}) => placeStick(spot({ above: true, floorY: 230, ceilingY: 230, ...over }), INSETS);

    it("is a scale of its own, level with the light, toward the nearer end of the room", () => {
      expect(above({ left: 300, right: 340 })).toMatchObject({ side: "left", low: 0, high: 1, height: 128, top: 166 });
      expect(above({ left: 700, right: 740 }).side).toBe("right");
      expect(above({ left: 60, right: 100 }).side).toBe("right");
    });

    it("keeps its ends' words clear of the top row and of what the keys do over the dock", () => {
      expect(above({ top: 60, bottom: 80 }).top).toBe(68);
      const low = above({ top: 590, bottom: 610 });
      expect(low.top + low.height).toBeLessThanOrEqual(700 - 88 - 34);
    });

    it("stands clear of a screen's own distances", () => {
      const light = above({ left: 600, right: 700 });
      const screen = above({ id: "tv", left: 600, right: 700 });
      expect(screen.left - light.left).toBeGreaterThan(60);
    });
  });
});
