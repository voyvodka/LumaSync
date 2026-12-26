import { describe, expect, it } from "vitest";

import { coveredPieces } from "@/features/room-view/model/deskPlan";
import { DEFAULT_ROOM_MAP, type FurniturePlacement, resolveRoomFootprint, type RoomMapConfig, stripPoints, type UsbStripPlacement } from "@/shared/contracts/roomMap";

import { backlightOf } from "../backlight";
import { copyGroup } from "../groupCopy";
import { boxInside } from "../insideWalls";
import { decorLightObjectId, furnitureObjectId, hueChannelObjectId, parseObjectId, pictureObjectId, TV_ANCHOR_OBJECT_ID, usbStripObjectId } from "../objectId";
import { buildFootprint } from "../roomFootprint";
import { boxAround, legBoxes, shared } from "../roomGroups";

const dimensions = { widthMeters: 6, depthMeters: 5, heightMeters: 2.5 };
const room = (patch: Partial<RoomMapConfig>): RoomMapConfig => ({ ...DEFAULT_ROOM_MAP, dimensions, ...patch });
const desk: FurniturePlacement = { id: "desk", type: "table", variant: "desk", x: 1, y: 1, width: 1.4, height: 0.7, label: "Mine" };
const chair: FurniturePlacement = { id: "chair", type: "chair", x: 1.4, y: 1.8, width: 0.6, height: 0.6, rotation: 20 };
const ids = (...furniture: string[]) => furniture.map(furnitureObjectId);
const both = ids("desk", "chair");
const copied = (cfg: RoomMapConfig, members: readonly string[]) => {
  const copy = copyGroup(cfg, members, null);
  if (typeof copy === "string") throw new Error(copy);
  return { ...copy, map: { ...cfg, ...copy.patch } };
};
const boxesOf = (pieces: readonly FurniturePlacement[]) => pieces.flatMap(coveredPieces).map(boxAround);
/** The least gap between any of these and any of those. */
const gap = (a: ReturnType<typeof boxesOf>, b: ReturnType<typeof boxesOf>) => Math.min(...a.flatMap((p) => b.map((q) => -shared(p, q))));

