import { Vector3 } from "three";
import { describe, expect, it } from "vitest";

import { classifyFurniture } from "@/features/room-view/model/furnitureModel";
import { buildScreen } from "@/features/room-view/ui/scene/screen";
import type { SavedStrip } from "@/features/strips/model/placementStrip";
import { DEFAULT_ROOM_MAP, resolveScreenAspect, type RoomMapConfig, screenHeightPerWidth, type UsbStripPlacement } from "@/shared/contracts/roomMap";
import { LAYOUT } from "@/test/lights";

import { bandPath, type BandRun, placeUnder, type SeenRun, spotAt, stripBand } from "../stripBand";
import { stripFaces } from "../stripFaces";

const saved: SavedStrip[] = [{ id: "x", transport: { kind: "serial", portName: "COM3" }, layout: LAYOUT }];
const BEHIND: UsbStripPlacement = { stripId: "s", portName: "COM3", startX: 1, startY: 0.1, endX: 2.2, endY: 0.1, ledCount: 40 };
const ROOM: RoomMapConfig = { ...DEFAULT_ROOM_MAP, tvAnchor: { x: 1, y: 0.1, width: 1.2, height: 0.06 }, usbStrips: [BEHIND] };
const band = (config: RoomMapConfig, strips = saved) => stripBand(config, strips, config.usbStrips[0]!);
const spans = (runs: readonly BandRun[]) => runs.map(({ from, to }) => [from, to]);

describe("the band of a strip", () => {
  it("goes a hand outside the screen, side by side in the order of the wire, and its corners meet", () => {
    const runs = band(ROOM);
    expect(spans(runs)).toEqual([[0, 2500], [2500, 5000], [5000, 7500], [7500, 10_000]]);
    runs.forEach(({ b }, i) => {
      const next = runs[(i + 1) % runs.length]!.a;
      expect(Math.hypot(b.x - next.x, b.y - next.y, b.z - next.z)).toBeLessThan(1e-6);
    });
    const [top, right] = runs;
    expect(top!.b.x - top!.a.x).toBeCloseTo(1.2 + 0.2, 5);
    expect(right!.a.y - right!.b.y).toBeCloseTo(1.2 * screenHeightPerWidth(resolveScreenAspect(undefined)) + 0.2, 5);
  });

  it("turns with the screen", () => {
    const tvAnchor = { ...ROOM.tvAnchor!, x: 2, y: 2, rotation: 270 };
    const config = { ...ROOM, tvAnchor, usbStrips: [{ ...BEHIND, startX: 2.6, startY: 1.4, endX: 2.6, endY: 2.6 }] };
    const [top] = band(config);
    // Facing the left of the plan, its left as it is looked at is at the plan's head.
    expect(top!.b.x).toBeCloseTo(top!.a.x, 5);
    expect(top!.b.z - top!.a.z).toBeCloseTo(1.4, 5);
    expect(stripFaces(config, config.usbStrips[0]!)).toBeCloseTo(-Math.PI / 2, 5);
  });

  it.each([180, 270, 45])("lies round the tape the room draws behind a screen that faces %i", (rotation) => {
    const config = { ...ROOM, tvAnchor: { ...ROOM.tvAnchor!, x: 2, y: 2, rotation, backlightStripId: "s" }, usbStrips: [{ ...BEHIND, startX: 2.5, startY: 2, endX: 2.7, endY: 2 }] };
    const { rim } = buildScreen(config, classifyFurniture(config), undefined, () => ({ layout: LAYOUT }))!;
    rim!.group.updateMatrixWorld();
    const { width } = config.tvAnchor;
    const height = width * screenHeightPerWidth(resolveScreenAspect(undefined));
    const corner = rim!.group.localToWorld(new Vector3(-(width / 2 + 0.1), height / 2 + 0.1, 0));
    const start = band(config)[0]!.a;
    // The tape lies on the screen's back, a few centimetres behind its middle.
    expect(corner.distanceTo(new Vector3(start.x, start.y, start.z))).toBeLessThan(0.06);
  });

  it("follows the run of one that lies elsewhere, round its corners", () => {
    const shelf = { ...BEHIND, startX: 0.01, startY: 2, endX: 1, endY: 3, corners: [{ x: 0.01, y: 3 }], mountHeightMeters: 1 };
    const config = { ...ROOM, tvAnchor: undefined, usbStrips: [shelf] };
    const runs = band(config);
    expect(runs).toHaveLength(2);
    expect(runs[0]!.b).toEqual(runs[1]!.a);
    expect([runs[0]!.from, runs[1]!.to]).toEqual([0, 10_000]);
  });

  it("ends where the lit LEDs do, before what is left over", () => {
    const line = { ...BEHIND, startX: 0.01, startY: 1, endX: 0.01, endY: 3, mountHeightMeters: 1 };
    const config = { ...ROOM, tvAnchor: undefined, usbStrips: [line] };
    const [all] = band(config);
    const [lit, ...rest] = band(config, [{ ...saved[0]!, tape: { leds: 50 } }]);
    expect(rest).toEqual([]);
    expect([lit!.from, lit!.to]).toEqual([0, 10_000]);
    expect((lit!.b.z - lit!.a.z) / (all!.b.z - all!.a.z)).toBeCloseTo(40 / 50, 6);
  });

  it("is none for one nobody laid out", () => {
    expect(band(ROOM, [])).toEqual([]);
  });
});

