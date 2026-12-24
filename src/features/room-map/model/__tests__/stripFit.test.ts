import { describe, expect, it } from "vitest";

import { DEFAULT_ROOM_MAP, type TvAnchorPlacement, type UsbStripPlacement } from "@/shared/contracts/roomMap";

import { refitRetapedStrip, stripFitOffer } from "../stripFit";

const strip: UsbStripPlacement = { stripId: "s", ledCount: 60, ledsPerMeter: 60, startX: 1, startY: 2, endX: 2, endY: 2 };
const tv: TvAnchorPlacement = { x: 1, y: 0, width: 1.2, height: 0.1 };
const NONE = { dimensions: DEFAULT_ROOM_MAP.dimensions, usbStrips: [] };

describe("refitRetapedStrip", () => {
  it("refits to a new LED count or a new density", () => {
    expect(refitRetapedStrip(strip, { ...strip, ledCount: 90 }, NONE)).toMatchObject({ endX: 2.5 });
    expect(refitRetapedStrip(strip, { ...strip, ledsPerMeter: 30 }, NONE)).toMatchObject({ endX: 3 });
  });

  // Onto the wall sends the whole strip, LED count and all; it changed the length of a strip
  // whose run did not match its density.
  it("leaves the run alone when the count and density came back unchanged", () => {
    const long = { ...strip, endX: 4 };
    const moved = { ...long, startY: 0.01, endY: 0.01 };
    expect(refitRetapedStrip(long, moved, NONE)).toBe(moved);
  });

  // A U round a desk grew its last leg through the wall and was then pushed across the room, and a door
  // frame lost its right side: the count or the density of a tape was typed after its shape was made.
  it("leaves a strip that was bent or given heights as it was put, longer or shorter", () => {
    const desk = { ...strip, startX: 1.38, startY: 0.03, corners: [{ x: 1.38, y: 0.77 }, { x: 3.02, y: 0.77 }], endX: 3.02, endY: 0.03, ledCount: 300, ledsPerMeter: null };
    const wall = { ...strip, startX: 0.01, startY: 2.5, endX: 0.01, endY: 0.7, mountHeightMeters: 0.1, rises: [1.8] };
    for (const shaped of [desk, wall]) {
      for (const tape of [{ ledsPerMeter: 60 }, { ledsPerMeter: 300 }, { ledCount: 20, ledsPerMeter: 60 }]) {
        const after = { ...shaped, ...tape };
        expect(refitRetapedStrip(shaped, after, NONE)).toBe(after);
      }
    }
  });

  // The backlight's count is the screen's perimeter: refit, its middle left the screen.
  it("never refits the TV's backlight", () => {
    const backlight = { ...strip, startX: 1, startY: 0.1, endX: 2.2, endY: 0.1, ledCount: 100 };
    const retaped = { ...backlight, ledsPerMeter: 30 };
    expect(refitRetapedStrip(backlight, retaped, { ...NONE, tvAnchor: tv, usbStrips: [backlight] })).toBe(retaped);
  });
});

describe("stripFitOffer", () => {
  it("offers its LEDs' length when the run is more than a centimetre off it", () => {
    expect(stripFitOffer({ ...strip, endX: 2.5 }, NONE)).toBe(1);
    expect(stripFitOffer({ ...strip, endX: 2.005 }, NONE)).toBeUndefined();
    expect(stripFitOffer({ ...strip, ledsPerMeter: null, endX: 3 }, NONE)).toBeUndefined();
  });

  it("offers nothing a strip could not take: locked, the backlight, or no run to follow", () => {
    expect(stripFitOffer({ ...strip, endX: 3, locked: true }, NONE)).toBeUndefined();
    const backlight = { ...strip, startX: 1.2, startY: 0.1, endX: 2, endY: 0.1, ledCount: 100 };
    expect(stripFitOffer(backlight, { ...NONE, tvAnchor: tv, usbStrips: [backlight] })).toBeUndefined();
    expect(stripFitOffer({ ...strip, endX: 1 }, NONE)).toBeUndefined();
  });

  it("offers a bent strip no length that leaves the room", () => {
    const room = { ...NONE, dimensions: { ...DEFAULT_ROOM_MAP.dimensions, widthMeters: 4.2, depthMeters: 3.6 } };
    const desk = { ...strip, startX: 1.38, startY: 0.03, corners: [{ x: 1.38, y: 0.77 }, { x: 3.02, y: 0.77 }], endX: 3.02, endY: 0.3 };
    expect(stripFitOffer({ ...desk, ledCount: 300 }, room)).toBeUndefined();
    expect(stripFitOffer({ ...desk, ledCount: 186 }, room)).toBe(3.1);
    // Round the inside of an L: the box holds the point, the outline does not.
    const cut = { ...room, footprint: [{ x: 0, y: 0 }, { x: 4.2, y: 0 }, { x: 4.2, y: 2 }, { x: 2, y: 2 }, { x: 2, y: 3.6 }, { x: 0, y: 3.6 }] };
    const inner = { ...strip, startX: 1, startY: 1, corners: [{ x: 3, y: 1 }], endX: 3, endY: 1.5, ledCount: 210 };
    expect(stripFitOffer(inner, room)).toBe(3.5);
    expect(stripFitOffer(inner, cut)).toBeUndefined();
  });

  it("measures a bent strip along its corners", () => {
    expect(stripFitOffer({ ...strip, endX: 1.5, endY: 2.5, corners: [{ x: 1.5, y: 2 }] }, NONE)).toBeUndefined();
  });
});
