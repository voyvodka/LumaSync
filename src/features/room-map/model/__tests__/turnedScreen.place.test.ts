// What the library puts by a side wall, and what a light there is mirrored by.
import { describe, expect, it } from "vitest";

import { middleOf } from "@/features/room-view/model/screenFrame";
import type { FurniturePlacement } from "@/shared/contracts/roomMap";

import { placeMonitor, placeScreen } from "../placeAtWall";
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