describe("copyGroup", () => {
  it("puts them down beside the originals, as they stand to each other and touching none", () => {
    const cfg = room({ furniture: [desk, chair] });
    const { map, ids: made } = copied(cfg, both);
    const copies = map.furniture.slice(2);
    expect(map.furniture.slice(0, 2)).toEqual([desk, chair]);
    expect(copies.map((f) => furnitureObjectId(f.id))).toEqual(made);
    expect(copies.map(({ x, y, id: _id, ...rest }) => rest)).toEqual([desk, chair].map(({ x, y, id: _id, ...rest }) => rest));
    const by = copies.map((f, i) => [f.x - cfg.furniture[i]!.x, f.y - cfg.furniture[i]!.y]);
    expect(by[1]).toEqual([expect.closeTo(by[0]![0]!, 6), expect.closeTo(by[0]![1]!, 6)]);
    // Beside them: the two and their copies share a side, 10 cm apart.
    expect(Math.min(...by[0]!.map(Math.abs))).toBeCloseTo(0, 6);
    expect(gap(boxesOf(copies), boxesOf([desk, chair]))).toBeCloseTo(0.1, 2);
  });

  it("goes to the nearest free floor where there is none beside them", () => {
    // A wall of cabinets right, and no room for the two left of them, above or below.
    const cabinet = (id: string, y: number): FurniturePlacement => ({ id, type: "storage", x: 2.5, y, width: 0.9, height: 1.6 });
    const cfg = room({ dimensions: { ...dimensions, depthMeters: 3.3 }, furniture: [desk, chair, cabinet("a", 0), cabinet("b", 1.65)] });
    const copies = copied(cfg, both).map.furniture.slice(4);
    expect(copies[0]!.x).toBeGreaterThan(3.4);
    expect(gap(boxesOf(copies), boxesOf(cfg.furniture))).toBeGreaterThanOrEqual(0.05 - 1e-6);
    // No further than it has to: 5 to 15 cm off the cabinets.
    expect(copies[0]!.x).toBeLessThan(3.56);
  });

  it("stays in a shaped room, off its columns and the lamps on the floor", () => {
    const footprint = buildFootprint({ kind: "L", corner: "topRight", width: 3, depth: 3 }, dimensions);
    const lamp = { channelIndex: 0, x: -0.4, y: -0.55, z: -0.6 };
    const cfg = room({ footprint, furniture: [desk, chair], hueChannels: [lamp], structures: [{ id: "c", kind: "column", x: 1.6, y: 3.4, width: 0.4, depth: 0.4 }] });
    const copies = boxesOf(copied(cfg, both).map.furniture.slice(2));
    expect(copies.every((box) => boxInside(box, resolveRoomFootprint(cfg)))).toBe(true);
    expect(gap(copies, [{ x0: 1.4, x1: 1.8, y0: 3.2, y1: 3.6 }])).toBeGreaterThan(0.04);
    // The lamp stands at (1.8, 3.875).
    expect(gap(copies, [{ x0: 1.8, x1: 1.8, y0: 3.875, y1: 3.875 }])).toBeGreaterThan(0.1);
  });

  it("lets a rug's copy lie under what is not copied, and nothing of it over the originals", () => {
    const rug: FurniturePlacement = { id: "rug", type: "rug", x: 0.8, y: 0.8, width: 2, height: 1.8 };
    const sofa: FurniturePlacement = { id: "sofa", type: "sofa", x: 3.2, y: 0.2, width: 2, height: 0.9 };
    const cfg = room({ dimensions: { ...dimensions, depthMeters: 2.7 }, furniture: [rug, chair, sofa] });
    const [rugToo, chairToo] = copied(cfg, ids("rug", "chair")).map.furniture.slice(3);
    expect(gap(boxesOf([rugToo!]), boxesOf([sofa]))).toBeLessThan(0);
    expect(gap(boxesOf([chairToo!]), boxesOf([sofa]))).toBeGreaterThan(0);
    expect(gap(boxesOf([rugToo!, chairToo!]), boxesOf([rug, chair]))).toBeGreaterThan(0);
  });

  it("leaves out the screen, a Hue light and a house lamp, and says so where nothing else is picked", () => {
    const cfg = room({
      furniture: [desk],
      tvAnchor: { x: 1.3, y: 1.1, width: 0.6, height: 0.06 },
      hueChannels: [{ channelIndex: 0, x: 0.9, y: 0.9, z: 0 }],
      structures: [{ id: "l", kind: "light", x: 3, y: 2.5, fixture: "ceiling" }],
    });
    const rest = [TV_ANCHOR_OBJECT_ID, hueChannelObjectId(0), decorLightObjectId("l")];
    const { patch, ids: made } = copied(cfg, [...rest, furnitureObjectId("desk")]);
    expect(Object.keys(patch)).toEqual(["furniture"]);
    expect(made).toHaveLength(1);
    expect(copyGroup(cfg, rest, null)).toBe("nothing");
  });

  it("copies a strip without its light, clear of the first and never as the screen's light", () => {
    const strip: UsbStripPlacement = { stripId: "s", lightId: "desk", portName: "COM3", startX: 1, startY: 0.6, corners: [{ x: 2.4, y: 0.6 }], endX: 2.4, endY: 1.4, ledCount: 90, ledsPerMeter: 60 };
    const cfg = room({ furniture: [desk], usbStrips: [strip], tvAnchor: { x: 3.2, y: 0.02, width: 1.2, height: 0.08 } });
    const { map, ids: made } = copied(cfg, [usbStripObjectId("s"), furnitureObjectId("desk")]);
    const copy = map.usbStrips[1]!;
    expect(copy).not.toHaveProperty("portName");
    expect(made).toEqual([usbStripObjectId(copy.stripId), furnitureObjectId(map.furniture[1]!.id)]);
    expect([copy.lightId, copy.portName]).toEqual([undefined, undefined]);
    expect([copy.startX - strip.startX, copy.startY - strip.startY]).toEqual([expect.closeTo(map.furniture[1]!.x - 1, 3), expect.closeTo(map.furniture[1]!.y - 1, 3)]);
    expect(gap(legBoxes(stripPoints(copy)), legBoxes(stripPoints(strip)))).toBeGreaterThan(0.05);
    expect(backlightOf(map)).toBe(null);
  });

  it("copies a strip round a column onto a pole of its own", () => {
    const wound: UsbStripPlacement = { stripId: "w", startX: 4, startY: 2.5, endX: 4, endY: 2.5, ledCount: 180, ledsPerMeter: 60, wrap: { diameterMeters: 0.1, turns: 2 } };
    const cfg = room({ furniture: [chair], usbStrips: [wound], structures: [{ id: "c", kind: "column", x: 4, y: 2.5, width: 0.4, depth: 0.4 }] });
    const copy = copied(cfg, [furnitureObjectId("chair"), usbStripObjectId("w")]).map.usbStrips[1]!;
    expect(Math.max(Math.abs(copy.startX - 4), Math.abs(copy.startY - 2.5))).toBeGreaterThan(0.25);
    expect([copy.endX, copy.endY]).toEqual([copy.startX, copy.startY]);
  });

  it("hangs a picture on the free wall beside it, and two of them clear of each other", () => {
    const picture = (id: string, x: number) => ({ id, kind: "picture" as const, x, y: 0, width: 0.8, bottomMeters: 1.2, heightMeters: 0.6 });
    const cfg = room({ furniture: [desk], structures: [picture("p", 1), picture("q", 2)] });
    const { map, ids: made } = copied(cfg, [pictureObjectId("p"), pictureObjectId("q")]);
    const xs = map.structures!.map((s) => (s as { x: number }).x).sort((a, b) => a - b);
    expect(xs).toHaveLength(4);
    xs.slice(1).forEach((x, i) => expect(x - xs[i]!).toBeGreaterThanOrEqual(0.8));
    expect(made.map((id) => parseObjectId(id)?.kind)).toEqual(["picture", "picture"]);
    expect(map.furniture).toBe(cfg.furniture);
  });

  it("says when the room has no place for them", () => {
    const cfg = room({ dimensions: { ...dimensions, widthMeters: 2.6, depthMeters: 2.6 }, furniture: [desk, chair] });
    expect(copyGroup(cfg, both, null)).toBe("noRoom");
  });
});
