import { describe, expect, it } from "vitest";

import { DEFAULT_ROOM_MAP, type HueZone, type RoomMapConfig } from "@/shared/contracts/roomMap";

import { groupStep, moveGroup } from "../groupMove";
import { resolveHueChannelWorld } from "../hueChannelPosition";
import { buildFootprint } from "../roomFootprint";
import { decorLightObjectId, furnitureObjectId, hueChannelObjectId, pictureObjectId, TV_ANCHOR_OBJECT_ID, usbStripObjectId, windowObjectId } from "../objectId";

const zone: HueZone = {
  id: "z",
  name: "z",
  entertainmentAreaId: "a",
  centerX: 0,
  centerY: 0,
  centerZ: 0,
  scaleX: 0.5,
  scaleY: 0.5,
  scaleZ: 1,
  channelIndices: [0],
  borderColor: "#fff",
};
const room = (patch: Partial<RoomMapConfig>): RoomMapConfig => ({
  ...DEFAULT_ROOM_MAP,
  dimensions: { widthMeters: 4, depthMeters: 4, heightMeters: 2.6 },
  ...patch,
});

describe("moveGroup", () => {
  it("moves a zone-bound light where it is drawn, and only the viewed area's", () => {
    const cfg = room({
      zones: [zone],
      hueChannels: [
        { channelIndex: 0, entertainmentAreaId: "a", x: 0.9, y: 0.9, z: 0, zoneId: "z", zoneRelativePosition: { x: 0, y: 0, z: 0 } },
        { channelIndex: 0, entertainmentAreaId: "b", x: 0, y: 0, z: 0 },
      ],
    });
    const next = moveGroup(cfg, new Set([hueChannelObjectId(0)]), "a", 0.5, 0);
    expect(resolveHueChannelWorld(next.hueChannels[0]!, cfg.zones).x).toBeCloseTo(0.25);
    expect(next.hueChannels[1]).toBe(cfg.hueChannels[1]);
  });

  it("keeps pieces inside the walls", () => {
    const cfg = room({ furniture: [{ id: "sofa", type: "sofa", x: 1.5, y: 1, width: 2, height: 1 }] });
    expect(moveGroup(cfg, new Set([furnitureObjectId("sofa")]), null, 1, 0).furniture[0]!.x).toBe(2);
  });

  // The reducer puts the screen's own strip behind it after the move, whoever moved it.
  it("moves a strip that is in the group, and leaves one that is not", () => {
    const behind = { stripId: "bl", startX: 1, startY: 0.1, endX: 2.2, endY: 0.1, ledCount: 40 };
    const cfg = room({ tvAnchor: { x: 1, y: 0, width: 1.2, height: 0.1 }, usbStrips: [behind] });
    expect(moveGroup(cfg, new Set([TV_ANCHOR_OBJECT_ID]), null, 0.5, 0).usbStrips[0]).toBe(behind);
    const both = moveGroup(cfg, new Set([TV_ANCHOR_OBJECT_ID, usbStripObjectId("bl")]), null, 0.5, 0);
    expect(both.usbStrips[0]).toMatchObject({ startX: 1.5, endX: 2.7 });
  });

  const desk = { id: "desk", type: "table" as const, x: 1, y: 1, width: 1.4, height: 0.7 };
  const chair = { id: "chair", type: "chair" as const, x: 2.6, y: 1.2, width: 0.6, height: 0.6 };
  const ids = (...names: string[]) => new Set(names.map(furnitureObjectId));

  // Each was held in the room by itself: the chair stopped at the wall and the desk went on into it.
  it("stops as a whole where the first of them meets a wall", () => {
    const cfg = room({ furniture: [desk, chair] });
    const next = moveGroup(cfg, ids("desk", "chair"), null, 1, 0).furniture;
    expect(next.map((f) => f.x)).toEqual([1.8, 3.4]);
    const back = moveGroup(cfg, ids("desk", "chair"), null, 0, -3).furniture;
    expect(back.map((f) => f.y)).toEqual([0, 0.2]);
  });

  it("measures a turned piece by what it covers, and a light and a strip by where they are", () => {
    const turned = { ...desk, rotation: 90 };
    // It covers 1.35 to 2.05 across, and 0.65 to 2.05 down the room.
    expect(groupStep(room({ furniture: [turned] }), ids("desk"), null, -3, -3)).toEqual({ dx: -1.35, dy: -0.65 });
    const cfg = room({
      furniture: [desk],
      hueChannels: [{ channelIndex: 0, x: 0.9, y: 0, z: 0 }],
      usbStrips: [{ stripId: "s", startX: 1, startY: 3.7, endX: 2, endY: 3.7, ledCount: 30 }],
    });
    expect(groupStep(cfg, new Set([furnitureObjectId("desk"), hueChannelObjectId(0)]), null, 1, 0).dx).toBeCloseTo(0.2);
    expect(groupStep(cfg, new Set([furnitureObjectId("desk"), usbStripObjectId("s")]), null, 0, 1).dy).toBeCloseTo(0.3);
  });

  it("leaves a locked one where it is, and is not held up by it", () => {
    const cfg = room({ furniture: [desk, { ...chair, x: 3.4, locked: true }] });
    expect(moveGroup(cfg, ids("desk", "chair"), null, 0.5, 0).furniture.map((f) => f.x)).toEqual([1.5, 3.4]);
  });

  it("lets one that stands past a wall come back and go no further out", () => {
    const cfg = room({ furniture: [{ ...desk, x: -0.5 }] });
    expect(groupStep(cfg, ids("desk"), null, -0.1, 0).dx).toBe(0);
    expect(moveGroup(cfg, ids("desk"), null, 0.1, 0).furniture[0]!.x).toBe(-0.4);
  });

  describe("in a room with a cut corner", () => {
    const dimensions = { widthMeters: 5, depthMeters: 4, heightMeters: 2.5 };
    const cut = (kind: "L" | "U") => buildFootprint(kind === "L" ? { kind, corner: "topRight", width: 2, depth: 2 } : { kind, side: "top", width: 1, depth: 2, offset: 2 }, dimensions)!;
    const sofa = { id: "sofa", type: "sofa" as const, x: 0.8, y: 0.6, width: 2, height: 0.9 };
    const stool = { id: "stool", type: "chair" as const, x: 0.4, y: 2.6, width: 0.6, height: 0.6 };
    const ell = room({ dimensions, footprint: cut("L"), furniture: [sofa, stool] });
    const both = ids("sofa", "stool");
    const xy = (cfg: RoomMapConfig) => cfg.furniture.map(({ x, y }) => [x, y]);

    // Held by the rectangle round the room alone, the sofa went through the inner wall and stood outside.
    it("stops as a whole at the inner wall, held or in one long step", () => {
      expect(groupStep(ell, both, null, 1, 0)).toEqual({ dx: 0.2, dy: 0 });
      let cfg = ell;
      for (let i = 0; i < 30; i++) cfg = { ...cfg, ...moveGroup(cfg, both, null, 0.1, 0) };
      expect(xy(cfg)).toEqual([[1, 0.6], [0.6, 2.6]]);
    });

    it("goes along the inner wall under a hand that is past it", () => {
      expect(groupStep(ell, both, null, 1, 0.5)).toEqual({ dx: 0.2, dy: 0.5 });
      // Below the cut the way is free.
      expect(groupStep(ell, ids("sofa"), null, 1.5, 1.6)).toEqual({ dx: 1.5, dy: 1.6 });
    });

    it("may be put down past a notch, and not in it", () => {
      const cfg = room({ dimensions, footprint: cut("U"), furniture: [{ ...stool, y: 0.5 }] });
      expect(groupStep(cfg, ids("stool"), null, 3, 0).dx).toBe(3);
      expect(groupStep(cfg, ids("stool"), null, 1.2, 0).dx).toBe(1);
      expect(groupStep(cfg, ids("stool"), null, 2.5, 0).dx).toBe(1);
    });

    it("lets one that stands in the cut come out, and one a centimetre into the wall go no further", () => {
      const from = (x: number) => room({ dimensions, footprint: cut("L"), furniture: [{ ...stool, x, y: 0.5 }] });
      expect(groupStep(from(3.5), ids("stool"), null, -1.5, 0).dx).toBe(-1.5);
      expect(groupStep(from(2.41), ids("stool"), null, 0.1, 0).dx).toBe(0);
      expect(groupStep(from(2.41), ids("stool"), null, -0.1, 0).dx).toBe(-0.1);
    });

    it("measures a corner desk by its two arms, and a strip by its run", () => {
      // Round the inner corner, the wall in its open one.
      const round = { id: "round", type: "table" as const, variant: "desk" as const, deskShape: "cornerLeft" as const, x: 2.1, y: 0.8, width: 2, height: 1.6, rotation: 270 };
      const cfg = room({ dimensions, footprint: cut("L"), furniture: [round] });
      expect(groupStep(cfg, ids("round"), null, 0.1, -0.1)).toEqual({ dx: 0, dy: 0 });
      expect(groupStep(cfg, ids("round"), null, -0.1, 0.1)).toEqual({ dx: -0.1, dy: 0.1 });
      const across = room({ dimensions, footprint: cut("U"), usbStrips: [{ stripId: "s", startX: 1, startY: 2.2, endX: 4, endY: 2.2, ledCount: 60 }] });
      expect(groupStep(across, new Set([usbStripObjectId("s")]), null, 0, -1).dy).toBe(-0.2);
    });
  });

  it("goes on past a light that has met its zone's edge", () => {
    const cfg = room({
      furniture: [desk],
      zones: [zone],
      hueChannels: [{ channelIndex: 0, entertainmentAreaId: "a", x: 0.5, y: 0, z: 0, zoneId: "z", zoneRelativePosition: { x: 1, y: 0, z: 0 } }],
    });
    const next = moveGroup(cfg, new Set([furnitureObjectId("desk"), hueChannelObjectId(0)]), "a", 0.5, 0);
    expect(next.furniture[0]!.x).toBe(1.5);
    expect(resolveHueChannelWorld(next.hueChannels[0]!, cfg.zones).x).toBe(0.5);
  });

  describe("what hangs or is hung", () => {
    const structures: RoomMapConfig["structures"] = [
      { id: "p", kind: "picture", x: 1, y: 0, width: 0.8, bottomMeters: 1.2, heightMeters: 0.6 },
      { id: "l", kind: "light", x: 2, y: 2, fixture: "pendant" },
      { id: "w", kind: "window", x: 3, y: 0, width: 0.8, sillMeters: 0.9, heightMeters: 1.2 },
    ];
    const cfg = room({ furniture: [desk], structures });
    const all = new Set([furnitureObjectId("desk"), pictureObjectId("p"), decorLightObjectId("l"), windowObjectId("w")]);
    const at = (next: { structures?: RoomMapConfig["structures"] }) => (next.structures as { x: number; y: number }[]).map(({ x, y }) => [x, y]);

    it("takes a house lamp along, and a picture along its own wall alone", () => {
      expect(at(moveGroup(cfg, all, null, 0.3, 0))).toEqual([[1.3, 0], [2.3, 2], [3, 0]]);
      // A metre down the picture is nearer the left wall, and stays on its own.
      expect(at(moveGroup(cfg, all, null, 0, 1))).toEqual([[1, 0], [2, 3], [3, 0]]);
    });

    it("stops where the picture's wall ends, and not where it only leaves it", () => {
      expect(groupStep(cfg, all, null, -1, 0).dx).toBeCloseTo(-0.6);
      expect(groupStep(cfg, all, null, 0, -1).dy).toBe(-1);
    });
  });

  describe("the strip behind the screen", () => {
    const tvAnchor = { x: 1, y: 0, width: 1.2, height: 0.1, backlightStripId: "bl" };
    const behind = { stripId: "bl", startX: 0.9, startY: 0.1, endX: 2.3, endY: 0.1, ledCount: 40 };

    it("goes nowhere without its screen, and holds nothing up", () => {
      const cfg = room({ furniture: [desk], tvAnchor, usbStrips: [{ ...behind, endX: 4 }] });
      const next = moveGroup(cfg, new Set([furnitureObjectId("desk"), usbStripObjectId("bl")]), null, 0.5, 0);
      expect(next.furniture[0]!.x).toBe(1.5);
      expect(next.usbStrips[0]).toBe(cfg.usbStrips[0]);
    });

    it("lets the screen go to the wall though it is the longer of the two", () => {
      const cfg = room({ tvAnchor, usbStrips: [behind] });
      expect(groupStep(cfg, new Set([TV_ANCHOR_OBJECT_ID, usbStripObjectId("bl")]), null, -2, 0).dx).toBe(-1);
    });

    it("is put from where a held key found it", () => {
      const base = room({ tvAnchor, usbStrips: [behind] });
      const now = room({ tvAnchor: { ...tvAnchor, x: 1.5 }, usbStrips: [{ ...behind, startX: 1.4, endX: 2.8 }] });
      expect(moveGroup(now, new Set([TV_ANCHOR_OBJECT_ID]), null, -0.5, 0, base).usbStrips[0]).toBe(behind);
    });
  });
});
