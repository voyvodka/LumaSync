import { describe, expect, it } from "vitest";

import golden from "../../__tests__/roomLightsFrame.golden.json";
import { frameRevision, readRoomLights } from "../roomLightsFrame";

const bytes = (hex: string) => Uint8Array.from(hex.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16)).buffer;

describe("readRoomLights", () => {
  // The same file `room_feed_tests.rs` holds the sent bytes to.
  it("hands each strip its own colours, and none to an output no light is", () => {
    const colours = readRoomLights(bytes(golden.hex), golden.layout)!;
    expect(frameRevision(bytes(golden.hex))).toBe(golden.layout.layoutRevision);
    expect([...colours.keys()]).toEqual(["desk"]);
    expect([...colours.get("desk")!]).toEqual(golden.leds.slice(0, 2).flat());
  });

  it("drops a frame of another layout, of another length and a short one", () => {
    const frame = bytes(golden.hex);
    expect(readRoomLights(frame, { ...golden.layout, layoutRevision: 4 })).toBeNull();
    expect(readRoomLights(frame, { ...golden.layout, strips: [{ id: "desk", leds: 4 }] })).toBeNull();
    expect(readRoomLights(frame.slice(0, -1), golden.layout)).toBeNull();
    expect(readRoomLights(new ArrayBuffer(3), golden.layout)).toBeNull();
  });
});
