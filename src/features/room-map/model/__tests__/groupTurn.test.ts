import { describe, expect, it } from "vitest";

import { coveredPieces } from "@/features/room-view/model/deskPlan";
import { DEFAULT_ROOM_MAP, type FurniturePlacement, resolveRoomFootprint, type RoomMapConfig, stripPoints } from "@/shared/contracts/roomMap";

import { turnGroup } from "../groupTurn";
import { hueToPlanMetres, resolveHueChannelWorld } from "../hueChannelPosition";
import { boxInside } from "../insideWalls";
import { decorLightObjectId, furnitureObjectId, hueChannelObjectId, pictureObjectId, TV_ANCHOR_OBJECT_ID, usbStripObjectId } from "../objectId";
import { buildFootprint } from "../roomFootprint";
import { boxAround } from "../roomGroups";

const dimensions = { widthMeters: 6, depthMeters: 5, heightMeters: 2.5 };
const room = (patch: Partial<RoomMapConfig>): RoomMapConfig => ({ ...DEFAULT_ROOM_MAP, dimensions, ...patch });
const desk: FurniturePlacement = { id: "desk", type: "table", variant: "desk", x: 2, y: 2, width: 1.4, height: 0.7 };
const chair: FurniturePlacement = { id: "chair", type: "chair", x: 2.4, y: 2.8, width: 0.6, height: 0.6, rotation: 350 };
const ids = (...furniture: string[]) => new Set(furniture.map(furnitureObjectId));
const both = ids("desk", "chair");
const middle = (f: { x: number; y: number; width: number; height: number }) => ({ x: f.x + f.width / 2, y: f.y + f.height / 2 });
const turn = (cfg: RoomMapConfig, members: ReadonlySet<string>, degrees: number, riders: string[] = []): RoomMapConfig => {
  const turned = turnGroup(cfg, members, new Set([...members, ...riders]), null, degrees);
  if (!turned) throw new Error("refused");
  return { ...cfg, ...turned };
};

