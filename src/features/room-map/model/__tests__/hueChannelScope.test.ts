import { describe, expect, it } from "vitest";

import type { HueChannelPlacement, HueZone } from "@/shared/contracts/roomMap";

import { lightsOnShow, zonesOnShow } from "../hueChannelScope";

const lights: HueChannelPlacement[] = ["a", "b"].map((entertainmentAreaId) => ({ channelIndex: 0, entertainmentAreaId, x: 0, y: 0, z: 0 }));
const zones = ["a", "b"].map((entertainmentAreaId) => ({ id: `z-${entertainmentAreaId}`, entertainmentAreaId }) as HueZone);

describe("what the room shows of Hue", () => {
  it("is the chosen area's lights and zones", () => {
    expect(lightsOnShow(lights, "b", true)).toEqual([lights[1]]);
    expect(zonesOnShow(zones, "b", true)).toEqual([zones[1]]);
  });

  // Every area's at once stood over each other, and one dragged was any of them.
  it("is nothing while a bridge is paired and no area chosen", () => {
    expect(lightsOnShow(lights, null, true)).toEqual([]);
    expect(zonesOnShow(zones, null, true)).toEqual([]);
  });

  it("is every place kept once the bridge is forgotten", () => {
    expect(lightsOnShow(lights, null, false)).toEqual(lights);
    expect(zonesOnShow(zones, null, false)).toEqual(zones);
  });
});
