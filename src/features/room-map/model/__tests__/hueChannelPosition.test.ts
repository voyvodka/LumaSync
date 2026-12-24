import { describe, expect, it } from "vitest";

import type { HueChannelPlacement, HueZone } from "@/shared/contracts/roomMap";
import { HUE_CHANNEL_HEIGHT_ORIGIN } from "@/shared/contracts/roomMap";
import {
  hueToPlanMetres,
  isOutsideRoom,
  planMetresToHue,
  moveHueChannelToWorld,
  nudgeHueChannel,
  hueChannelZRange,
  resolveHueChannelWorld,
  resolveHueChannelWorldZ,
  setHueChannelWorldZ,
  zoneRelativeAt,
} from "../hueChannelPosition";

const ZONE: HueZone = {
  id: "zone-a",
  name: "Sofa",
  entertainmentAreaId: "area-1",
  centerX: 0.4,
  centerY: -0.2,
  centerZ: 0,
  scaleX: 0.25,
  scaleY: 0.5,
  scaleZ: 0.5,
  channelIndices: [0],
  borderColor: "#3b82f6",
};

/** Absolute x/y deliberately disagree with the zone-derived position, which is
 *  the shape a stale-leftover channel actually has on disk. */
const BOUND: HueChannelPlacement = {
  channelIndex: 0,
  x: -0.9,
  y: -0.9,
  z: 0,
  zoneId: "zone-a",
  zoneRelativePosition: { x: 0.5, y: -0.5, z: 0 },
};

const FREE: HueChannelPlacement = { channelIndex: 1, x: 0.1, y: 0.2, z: 0 };

describe("resolveHueChannelWorld", () => {
  it("derives a bound channel's position from its zone, ignoring absolute x/y", () => {
    // 0.4 + 0.25*0.5 = 0.525 ; -0.2 + 0.5*(-0.5) = -0.45
    expect(resolveHueChannelWorld(BOUND, [ZONE])).toEqual({ x: 0.525, y: -0.45 });
  });

  it("uses absolute x/y for an unbound channel", () => {
    expect(resolveHueChannelWorld(FREE, [ZONE])).toEqual({ x: 0.1, y: 0.2 });
  });

  it("falls back to absolute when the bound zone is missing from the list", () => {
    expect(resolveHueChannelWorld(BOUND, [])).toEqual({ x: -0.9, y: -0.9 });
  });

  // Until the bridge answers, such a light has no position; past the walls nobody could reach it.
  it("puts a light stored outside the room in its middle, still without a position", () => {
    for (const at of [{ x: 2, y: 2 }, { x: 0.3, y: -1.2 }]) {
      expect(resolveHueChannelWorld({ ...FREE, ...at }, [ZONE])).toEqual({ x: 0, y: 0 });
      expect(isOutsideRoom({ ...FREE, ...at }, [ZONE])).toBe(true);
    }
    expect(resolveHueChannelWorld({ ...FREE, x: 1, y: -1 }, [ZONE])).toEqual({ x: 1, y: -1 });
    expect(isOutsideRoom({ ...BOUND, x: 2, y: 2 }, [ZONE])).toBe(false);
  });

  it("clamps a zone-derived position into the Hue cube", () => {
    const far: HueZone = { ...ZONE, centerX: 0.9, scaleX: 0.5 };
    expect(resolveHueChannelWorld({ ...BOUND, zoneRelativePosition: { x: 1, y: 0, z: 0 } }, [far]).x).toBe(1);
  });
});

describe("moveHueChannelToWorld", () => {
  it("writes zone-relative for a bound channel and keeps absolute in step", () => {
    const moved = moveHueChannelToWorld(BOUND, [ZONE], 0.4, -0.2);
    // The zone centre is relative (0, 0).
    expect(moved.zoneRelativePosition?.x).toBeCloseTo(0, 10);
    expect(moved.zoneRelativePosition?.y).toBeCloseTo(0, 10);
    expect(moved.x).toBe(0.4);
    expect(moved.y).toBe(-0.2);
  });

  it("round-trips through resolve", () => {
    const moved = moveHueChannelToWorld(BOUND, [ZONE], 0.5, -0.3);
    const back = resolveHueChannelWorld(moved, [ZONE]);
    expect(back.x).toBeCloseTo(0.5, 10);
    expect(back.y).toBeCloseTo(-0.3, 10);
  });

  it("writes only absolute for an unbound channel", () => {
    const moved = moveHueChannelToWorld(FREE, [ZONE], 0.3, 0.4);
    expect(moved).toEqual({ ...FREE, x: 0.3, y: 0.4 });
    expect(moved.zoneRelativePosition).toBeUndefined();
  });

  it("does not divide by a zero zone scale", () => {
    const degenerate: HueZone = { ...ZONE, scaleX: 0, scaleY: 0 };
    const moved = moveHueChannelToWorld(BOUND, [degenerate], 0.2, 0.2);
    expect(moved.x).toBe(0.2);
    expect(Number.isFinite(moved.zoneRelativePosition?.x ?? 0)).toBe(true);
  });

  it("clamps a move that would leave the zone box", () => {
    const moved = moveHueChannelToWorld(BOUND, [ZONE], 1, 1);
    expect(moved.zoneRelativePosition?.x).toBe(1);
    expect(moved.zoneRelativePosition?.y).toBe(1);
  });
});

