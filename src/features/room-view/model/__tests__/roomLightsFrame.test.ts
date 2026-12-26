import { describe, expect, it } from "vitest";

import golden from "../../__tests__/roomLightsFrame.golden.json";
import { frameRevision, readRoomLights } from "../roomLightsFrame";

const bytes = (hex: string) => Uint8Array.from(hex.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16)).buffer;

describe("readRoomLights", () => {
  // The same file `room_feed_tests.rs` holds the sent bytes to.
  it("hands each strip and each lamp its own colours, and none to an output no light is", () => {
    const colours = readRoomLights(bytes(golden.hex), golden.layout)!;
    expect(frameRevision(bytes(golden.hex))).toBe(golden.layout.layoutRevision);
    expect([...colours.strips.keys()]).toEqual(["desk"]);
    expect([...colours.strips.get("desk")!]).toEqual(golden.leds.slice(0, 2).flat());
    expect([...colours.lamps].map(([channel, rgb]) => [channel, [...rgb]])).toEqual(golden.layout.lamps.map((channel, i) => [channel, golden.lamps[i]]));
  });

  // The stream is still starting: the strips are drawn, and the lamps are as they are without a feed.
  it("hands no lamp a colour where the frame has another number of them than the layout", () => {
    const colours = readRoomLights(bytes(golden.hex), { ...golden.layout, lamps: [...golden.layout.lamps, 9] })!;
    expect([...colours.strips.keys()]).toEqual(["desk"]);
    expect(colours.lamps.size).toBe(0);
  });

  it("drops a frame of another layout, of another length and a short one", () => {
    const frame = bytes(golden.hex);
    expect(readRoomLights(frame, { ...golden.layout, layoutRevision: 4 })).toBeNull();
    expect(readRoomLights(frame, { ...golden.layout, strips: [{ id: "desk", leds: 4 }] })).toBeNull();
    expect(readRoomLights(frame.slice(0, -1), golden.layout)).toBeNull();
    expect(readRoomLights(new ArrayBuffer(3), golden.layout)).toBeNull();
  });
});
