import { describe, expect, it } from "vitest";

import { DEFAULT_ROOM_MAP, type HueChannelPlacement, type HueZone, type RoomMapConfig } from "@/shared/contracts/roomMap";

import { underArea } from "../movedArea";

const light = (channelIndex: number, entertainmentAreaId: string | null): HueChannelPlacement => ({ channelIndex, entertainmentAreaId, x: 0, y: 0, z: 0 });
const zone = (id: string, entertainmentAreaId: string) => ({ id, entertainmentAreaId, name: id, channelIndices: [0] }) as unknown as HueZone;

describe("an area made again under another id", () => {
  it("takes its lights, its zones and the lights set aside along, and no other area's", () => {
    const room: RoomMapConfig = {
      ...DEFAULT_ROOM_MAP,
      hueChannels: [light(0, "old"), light(0, "other"), light(1, null)],
      zones: [zone("a", "old"), zone("b", "other")],
      hueLightsAside: [light(2, "old")],
    };
    const { room: now, moved } = underArea(room, "old", "new");
    expect(moved).toBe(true);
    expect(now.hueChannels.map((one) => one.entertainmentAreaId)).toEqual(["new", "other", null]);
    expect(now.zones.map((one) => one.entertainmentAreaId)).toEqual(["new", "other"]);
    expect(now.hueLightsAside?.map((one) => one.entertainmentAreaId)).toEqual(["new"]);
  });

  it("leaves a room that has nothing of it as it is", () => {
    expect(underArea(DEFAULT_ROOM_MAP, "old", "new")).toEqual({ room: DEFAULT_ROOM_MAP, moved: false });
  });
});
