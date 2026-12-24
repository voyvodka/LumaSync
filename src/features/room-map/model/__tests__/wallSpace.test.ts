import { describe, expect, it } from "vitest";

import { DEFAULT_ROOM_MAP, type PictureStructure, type RoomMapConfig, type RoomStructure } from "@/shared/contracts/roomMap";

import { pictureObjectId } from "../objectId";
import { placePicture } from "../placeExtras";
import { ROOM_OBJECT_KINDS } from "../roomObjectKinds";
import { ROOM_TEMPLATES } from "../roomTemplates";
import { freeWallSpot } from "../wallSpace";

const picture = (over: Partial<PictureStructure> = {}): PictureStructure => ({ id: "p", kind: "picture", x: 2.5, y: 0, width: 0.8, bottomMeters: 1.2, heightMeters: 0.6, ...over });
const room = (over: Partial<RoomMapConfig> = {}): RoomMapConfig => ({ ...DEFAULT_ROOM_MAP, dimensions: { widthMeters: 5, depthMeters: 4, heightMeters: 2.5 }, ...over });

describe("freeWallSpot", () => {
  it("stays where it is asked for when nothing is there, and beside what is", () => {
    expect(freeWallSpot(room(), picture(), { x: 2.5, y: 0 })).toEqual({ x: 2.5, y: 0 });
    const spot = freeWallSpot(room({ structures: [picture()] }), picture(), { x: 2.5, y: 0 })!;
    expect(spot.y).toBe(0);
    expect(Math.abs(spot.x - 2.5)).toBeCloseTo(0.88);
  });

  it("counts what reaches its height: a tall piece, the screen and hung curtains, not a low sideboard", () => {
    const against = (variant: "bookshelf" | "sideboard") => room({ furniture: [{ id: "f", type: "storage", variant, x: 2, y: 0, width: 1, height: 0.35 }] });
    expect(freeWallSpot(against("sideboard"), picture(), { x: 2.5, y: 0 })!.x).toBe(2.5);
    expect(freeWallSpot(against("bookshelf"), picture(), { x: 2.5, y: 0 })!.x).not.toBe(2.5);
    const tv = room({ tvAnchor: { x: 1.9, y: 0.05, width: 1.2, height: 0.08, mountHeightMeters: 1.3 } });
    expect(Math.abs(freeWallSpot(tv, picture(), { x: 2.5, y: 0 })!.x - 2.5)).toBeGreaterThanOrEqual(1);
    const window_ = (curtains?: "open"): RoomStructure => ({ id: "w", kind: "window", x: 2.5, y: 0, width: 1.2, sillMeters: 0.9, heightMeters: 1.2, ...(curtains ? { curtains } : {}) });
    const beside = (s: RoomStructure) => Math.abs(freeWallSpot(room({ structures: [s] }), picture(), { x: 2.5, y: 0 })!.x - 2.5);
    expect(beside(window_("open"))).toBeGreaterThan(beside(window_()) + 0.25);
  });

  it("goes to the left wall when the TV wall is full, and finds none in a room full all round", () => {
    const wide = (id: string, x: number, y: number, width: number): RoomStructure => ({ id, kind: "window", x, y, width, sillMeters: 0.9, heightMeters: 1.2 });
    const top = wide("a", 2.5, 0, 4.5);
    expect(freeWallSpot(room({ structures: [top] }), picture(), { x: 2.5, y: 0 })).toEqual({ x: 0, y: 2 });
    const all = [top, wide("b", 0, 2, 3.5), wide("c", 5, 2, 3.5), wide("d", 2.5, 4, 4.5)];
    expect(freeWallSpot(room({ structures: all }), picture(), { x: 2.5, y: 0 })).toBeNull();
  });
});

describe("placePicture", () => {
  it("hangs one clear of the screen in every template, and on the longest wall of an empty room", () => {
    for (const { id, config } of ROOM_TEMPLATES) {
      const map = config();
      const hung = placePicture(map);
      expect(hung, id).toMatchObject({ kind: "picture", bottomMeters: 1.2 });
      const tv = map.tvAnchor;
      if (tv && hung.y === 0) expect(Math.abs(hung.x - tv.x - tv.width / 2), id).toBeGreaterThan(tv.width / 2 + hung.width / 2);
    }
    expect(placePicture(room({ tvAnchor: undefined }))).toMatchObject({ x: 2.5, y: 0 });
  });

  // Hung as near the screen as it fitted, it sat in the strip's glow with the wall beside it bare.
  it("hangs it in the middle of the free wall beside the screen, and not far off along a very long one", () => {
    const beside = (widthMeters: number, x: number) =>
      placePicture(room({ dimensions: { widthMeters, depthMeters: 4, heightMeters: 2.5 }, tvAnchor: { x, y: 0.05, width: 1.2, height: 0.08, mountHeightMeters: 1.3 } }));
    expect(beside(4, 0.8)).toMatchObject({ x: 3, y: 0 });
    const far = beside(12, 1);
    expect(far.x - far.width / 2 - 2.2).toBeGreaterThan(0.4);
    expect(far.x - far.width / 2 - 2.2).toBeLessThan(1);
  });
});

describe("a picture's row in ROOM_OBJECT_KINDS", () => {
  const ref = { kind: "picture", structureId: "p" } as const;

  // A copy a step down and right of its original is off its wall, and at a wall's end it landed on it.
  it("hangs each copy on free wall, from the last half metre of one too", () => {
    let config = room({ structures: [picture({ x: 4.6 })] });
    for (const id of ["p", "p"]) config = { ...config, ...ROOM_OBJECT_KINDS.picture.duplicate(config, { ...ref, structureId: id })!.patch };
    const hung = config.structures as PictureStructure[];
    expect(hung).toHaveLength(3);
    for (const [i, a] of hung.entries()) for (const b of hung.slice(i + 1)) expect(a.y !== b.y || Math.abs(a.x - b.x) >= 0.8, `${a.x},${a.y} ${b.x},${b.y}`).toBe(true);
    expect(new Set(hung.map((s) => s.id)).size).toBe(3);
  });

  it("keeps it on a wall however it is moved, and round a corner on the next", () => {
    const config = room({ structures: [picture()] });
    const at = (patch: Partial<RoomMapConfig> | null) => (patch?.structures as PictureStructure[])[0]!;
    expect(at(ROOM_OBJECT_KINDS.picture.moveTo(config, ref, 3, 0.7))).toMatchObject({ x: 3, y: 0 });
    expect(at(ROOM_OBJECT_KINDS.picture.moveTo(config, ref, 4.8, 2))).toMatchObject({ x: 5, y: 2 });
    expect(at(ROOM_OBJECT_KINDS.picture.nudge(config, ref, { x: -1, y: 0, coarse: false }))).toMatchObject({ x: 2.4, y: 0 });
    expect(ROOM_OBJECT_KINDS.picture.remove(config, ref)).toEqual({ structures: [] });
    expect(ROOM_OBJECT_KINDS.picture.exists(config, { ...ref, structureId: "other" })).toBe(false);
    expect(pictureObjectId("p")).toBe("picture-p");
  });
});
