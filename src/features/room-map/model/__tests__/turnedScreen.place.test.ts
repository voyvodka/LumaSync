// What the library puts by a side wall, and what a light there is mirrored by.
import { describe, expect, it } from "vitest";

import { middleOf } from "@/features/room-view/model/screenFrame";
import { screenHold } from "@/features/room-view/model/screenHold";
import { type FurniturePlacement, resolveScreenRotation } from "@/shared/contracts/roomMap";

import { placeMonitor, placeScreen } from "../placeAtWall";
import { screenDropped } from "../screenTurned";
import { placeSpeakers } from "../placeExtras";
import { getObjectRects } from "../snapGeometry";
import { desk, monitor, room } from "./fixtures/turnedScreen";

describe("placing by a side wall", () => {
  const side = desk({ x: 3.85, y: 1.65, rotation: 90 });

  it("sets a first monitor on a desk there to who sits at it, as a second one is", () => {
    const none = room({ furniture: [side], tvAnchor: undefined });
    const { screen } = placeScreen(none, "monitor")!;
    expect(screen.rotation).toBe(270);
    expect(middleOf(screen)).toEqual({ x: expect.closeTo(4.86, 2), y: expect.closeTo(2, 2) });
    expect(placeMonitor({ ...none, tvAnchor: screen })!.piece.rotation).toBe(290);
    const back = placeScreen(room({ furniture: [desk({ y: 3.3, rotation: 180 })], tvAnchor: undefined }), "monitor")!.screen;
    expect(back.rotation).toBe(0);
    expect(middleOf(back).y).toBeCloseTo(3.86, 2);
  });

  it("puts a TV on a unit along a side wall, facing as that does", () => {
    const unit: FurniturePlacement = { id: "u", type: "storage", variant: "tvUnit", x: 3.975, y: 1.775, width: 1.6, height: 0.45, rotation: 270 };
    const placed = placeScreen(room({ furniture: [unit], tvAnchor: undefined }), "tv")!;
    expect(placed.screen.rotation).toBe(270);
    expect(middleOf(placed.screen)).toEqual({ x: expect.closeTo(4.9, 2), y: expect.closeTo(2, 2) });
    expect(placeScreen(room({ furniture: [{ ...unit, x: 1.7, y: 0, rotation: 180 }], tvAnchor: undefined }), "tv")!.screen).not.toHaveProperty("rotation");
  });

  // Put the wrong way round, as at the TV wall: nobody sits between it and the wall it looks at.
  it.each([
    ["right", { x: 3.975, y: 1.775 }, 90, 270, { x: 4.9, y: 2 }],
    ["left", { x: -0.575, y: 1.775 }, 270, 90, { x: 0.1, y: 2 }],
    ["back", { x: 1.7, y: 3.55 }, 180, 0, { x: 2.5, y: 3.9 }],
  ])("faces a TV away from the %s wall over a unit whose front looks at it", (_wall, at, rotation, facing, middle) => {
    const unit: FurniturePlacement = { id: "u", type: "storage", variant: "tvUnit", width: 1.6, height: 0.45, rotation, ...at };
    const { screen } = placeScreen(room({ furniture: [unit], tvAnchor: undefined }), "tv")!;
    expect(resolveScreenRotation(screen)).toBe(facing);
    expect(middleOf(screen)).toEqual({ x: expect.closeTo(middle.x, 2), y: expect.closeTo(middle.y, 2) });
  });

  it("faces a monitor dropped on a desk to who sits at it, and a TV dropped by a wall out of that at once", () => {
    const none = room({ furniture: [side], tvAnchor: undefined });
    expect(resolveScreenRotation(screenDropped(none, "monitor", { x: 4.8, y: 2 }))).toBe(270);
    expect(screenDropped(room({ tvAnchor: undefined }), "monitor", { x: 2.5, y: 0.2 })).not.toHaveProperty("rotation");
    expect(screenDropped(room({ furniture: [desk({ rotation: 180 })], tvAnchor: undefined }), "monitor", { x: 2.5, y: 0.2 })).not.toHaveProperty("rotation");
    expect(screenDropped(none, "monitor", { x: 1, y: 2 })).not.toHaveProperty("rotation");
    const bare = room({ furniture: [], tvAnchor: undefined });
    for (const [x, y, facing] of [[4.99, 2, 270], [0.02, 2, 90], [2.5, 3.98, 0], [2.5, 0.02, 180]] as const) {
      const screen = screenDropped(bare, "tv", { x, y });
      expect(resolveScreenRotation(screen)).toBe(facing);
      expect(screenHold({ ...bare, tvAnchor: screen })!.by).toBe("wall");
    }
    expect(screenDropped(bare, "tv", { x: 2.5, y: 2 })).toEqual({ x: 2, y: 1.95, width: 1, height: 0.1, screenKind: "tv" });
  });

  it("puts speakers to the screen's own left and right, facing as it does", () => {
    const config = room({ furniture: [side], tvAnchor: monitor({ x: 4.56, y: 1.975, rotation: 270 }) });
    const placed = placeSpeakers(config);
    expect(placed).toHaveLength(2);
    const [left, right] = placed.map((piece) => ({ ...middleOf(piece), rotation: piece.rotation })) as [{ x: number; y: number; rotation: number }, { x: number; y: number; rotation: number }];
    // For who looks at the right wall the front of the room is on the left.
    expect(left.y).toBeLessThan(1.7);
    expect(right.y).toBeGreaterThan(2.3);
    expect(left.x).toBeCloseTo(right.x, 2);
    expect([left.rotation, right.rotation]).toEqual([270, 270]);
  });

  it("offers a Hue light the mirror across the screen's own line, and none at an angle between", () => {
    const lamps = [0, 1].map((channelIndex) => ({ channelIndex, x: 0, y: channelIndex ? 0.5 : -0.5, z: 0 }));
    const mirrors = (rotation?: number) => getObjectRects(room({ hueChannels: lamps, tvAnchor: monitor({ x: 4.56, y: 1.775, rotation }) }), "hue-0").filter(({ mirror }) => mirror !== undefined);
    expect(mirrors(270)).toEqual([expect.objectContaining({ over: "y", mirror: expect.closeTo(1.8), x: 2.5, y: expect.closeTo(2.6) })]);
    expect(mirrors(200)).toEqual([]);
    expect(mirrors()).toEqual([expect.objectContaining({ mirror: expect.closeTo(4.86), y: expect.closeTo(1) })]);
  });
});
