import { describe, expect, it } from "vitest";

import { DEFAULT_ROOM_MAP, type HueChannelPlacement, type HueZone, type RoomMapConfig } from "@/shared/contracts/roomMap";

import { planMetresToHue } from "../hueChannelPosition";
import { movedLights } from "../movedLights";
import { resizeRoom } from "../roomResize";

const SOFA = { id: "sofa", type: "sofa" as const, x: 4, y: 2, width: 1, height: 1 };
const zoneAt = (x: number, y: number): HueZone => {
  const { x: centerX, y: centerY } = planMetresToHue(x, y, 5, 4);
  return { id: "z", name: "Z", channelIndices: [0], entertainmentAreaId: "a", centerX, centerY, centerZ: 0, scaleX: 0.2, scaleY: 0.25, scaleZ: 0.4 };
};
/** `x` and `y` are where the light stood before its zone was dragged: only the place in the zone counts. */
const LIGHT: HueChannelPlacement = { channelIndex: 0, channelId: 0, entertainmentAreaId: "a", x: -0.9, y: 0.9, z: 0, zoneId: "z", zoneRelativePosition: { x: 0, y: 0, z: 0 } };

describe("movedLights — a light in a zone that was dragged", () => {
  const wider = (zone: HueZone) => {
    const room: RoomMapConfig = { ...DEFAULT_ROOM_MAP, dimensions: { widthMeters: 5, depthMeters: 4, heightMeters: 2.6 }, tvAnchor: undefined, furniture: [SOFA], hueChannels: [LIGHT], zones: [zone] };
    return movedLights(room, { ...room, ...resizeRoom(room, { widthMeters: 7, depthMeters: 4, heightMeters: 2.6 }, 100) });
  };

  // The line sent the user to Devices, where everything was in sync.
  it("is not counted when it keeps its place on the bridge", () => {
    expect(wider(zoneAt(2, 1))).toBe(0);
  });

  it("is counted when it went along with a piece", () => {
    expect(wider(zoneAt(4.5, 2.5))).toBe(1);
  });
});
