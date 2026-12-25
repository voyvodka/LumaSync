import { describe, expect, it } from "vitest";

import { DEFAULT_ROOM_MAP, type FurniturePlacement, type RoomMapConfig } from "@/shared/contracts/roomMap";

import { pressIsFor } from "../pressUnder";

const piece = (id: string, x: number, y: number, width: number, height: number, over: Partial<FurniturePlacement> = {}): FurniturePlacement => ({ id, type: "table", x, y, width, height, ...over });
const room: RoomMapConfig = {
  ...DEFAULT_ROOM_MAP,
  furniture: [piece("desk", 1, 1, 1.6, 0.7), piece("speaker", 1.05, 1.05, 0.2, 0.2, { type: "other" }), piece("stool", 2.65, 1.2, 0.4, 0.4), piece("rug", 0.5, 0.5, 3, 3, { type: "rug" })],
  tvAnchor: { x: 1.4, y: 1.1, width: 0.6, height: 0.06, screenKind: "monitor", backlightStripId: "own" },
  usbStrips: [{ stripId: "own", startX: 1.4, startY: 1.1, endX: 2, endY: 1.1, ledCount: 30 }, { stripId: "s", startX: 1, startY: 2, endX: 2, endY: 2, ledCount: 30 }],
};

describe("pressIsFor", () => {
  it("is what lies beside the picked piece or stands on it: a light, a strip, a piece", () => {
    for (const id of ["hue-0", "decor-l", "picture-p", "usb-s", "tv", "furniture-speaker", "furniture-stool"]) expect(pressIsFor(room, "furniture-desk", id)).toBe(true);
    // The other way round it stands half over the stool, and not on it.
    expect(pressIsFor(room, "furniture-stool", "furniture-desk")).toBe(true);
  });

  it("is not what the picked one stands on, a rug, the screen's own strip, or a window or a door, which have the rest of their length", () => {
    expect(pressIsFor(room, "furniture-speaker", "furniture-desk")).toBe(false);
    expect(pressIsFor(room, "tv", "furniture-desk")).toBe(false);
    expect(pressIsFor(room, "furniture-stool", "furniture-rug")).toBe(false);
    expect(pressIsFor(room, "tv", "usb-own")).toBe(false);
    for (const id of ["window-w", "door-d"]) expect(pressIsFor(room, "furniture-desk", id)).toBe(false);
  });
});