it("is looked at from the room's side of its wall, and from anywhere where it lies free", () => {
  const { widthMeters: w, depthMeters: d } = ROOM.dimensions;
  const line = (startX: number, startY: number, endX: number, endY: number) => stripFaces({ ...ROOM, tvAnchor: undefined }, { ...BEHIND, startX, startY, endX, endY });
  expect(line(1, 0.01, 2, 0.01)).toBe(0);
  expect(line(1, d - 0.01, 2, d - 0.01)).toBe(Math.PI);
  expect(line(0.01, 1, 0.01, 2)).toBe(Math.PI / 2);
  expect(line(w - 0.01, 1, w - 0.01, 2)).toBe(-Math.PI / 2);
  expect(line(w / 2 - 0.5, d / 2, w / 2 + 0.5, d / 2)).toBeNull();
  expect(stripFaces(ROOM, BEHIND)).toBeCloseTo(0, 10);
});

/** Two sides with a stand between them. */
const SEEN: SeenRun[] = [
  { from: 0, to: 5000, a: { x: 0, y: 0 }, b: { x: 100, y: 0 } },
  { from: 5000, to: 10_000, a: { x: 140, y: 0 }, b: { x: 240, y: 0 } },
];

it("is one line where its runs meet, and two where a stand is between them", () => {
  expect(bandPath(SEEN, { from: 2500, to: 7500 })).toBe("M50.0 0.0L100.0 0.0M140.0 0.0L190.0 0.0");
  expect(bandPath([SEEN[0]!, { ...SEEN[1]!, a: { x: 100, y: 0 } }], { from: 0, to: 10_000 })).toBe("M0.0 0.0L100.0 0.0L240.0 0.0");
});

it("has the ends of a stretch on the side they are of, and the nearest place under a spot", () => {
  expect(spotAt(SEEN, 5000)).toEqual({ x: 100, y: 0 });
  expect(spotAt(SEEN, 5000, true)).toEqual({ x: 140, y: 0 });
  expect(spotAt(SEEN.slice(0, 1), 6000)).toBeNull();
  expect(placeUnder(SEEN, { x: 50, y: 12 }, 10)).toEqual({ place: 2500, catches: 500 });
  expect(placeUnder(SEEN, { x: 135, y: 5 }, 10).place).toBe(5000);
  expect(placeUnder([{ ...SEEN[0]!, b: { x: 2, y: 0 } }], { x: 0, y: 0 }, 10).catches).toBe(1250);
});