describe("nudgeHueChannel", () => {
  it("moves a bound channel by a world delta, which the old code could not do", () => {
    const before = resolveHueChannelWorld(BOUND, [ZONE]);
    const after = resolveHueChannelWorld(nudgeHueChannel(BOUND, [ZONE], 0.05, 0), [ZONE]);
    // Writing ch.x directly left the rendered position untouched.
    expect(after.x - before.x).toBeCloseTo(0.05, 10);
    expect(after.y).toBeCloseTo(before.y, 10);
  });

  it("moves an unbound channel by the same world delta", () => {
    expect(nudgeHueChannel(FREE, [ZONE], 0.05, -0.05)).toMatchObject({
      x: expect.closeTo(0.15, 10),
      y: expect.closeTo(0.15, 10),
    });
  });
});

describe("setHueChannelWorldZ", () => {
  it("stamps the height as the user's on both the free and the bound path", () => {
    const free = setHueChannelWorldZ(FREE, [ZONE], 0.6);
    expect(free).toMatchObject({ z: 0.6, zOrigin: HUE_CHANNEL_HEIGHT_ORIGIN.USER });

    const bound = setHueChannelWorldZ(BOUND, [ZONE], 0.25);
    expect(bound.zOrigin).toBe(HUE_CHANNEL_HEIGHT_ORIGIN.USER);
    // centreZ 0 + scaleZ 0.5 * relative 0.5 ⇒ 0.25
    expect(bound.zoneRelativePosition?.z).toBeCloseTo(0.5, 6);
  });
});

describe("hueChannelZRange", () => {
  it("is the whole floor-to-ceiling range for an unbound channel", () => {
    expect(hueChannelZRange(FREE, [ZONE])).toEqual({ min: -1, max: 1, zone: null });
  });

  // The slider used to run floor to ceiling while the value it wrote was
  // clamped to the zone: most of its travel moved nothing.
  it("narrows to the zone's vertical extent for a bound channel", () => {
    const range = hueChannelZRange(BOUND, [ZONE]);
    expect(range.zone).toBe(ZONE);
    expect(range.min).toBeCloseTo(-0.5, 6);
    expect(range.max).toBeCloseTo(0.5, 6);
    // Every height inside the range is one the channel can hold.
    const top = setHueChannelWorldZ(BOUND, [ZONE], range.max);
    expect(resolveHueChannelWorldZ(top, [ZONE])).toBeCloseTo(range.max, 6);
  });

  it("stays inside the bridge's cube for a zone that reaches past it", () => {
    const high = { ...ZONE, centerZ: 0.8, scaleZ: 0.5 };
    const range = hueChannelZRange(BOUND, [high]);
    expect(range.max).toBe(1);
    expect(range.min).toBeCloseTo(0.3, 6);
  });
});

describe("zoneRelativeAt", () => {
  it("keeps a light the zone already holds where it stands", () => {
    const inside: HueChannelPlacement = { channelIndex: 2, x: 0.45, y: -0.1, z: 0.25 };
    const at = zoneRelativeAt(inside, [ZONE], ZONE);
    expect(at.x).toBeCloseTo(0.2);
    expect(at.y).toBeCloseTo(0.2);
    expect(at.z).toBeCloseTo(0.5);
  });

  it("reads a bound light where its zone puts it, not its stale absolute pair", () => {
    expect(zoneRelativeAt(BOUND, [ZONE], ZONE)).toEqual({ x: 0.5, y: -0.5, z: 0 });
  });

  it("brings a light from outside to the nearest point inside", () => {
    const outside: HueChannelPlacement = { channelIndex: 2, x: -0.9, y: 0.9, z: 0 };
    expect(zoneRelativeAt(outside, [ZONE], ZONE)).toEqual({ x: -1, y: 1, z: 0 });
  });
});

describe("hueToPlanMetres / planMetresToHue", () => {
  it("puts the cube's corners on the plan's: left wall at x 0, the TV wall at y 0", () => {
    expect(hueToPlanMetres({ x: -1, y: 1 }, 5, 4)).toEqual({ x: 0, y: 0 });
    expect(hueToPlanMetres({ x: 1, y: -1 }, 5, 4)).toEqual({ x: 5, y: 4 });
    expect(hueToPlanMetres({ x: 0, y: 0 }, 5, 4)).toEqual({ x: 2.5, y: 2 });
  });

  it("round-trips a position", () => {
    const back = planMetresToHue(1.25, 3, 5, 4);
    expect(back.x).toBeCloseTo(-0.5, 9);
    expect(back.y).toBeCloseTo(-0.5, 9);
    const plan = hueToPlanMetres(back, 5, 4);
    expect(plan.x).toBeCloseTo(1.25, 9);
    expect(plan.y).toBeCloseTo(3, 9);
  });
});
