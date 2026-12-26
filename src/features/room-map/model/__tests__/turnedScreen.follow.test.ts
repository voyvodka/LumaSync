// Another monitor followed, each of the two with the way it faces.
import { describe, expect, it } from "vitest";

import { screenHold } from "@/features/room-view/model/screenHold";
import { type RoomMapConfig, stripCentre } from "@/shared/contracts/roomMap";

import { followMonitor, takenOver } from "../followedScreen";
import { after, desk, faces, middle, monitor, opened, room, second, strip } from "./fixtures/turnedScreen";

describe("following a monitor at an angle", () => {
  const two = (over: Partial<RoomMapConfig> = {}) => opened(room({ furniture: [desk(), second()], ...over })).config;
  const swap = (config: RoomMapConfig) => after(config, followMonitor(config, "m"));

  it("takes its angle, and gives the other its own: there and back is the first room", () => {
    for (const rotation of [200, 160, 0, 270]) {
      const from = two({ furniture: [desk(), second({ rotation })] });
      const there = swap(from);
      expect(faces(there)).toBe(rotation);
      expect(there.furniture[1]!.rotation).toBe(180);
      const back = swap(there);
      expect(back.tvAnchor).not.toHaveProperty("rotation");
      expect(back.furniture[1]!.rotation).toBe(rotation);
      expect(middle(back)).toEqual({ x: expect.closeTo(middle(from).x, 2), y: expect.closeTo(middle(from).y, 2) });
    }
  });

  // A piece with no angle faces the TV wall, a screen with none faces away from it.
  it("writes 0 for a monitor with no angle of its own", () => {
    const there = swap(two({ furniture: [desk({ y: 1.5, rotation: 180 }), second({ y: 1.8, rotation: undefined })], tvAnchor: monitor({ y: 1.9, rotation: 0 }) }));
    expect(there.tvAnchor!.rotation).toBe(0);
  });

  it("is what a monitor left alone takes over with", () => {
    const from = two();
    expect(faces(after(from, takenOver(from, { tvAnchor: undefined })))).toBe(200);
  });

  it("moves no strip on a desk along a side wall, though the followed one is drawn in from its back", () => {
    const side = desk({ x: 3.85, y: 1.65, rotation: 90 });
    const from = opened(room({ furniture: [side, second({ x: 4.55, y: 2.25, rotation: 270 })], tvAnchor: monitor({ x: 4.67, y: 1.6, rotation: 270 }), usbStrips: [strip({ startX: 4.97, endX: 4.97, startY: 1.4, endY: 1.85 })] })).config;
    const drawn = screenHold(from)!;
    expect(drawn.x).toBeCloseTo(4.86, 2);
    const there = swap(from);
    const { x, y } = stripCentre(there.usbStrips[0]!);
    // Where it was drawn, behind the screen that was followed, by that one's middle along both of the plan's axes.
    expect({ x, y }).toEqual({ x: expect.closeTo(drawn.x, 2), y: expect.closeTo(drawn.y, 2) });
  });
});
