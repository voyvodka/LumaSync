import { describe, expect, it } from "vitest";

import { DEFAULT_ROOM_MAP, type RoomMapConfig, type UsbStripPlacement } from "@/shared/contracts/roomMap";
import type { LedStrip, StripTape } from "@/shared/contracts/strips";

import { backlightOf } from "../backlight";
import { withStripTapes } from "../stripTapes";

const LAYOUT = { counts: { top: 34, right: 18, bottom: 34, left: 18 }, bottomMissing: 0, cornerOwnership: "horizontal", visualPreset: "subtle", startAnchor: "top-start", direction: "cw", totalLeds: 104 } as const;
const saved = (tape?: StripTape, layout: LedStrip["layout"] = LAYOUT): LedStrip[] => [{ id: "own", enabled: true, transport: { kind: "serial", portName: "COM3" }, hardware: {}, layout, tape }];
const placed = (over: Partial<UsbStripPlacement> = {}): UsbStripPlacement => ({ stripId: "s", portName: "COM3", startX: 1, startY: 2, endX: 2, endY: 2, ledCount: 9, ...over });
const room = (...usbStrips: UsbStripPlacement[]): RoomMapConfig => ({ ...DEFAULT_ROOM_MAP, tvAnchor: undefined, usbStrips });

describe("withStripTapes", () => {
  it("reads a linked strip's LEDs and density from the strip, whatever copy its place holds", () => {
    const [strip] = withStripTapes(room(placed({ ledsPerMeter: 30 })), saved({ leds: 180, ledsPerMeter: 60 })).usbStrips;
    expect(strip).toEqual(placed({ ledCount: 180, ledsPerMeter: 60 }));
    expect(withStripTapes(room(placed({ ledsPerMeter: 30 })), saved()).usbStrips[0]).toEqual(placed({ ledCount: 104, ledsPerMeter: 30 }));
  });

  it("is the very same room where the copies are right, or no saved strip is the whole of a place", () => {
    const right = room(placed({ ledCount: 180, ledsPerMeter: 60 }));
    expect(withStripTapes(right, saved({ leds: 180, ledsPerMeter: 60 }))).toBe(right);
    for (const map of [room(placed({ portName: undefined })), room(placed({ portName: "COM9" })), room(placed(), placed({ stripId: "b" }))]) {
      expect(withStripTapes(map, saved({ leds: 180, ledsPerMeter: 60 }))).toBe(map);
    }
    const plain = room(placed());
    expect(withStripTapes(plain, [{ ...saved({ ledsPerMeter: 60 })[0]!, layout: undefined }])).toBe(plain);
  });

  // A connect lays a strip loose before the screen, and a density on it reads as a hand's work.
  it("leaves the light of the screen its light", () => {
    const map: RoomMapConfig = { ...room(placed({ startY: 0.9, endY: 0.9 })), tvAnchor: { x: 1, y: 0.1, width: 1, height: 0.05 } };
    expect(backlightOf(map)?.strip.stripId).toBe("s");
    const read = withStripTapes(map, saved({ leds: 180, ledsPerMeter: 60 }));
    expect(backlightOf(read)?.strip.stripId).toBe("s");
    expect(read.usbStrips[0]).toMatchObject({ ledCount: 180 });
  });
});