describe("turnGroup", () => {
  it("turns each piece and its place about the middle of them all", () => {
    const cfg = room({ furniture: [desk, chair] });
    const next = turn(cfg, both, 90);
    // The middle is halfway between theirs: (2.7, 2.725). Below it, the chair goes round to its left.
    expect(middle(next.furniture[0]!)).toEqual({ x: expect.closeTo(3.075, 3), y: expect.closeTo(2.725, 3) });
    expect(middle(next.furniture[1]!)).toEqual({ x: expect.closeTo(2.325, 3), y: expect.closeTo(2.725, 3) });
    expect(next.furniture.map((f) => f.rotation)).toEqual([90, 80]);
  });

  it("is back where it was after a whole turn, to a hair", () => {
    let cfg = room({ furniture: [desk, chair] });
    for (let i = 0; i < 24; i++) cfg = turn(cfg, both, 15);
    cfg.furniture.forEach((f, i) => {
      const was = [desk, chair][i]!;
      expect(Math.hypot(f.x - was.x, f.y - was.y)).toBeLessThan(0.01);
      expect(f.rotation).toBe(was.rotation ?? 0);
    });
  });

  // It has no stored direction.
  it("takes the screen round and leaves it facing as it does", () => {
    const tv = { x: 2.4, y: 2.05, width: 0.6, height: 0.06 };
    const next = turn(room({ furniture: [desk], tvAnchor: tv }), ids("desk"), 90, [TV_ANCHOR_OBJECT_ID]);
    // 27 cm behind the desk's middle, so beside it once turned; what rides along does not move the middle.
    expect(middle(next.tvAnchor!)).toEqual({ x: expect.closeTo(2.97, 3), y: expect.closeTo(2.35, 3) });
    expect(next.tvAnchor).toMatchObject({ width: 0.6, height: 0.06 });
    expect(next.tvAnchor).not.toHaveProperty("rotation");
    expect(middle(next.furniture[0]!)).toEqual({ x: expect.closeTo(2.7, 3), y: expect.closeTo(2.35, 3) });
  });

  it("turns a strip by every point, and a light where it stands with the way it faces", () => {
    const cfg = room({
      furniture: [desk],
      usbStrips: [{ stripId: "s", startX: 2, startY: 3.2, corners: [{ x: 3, y: 3.2 }], endX: 3, endY: 3.6, ledCount: 60, rises: [0, 0.4] }],
      hueChannels: [{ channelIndex: 0, x: 0, y: 0, z: -0.5, facing: 300 }, { channelIndex: 1, x: 0.1, y: 0, z: -0.5 }],
      structures: [{ id: "l", kind: "light", x: 3, y: 2.5, fixture: "ceiling" }],
    });
    const members = new Set([furnitureObjectId("desk"), usbStripObjectId("s"), hueChannelObjectId(0), hueChannelObjectId(1), decorLightObjectId("l")]);
    const next = turn(cfg, members, 90);
    const lengths = (map: RoomMapConfig) => {
      const points = [...stripPoints(map.usbStrips[0]!), middle(map.furniture[0]!), hueToPlanMetres(resolveHueChannelWorld(map.hueChannels[0]!, []), 6, 5), map.structures![0] as unknown as { x: number; y: number }];
      return points.slice(1).map((p, i) => Math.hypot(p.x - points[i]!.x, p.y - points[i]!.y));
    };
    lengths(next).forEach((length, i) => expect(length).toBeCloseTo(lengths(cfg)[i]!, 2));
    const [a, b] = stripPoints(next.usbStrips[0]!);
    expect([b!.x - a!.x, b!.y - a!.y]).toEqual([expect.closeTo(0, 3), expect.closeTo(1, 3)]);
    expect(next.usbStrips[0]!.rises).toEqual([0, 0.4]);
    expect(next.hueChannels[0]!.facing).toBe(30);
    // One that faces the nearest wall by itself goes on doing so.
    expect(next.hueChannels[1]).not.toHaveProperty("facing");
  });

  it("leaves a locked one, a picture and what is not in it where they are", () => {
    const cfg = room({ furniture: [desk, { ...chair, locked: true }, { ...chair, id: "other" }], structures: [{ id: "p", kind: "picture", x: 1, y: 0, width: 0.8, bottomMeters: 1.2, heightMeters: 0.6 }] });
    const next = turn(cfg, new Set([...both, pictureObjectId("p")]), 90);
    expect(next.furniture.slice(1)).toEqual(cfg.furniture.slice(1));
    expect(next.structures).toBe(cfg.structures);
    // The one that turns is its own middle.
    expect(next.furniture[0]).toMatchObject({ x: 2, y: 2, rotation: 90 });
  });

  describe("by a wall", () => {
    const inside = (cfg: RoomMapConfig) => {
      const corners = resolveRoomFootprint(cfg);
      return cfg.furniture.flatMap(coveredPieces).every((f) => boxInside(boxAround(f), corners));
    };
    const apart = (cfg: RoomMapConfig) => {
      const [a, b] = cfg.furniture.map(middle);
      return Math.hypot(a!.x - b!.x, a!.y - b!.y);
    };

    it("comes in as one until all of it is in the room", () => {
      const cfg = room({ furniture: [{ ...desk, x: 0, y: 0 }, { ...chair, x: 0.4, y: 0.8 }] });
      for (const degrees of [15, 45, 90, 180, 270]) {
        const next = turn(cfg, both, degrees);
        expect(inside(next)).toBe(true);
        expect(apart(next)).toBeCloseTo(apart(cfg), 2);
      }
    });

    it("comes off an inner wall too", () => {
      const footprint = buildFootprint({ kind: "L", corner: "topRight", width: 3, depth: 3 }, dimensions);
      const cfg = room({ footprint, furniture: [{ ...desk, x: 1.6, y: 0.4 }, { ...chair, x: 2.0, y: 1.2 }] });
      for (const degrees of [15, 90, 200]) {
        const next = turn(cfg, both, degrees);
        expect(inside(next)).toBe(true);
        expect(apart(next)).toBeCloseTo(apart(cfg), 2);
      }
    });

    it("does not turn where the room has no place for it so", () => {
      const cfg = room({ dimensions: { ...dimensions, depthMeters: 2 }, furniture: [{ ...desk, x: 1, y: 0.2, width: 2.5 }, { ...desk, id: "chair", x: 3.6, y: 0.2, width: 2 }] });
      expect(turnGroup(cfg, both, both, null, 90)).toBeNull();
      expect(turnGroup(cfg, both, both, null, 180)).not.toBeNull();
    });
  });

  it("takes a strip on its own pole round, and one round a column off it, home again with the rest", () => {
    const wound = { stripId: "w", startX: 3.6, startY: 2.35, endX: 3.6, endY: 2.35, ledCount: 180, ledsPerMeter: 60, wrap: { diameterMeters: 0.1, turns: 8 } };
    const members = new Set([furnitureObjectId("desk"), usbStripObjectId("w")]);
    const free = turn(room({ furniture: [desk], usbStrips: [wound] }), members, 90);
    // The middle is (3.15, 2.35).
    expect(free.usbStrips[0]).toMatchObject({ startX: 3.15, startY: 2.8, endX: 3.15, endY: 2.8 });
    let cfg = room({ furniture: [desk], usbStrips: [wound], structures: [{ id: "c", kind: "column", x: 3.6, y: 2.35, width: 0.4, depth: 0.4 }] });
    for (let i = 0; i < 4; i++) cfg = turn(cfg, members, 90);
    expect(cfg.usbStrips[0]).toMatchObject({ startX: 3.6, startY: 2.35 });
    expect(cfg.furniture[0]).toMatchObject({ x: 2, y: 2, rotation: 0 });
  });
});
