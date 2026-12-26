import { describe, expect, it } from "vitest";

import { DEFAULT_ROOM_MAP, type RoomMapConfig } from "@/shared/contracts/roomMap";

import { aboveMarks } from "../aboveMarks";
import { flatSpot } from "../flatSpot";

const ROOM: RoomMapConfig = {
  ...DEFAULT_ROOM_MAP,
  dimensions: { widthMeters: 5, depthMeters: 4, heightMeters: 2.5 },
  hueChannels: [{ channelIndex: 0, channelId: 0, x: 0, y: 0, z: 0 }],
  structures: [
    { id: "north", kind: "picture", x: 1, y: 0, width: 1, heightMeters: 0.6, bottomMeters: 1.2 },
    { id: "west", kind: "picture", x: 0, y: 2, width: 1, heightMeters: 0.6, bottomMeters: 1.2 },
    { id: "lamp", kind: "light", x: 4, y: 3, fixture: "pendant" },
  ],
  furniture: [
    { id: "sofa", type: "sofa", x: 1, y: 2, width: 2, height: 1 },
    { id: "second", type: "other", variant: "monitor", x: 2, y: 1, width: 0.6, height: 0.2, rotation: 90 },
  ],
  zones: [{ id: "a", name: "Sofa", entertainmentAreaId: "area", centerX: 0, centerY: 0, centerZ: 0, scaleX: 0.2, scaleY: 0.25, scaleZ: 0.4, channelIndices: [] }],
};
const marks = aboveMarks(ROOM, { models: new Map(), overhead: new Set(), screen: { x: 2.5, y: 0.1, width: 1.2 } });
const at = (id: string | null, held: string | null = null) => flatSpot(ROOM, marks, id, held, { x: 10, y: 20, scale: 100 }, { width: 800, height: 600 });

describe("flatSpot", () => {
  it("is each thing with a height of its own, as wide as it is drawn and seen from above", () => {
    expect(at("hue-0")).toMatchObject({ left: 244, right: 276, floorY: 220, ceilingY: 220, above: true, stageWidth: 800, stageHeight: 600 });
    expect(at("decor-lamp")).toMatchObject({ left: 390, right: 430, top: 300, bottom: 340 });
    expect(at("tv")).toMatchObject({ left: 200, right: 320, floorY: 30 });
    const [north, west] = [at("picture-north")!, at("picture-west")!];
    expect(north.right - north.left).toBeCloseTo(100);
    expect(west.bottom - west.top).toBeCloseTo(100);
    expect(west.right - west.left).toBe(10);
  });

  it("is a monitor the lights do not follow, as it is turned", () => {
    const { left, right, top, bottom } = at("furniture-second")!;
    for (const [edge, px] of [[left, 230], [right, 250], [top, 100], [bottom, 160]] as const) expect(edge).toBeCloseTo(px);
  });

  it("is the zone in the hand's reach while that is what is picked, and nothing for a piece or a window", () => {
    expect(at(null, "a")).toMatchObject({ id: "zone-a", left: 210, right: 310 });
    expect(at(null)).toBeNull();
    expect(at("furniture-sofa")).toBeNull();
  });
});
