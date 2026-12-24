import { describe, expect, it } from "vitest";

import { DEFAULT_ROOM_MAP, type RoomMapConfig, type RoomStructure } from "@/shared/contracts/roomMap";

import { removeGroup } from "../groupRemove";
import { decorLightObjectId, furnitureObjectId, hueChannelObjectId, TV_ANCHOR_OBJECT_ID, usbStripObjectId } from "../objectId";

const piece = (id: string, more = {}) => ({ id, type: "chair" as const, x: 0, y: 0, width: 1, height: 1, ...more });
const lamp = { id: "dining", kind: "light", x: 1, y: 3, fixture: "pendant" } as const;
const window_ = { id: "w", kind: "window", x: 0, y: 1, width: 1, sillMeters: 1, heightMeters: 1 } as const;
const config: RoomMapConfig = {
  ...DEFAULT_ROOM_MAP,
  furniture: [piece("a"), piece("b"), piece("kept", { locked: true })],
  usbStrips: [{ stripId: "s", startX: 0, startY: 0, endX: 1, endY: 0, ledCount: 30 }],
  tvAnchor: { x: 1, y: 0, width: 1, height: 0.1, backlightStripId: "s" },
  hueChannels: [{ channelIndex: 0, x: 0, y: 0, z: 0 }],
  structures: [window_, lamp] as RoomStructure[],
};
const ctx = { hueAreaId: null };

describe("removeGroup", () => {
  it("takes every member away in one patch, a house light included, and leaves the room's window", () => {
    const patch = removeGroup(config, [furnitureObjectId("a"), furnitureObjectId("b"), decorLightObjectId("dining"), TV_ANCHOR_OBJECT_ID, usbStripObjectId("s")], ctx);
    expect(patch.furniture?.map((f) => f.id)).toEqual(["kept"]);
    expect(patch.structures).toEqual([window_]);
    expect(patch.usbStrips).toEqual([]);
    expect(patch).toHaveProperty("tvAnchor", undefined);
  });

  it("keeps what is locked and what is the bridge's: a group of those changes nothing", () => {
    expect(removeGroup(config, [furnitureObjectId("kept"), hueChannelObjectId(0)], ctx)).toEqual({});
  });
});
