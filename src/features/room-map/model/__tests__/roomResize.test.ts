import { describe, expect, it } from "vitest";

import { DEFAULT_ROOM_MAP, type RoomMapConfig } from "@/shared/contracts/roomMap";

import { buildFootprint } from "../roomFootprint";
import { ROOM_SIDE_MIN_M, resizeRoom, resizeRoomFromSide, shiftedContents } from "../roomResize";

const dims = { widthMeters: 5, depthMeters: 4, heightMeters: 2.5 };

describe("resizeRoomFromSide", () => {
  it("grows from the right wall with nothing in the room moving", () => {
    expect(resizeRoomFromSide(dims, undefined, "right", 1.2)).toEqual({
      dimensions: { ...dims, widthMeters: 6.2 },
      footprint: undefined,
      shift: { x: 0, y: 0 },
    });
  });

  it("grows from the left wall by moving the room's contents with it", () => {
    expect(resizeRoomFromSide(dims, undefined, "left", 0.5)?.shift).toEqual({ x: 0.5, y: 0 });
  });

  it("stops at the smallest room", () => {
    const next = resizeRoomFromSide(dims, undefined, "bottom", -10);
    expect(next?.dimensions.depthMeters).toBe(ROOM_SIDE_MIN_M);
    expect(next?.shift).toEqual({ x: 0, y: 0 });
  });

  it("keeps an L's cut where it stands while the far wall moves", () => {
    const L = buildFootprint({ kind: "L", corner: "bottomRight", width: 2, depth: 1.5 }, dims);
    const next = resizeRoomFromSide(dims, L, "left", 1);
    // The step's inner corner was at (3, 2.5); the room grew a metre to the left, so it is at 4.
    expect(next?.footprint).toContainEqual({ x: 4, y: 2.5 });
    expect(next?.dimensions.widthMeters).toBe(6);
  });

  it("refuses a pull that would break the outline", () => {
    const L = buildFootprint({ kind: "L", corner: "bottomRight", width: 2, depth: 1.5 }, dims);
    expect(resizeRoomFromSide(dims, L, "right", -2)).toBeNull();
  });
});

describe("shiftedContents", () => {
  // A drag merges each step over the last one's map, so a step that says nothing of them keeps the last one's.
  it("names the Hue zones and their lights even where the size leaves them as they were", () => {
    const zone = { id: "z", name: "Sofa", entertainmentAreaId: "a", centerX: 0, centerY: 0, centerZ: 0, scaleX: 0.4, scaleY: 0.5, scaleZ: 0.8, channelIndices: [0] };
    const config: RoomMapConfig = {
      ...DEFAULT_ROOM_MAP,
      dimensions: dims,
      zones: [zone],
      hueChannels: [{ channelIndex: 0, x: 0, y: 0, z: 0, zoneId: "z", zoneRelativePosition: { x: 0, y: 0, z: 0 } }],
    };
    expect(shiftedContents(config, 0, 0, { dimensions: dims }, 100)).toMatchObject({ zones: config.zones, hueChannels: config.hueChannels });
    expect(shiftedContents(config, 0, 0, { dimensions: { ...dims, widthMeters: 8 } }, 100).zones).not.toEqual(config.zones);
  });
});

describe("resizeRoom", () => {
  const config: RoomMapConfig = {
    ...DEFAULT_ROOM_MAP,
    dimensions: dims,
    furniture: [{ id: "sofa", type: "sofa", x: 2, y: 2, width: 1, height: 1, label: "Sofa" }],
    imageLayers: [{ id: "plan", label: "Plan", path: "plan.png", offsetX: 10, offsetY: 20, scale: 1 }],
  };

  it("keeps everything where it stands from the room's middle, image layers in pixels", () => {
    const patch = resizeRoom(config, { ...dims, widthMeters: 7 }, 100);
    expect(patch.dimensions?.widthMeters).toBe(7);
    expect(patch.furniture?.[0]).toMatchObject({ x: 3, y: 2 });
    expect(patch.imageLayers?.[0]).toMatchObject({ offsetX: 110, offsetY: 20 });
    expect(patch).not.toHaveProperty("footprint");
  });

  it("moves a shaped room's outline with its size, and leaves it for a height alone", () => {
    const footprint = buildFootprint({ kind: "L", corner: "bottomRight", width: 2, depth: 1.5 }, dims);
    expect(resizeRoom({ ...config, footprint }, { ...dims, widthMeters: 7 }, 100).footprint).not.toEqual(footprint);
    expect(resizeRoom({ ...config, footprint }, { ...dims, heightMeters: 3 }, 100)).not.toHaveProperty("footprint");
  });
});
