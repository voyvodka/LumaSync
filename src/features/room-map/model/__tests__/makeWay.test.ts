import { describe, expect, it } from "vitest";

import { DEFAULT_ROOM_MAP, type DoorStructure, type PictureStructure, type RoomMapConfig, type RoomStructure, type WindowStructure } from "@/shared/contracts/roomMap";
import { resolveRoomStructures } from "@/shared/contracts/roomStructureResolver";

import { landCarried } from "../carryLanding";
import { landsBy } from "../flatRoom";
import { moveGroup } from "../groupMove";
import { openingAdded, openingEdited, widestMakingWay } from "../makeWay";
import { doorObjectId, pictureObjectId, windowObjectId } from "../objectId";
import { placeDoor, placeWindow } from "../placeExtras";
import { ROOM_OBJECT_KINDS } from "../roomObjectKinds";
import { reshaped, resizeRoom, resizeRoomFromSide, shiftedContents } from "../roomResize";
import { anchorWallItem } from "../roomStructures";
import { type WallPlace, wallSpot } from "../wallItems";
import { EVERY_ROOM } from "./fixtures/showroom";

const ctx = { hueAreaId: null };
const door = (over: Partial<DoorStructure> = {}): DoorStructure => ({ id: "d", kind: "door", x: 2.5, y: 4, width: 0.9, heightMeters: 2.05, hinge: "left", swing: "in", ...over });
const win = (over: Partial<WindowStructure> = {}): WindowStructure => ({ id: "w", kind: "window", x: 2.5, y: 4, width: 1.2, sillMeters: 0.9, heightMeters: 1.2, ...over });
const picture = (over: Partial<PictureStructure> = {}): PictureStructure => ({ id: "p", kind: "picture", x: 2.5, y: 0, width: 0.8, bottomMeters: 1.2, heightMeters: 0.6, ...over });
const room = (structures: RoomStructure[], over: Partial<RoomMapConfig> = {}): RoomMapConfig => ({ ...DEFAULT_ROOM_MAP, dimensions: { widthMeters: 5, depthMeters: 4, heightMeters: 2.5 }, structures, ...over });
/** The other three walls taken from end to end. */
const FULL = [win({ id: "left", x: 0, y: 2, width: 4 }), win({ id: "right", x: 5, y: 2, width: 4 }), win({ id: "back", x: 2.5, y: 4, width: 5 })];

type Patch = Partial<RoomMapConfig> | null;
const of = (patch: Patch, id: string) => {
  const { x, y } = patch!.structures!.find((s) => s.id === id) as PictureStructure;
  return [x, y].map((v) => Math.round(v * 1000) / 1000);
};
const put = (map: RoomMapConfig, id: string, x: number, y: number) => landCarried(map, id, x, y, 0, ctx);

describe("a door put where a picture hangs", () => {
  it("goes there, and the picture to the nearest free place along the same wall", () => {
    const map = room([door(), picture()]);
    const left = put(map, doorObjectId("d"), 2.3, 0.1);
    expect([of(left, "d"), of(left, "p")]).toEqual([[2.3, 0], [3.23, 0]]);
    const right = put(map, doorObjectId("d"), 2.7, 0.1);
    expect([of(right, "d"), of(right, "p")]).toEqual([[2.7, 0], [1.77, 0]]);
  });

  it("leaves the picture where it hangs once it is past, its casing beside it", () => {
    const map = room([door(), picture()]);
    for (const x of [1, 1.6, 3.4, 4.2]) expect(put(map, doorObjectId("d"), x, 0.1)!.structures![1], `${x}`).toBe(map.structures![1]);
  });

  it("sends it to another wall where its own has no room, as high as it hung", () => {
    const map = room([win({ id: "a", x: 0.95, y: 0, width: 1.9 }), win({ id: "b", x: 4.1, y: 0, width: 1.8 }), door(), picture()]);
    const next = put(map, doorObjectId("d"), 2.5, 0.1);
    expect([of(next, "d"), of(next, "p")]).toEqual([[2.5, 0], [0, 2]]);
    expect(next!.structures![3]).toMatchObject({ bottomMeters: 1.2, heightMeters: 0.6, width: 0.8 });
  });

  it("keeps the picture clear of what stands or hangs along the wall: a wardrobe, the screen, a strip", () => {
    const wardrobe = { id: "f", type: "storage" as const, variant: "wardrobe" as const, x: 3, y: 0, width: 1, height: 0.6 };
    expect(of(put(room([door(), picture()], { furniture: [wardrobe] }), doorObjectId("d"), 2.4, 0.1), "p")).toEqual([1.47, 0]);
    const tv = { x: 3, y: 0.05, width: 1.2, height: 0.08, mountHeightMeters: 1.4 };
    expect(of(put(room([door(), picture()], { tvAnchor: tv }), doorObjectId("d"), 2.4, 0.1), "p")).toEqual([1.47, 0]);
    const strip = { stripId: "s", startX: 3, startY: 0.02, endX: 4.5, endY: 0.02, mountHeightMeters: 1.5, ledCount: 60 };
    expect(of(put(room([door(), picture()], { usbStrips: [strip] }), doorObjectId("d"), 2.4, 0.1), "p")).toEqual([1.47, 0]);
    // Over its head it takes no room.
    expect(of(put(room([door(), picture()], { usbStrips: [{ ...strip, mountHeightMeters: 2.2 }] }), doorObjectId("d"), 2.4, 0.1), "p")).toEqual([3.33, 0]);
  });

  it("moves each of two pictures, and neither onto the other", () => {
    const next = put(room([door({ width: 1.6 }), picture({ x: 2 }), picture({ id: "q", x: 3 })]), doorObjectId("d"), 2.5, 0.1);
    const [d, p, q] = ["d", "p", "q"].map((id) => of(next, id)[0]!);
    expect(d).toBe(2.5);
    for (const x of [p!, q!]) expect(Math.abs(x - 2.5)).toBeGreaterThanOrEqual(1.2);
    expect(Math.abs(p! - q!)).toBeGreaterThanOrEqual(0.8);
  });

  it("keeps what a newer build stored in the picture and beside it", () => {
    const skylight = { id: "s", kind: "skylight", x: 1, y: 1 } as unknown as RoomStructure;
    const next = put(room([skylight, door(), { ...picture(), glass: "matte" } as RoomStructure]), doorObjectId("d"), 2.3, 0.1);
    expect(next!.structures).toEqual([skylight, door({ x: 2.3, y: 0 }), { ...picture({ x: 3.23 }), glass: "matte" }]);
  });
});

describe("a picture stored higher than the walls stand", () => {
  // Hung in a room 3.5 m high that was then typed lower: drawn from 1.41 to 2.01 m.
  const low = { dimensions: { widthMeters: 5, depthMeters: 4, heightMeters: 2.4 } };
  const high = picture({ bottomMeters: 2.2 });

  it("makes way for a door or a window that reaches it where it is drawn, as high as it was hung", () => {
    const next = put(room([door(), high], low), doorObjectId("d"), 2.3, 0.1);
    expect([of(next, "d"), of(next, "p")]).toEqual([[2.3, 0], [3.23, 0]]);
    expect(next!.structures![1]).toMatchObject({ bottomMeters: 2.2, heightMeters: 0.6 });
    expect(of(put(room([win({ sillMeters: 0.6, heightMeters: 1 }), high], low), windowObjectId("w"), 2.4, 0.1), "p")).toEqual([3.48, 0]);
    // Wholly under it.
    expect(of(put(room([win({ sillMeters: 0.3, heightMeters: 1 }), high], low), windowObjectId("w"), 2.4, 0.1), "p")).toEqual([2.5, 0]);
  });

  it("goes clear of what is as high as it is drawn, and takes that wall itself", () => {
    const shelf = win({ id: "a", x: 3.6, y: 0, width: 1, sillMeters: 1, heightMeters: 0.6 });
    expect(of(put(room([door(), high, shelf], low), doorObjectId("d"), 2.3, 0.1), "p")).toEqual([1.37, 0]);
    const other = picture({ id: "q", x: 3.6, bottomMeters: 1.4 });
    expect(of(put(room([door(), other, high], low), doorObjectId("d"), 2.3, 0.1), "p")[0]).toBe(1.37);
    expect(of(put(room([door(), picture({ bottomMeters: 1.4 }), { ...high, id: "q", x: 3.6 }], low), doorObjectId("d"), 2.3, 0.1), "p")[0]).toBe(1.37);
  });

  it("goes to another place as the room is typed lower and it would come down into the doorway", () => {
    const tall = room([door({ x: 2.3, y: 0 }), high], { dimensions: { widthMeters: 5, depthMeters: 4, heightMeters: 3.5 } });
    expect(of(put(tall, doorObjectId("d"), 2.4, 0.1), "p")).toEqual([2.5, 0]);
    expect(resizeRoom(tall, low.dimensions, 100).structures![1]).toMatchObject({ x: 3.23, y: 0, bottomMeters: 2.2 });
    expect(resizeRoom(tall, { ...low.dimensions, heightMeters: 3.4 }, 100).structures![1]).toMatchObject({ x: 2.5, y: 0 });
  });
});

describe("a window put where a picture hangs", () => {
  it("disturbs nothing wholly over or under it, however near", () => {
    const map = (sillMeters: number, heightMeters: number) => room([win({ sillMeters, heightMeters }), picture()]);
    for (const [sill, tall] of [[1.8, 0.4], [0.2, 1]] as const) {
      const next = put(map(sill, tall), windowObjectId("w"), 2.5, 0.1);
      expect([of(next, "w"), of(next, "p")]).toEqual([[2.5, 0], [2.5, 0]]);
    }
    expect(of(put(map(1.75, 0.4), windowObjectId("w"), 2.4, 0.1), "p")).toEqual([3.48, 0]);
  });

  it("counts its curtains, which hang to the floor", () => {
    const low = win({ sillMeters: 1.9, heightMeters: 0.4, curtains: "open" });
    expect(of(put(room([low, picture()]), windowObjectId("w"), 2.4, 0.1), "p")).toEqual([3.8, 0]);
  });
});

describe("where no wall has room for the picture", () => {
  it("the door stops beside it, or as far on as the picture can be pushed", () => {
    const map = room([win({ id: "a", x: 0.25, y: 0, width: 0.5 }), win({ id: "b", x: 4, y: 0, width: 2 }), door({ x: 1.05, y: 0 }), picture(), ...FULL]);
    const to = (x: number) => {
      const next = put(map, doorObjectId("d"), x, 0.1);
      return [of(next, "d")[0], of(next, "p")[0]];
    };
    expect(to(1.5)).toEqual([1.5, 2.5]);
    expect(to(1.7)).toEqual([1.59, 2.5]);
    expect(to(1.85)).toEqual([1.91, 0.98]);
    expect(to(2.3)).toEqual([2.3, 1.37]);
  });

  it("the door goes back where the wall has no place beside it either, as with another opening", () => {
    const map = room([win({ id: "a", x: 0.8, y: 0, width: 1.6 }), win({ id: "b", x: 4.2, y: 0, width: 1.6 }), picture({ width: 1 }), door({ x: 5, y: 3.55 }), win({ id: "left", x: 0, y: 2, width: 4 }), win({ id: "right", x: 5, y: 1.5, width: 3 }), win({ id: "back", x: 2.5, y: 4, width: 5 })]);
    const next = put(map, doorObjectId("d"), 2.5, 0.1);
    expect([of(next, "d"), of(next, "p")]).toEqual([[5, 3.55], [2.5, 0]]);
  });

  it("holds for a locked picture, which nothing moves by itself", () => {
    const next = put(room([door(), picture({ locked: true })]), doorObjectId("d"), 2.3, 0.1);
    expect([of(next, "d"), of(next, "p")]).toEqual([[1.57, 0], [2.5, 0]]);
  });
});

describe("on the way", () => {
  const map = room([door(), picture()]);
  const walk = (at: RoomMapConfig, xs: readonly number[]) => {
    const seen: WallPlace[] = [];
    for (const x of xs) seen.push(wallSpot(at, door(), x, 0.05, undefined, seen[seen.length - 1]?.aside)!);
    return seen.map((on) => on.aside.get("p")?.x ?? null);
  };

  it("shows the picture where it will go, and back once the door is past", () => {
    const xs = Array.from({ length: 31 }, (_, i) => 1 + i / 10);
    const seen = walk(map, xs);
    expect([seen[0], seen[seen.length - 1]]).toEqual([null, null]);
    expect(seen.filter((x) => x !== null).length).toBeGreaterThan(15);
    expect(resolveRoomStructures(map)[1]).toEqual(picture());
  });

  it("keeps the side it chose while the hand trembles over its middle", () => {
    const seen = walk(map, [2.2, 2.45, 2.51, 2.49, 2.52, 2.48]);
    for (const x of seen) expect(x).toBeGreaterThan(2.5);
    const back = walk(map, [2.8, 2.55, 2.49, 2.51, 2.48]);
    for (const x of back) expect(x).toBeLessThan(2.5);
  });

  it("does not go back and forth where the room beside it runs out", () => {
    // To the right of the door there is room for it up to 3.05.
    const tight = room([win({ id: "a", x: 4.95, y: 0, width: 0.1 }), door(), picture({ x: 3.6 })]);
    const seen = walk(tight, [3.4, 3.47, 3.5, 3.52, 3.5, 3.52, 3.5]);
    expect(seen[0]).toBeGreaterThan(3.6);
    const sides = seen.map((x) => x! > 3.6);
    expect(sides.filter((side, i) => i > 0 && side !== sides[i - 1])).toHaveLength(1);
  });

  it("starts and ends without a jump the eye would see", () => {
    let kept: WallPlace["aside"] | undefined;
    let was = 2.5;
    for (let x = 3.6; x >= 2.75; x -= 0.01) {
      const on = wallSpot(map, door(), x, 0.05, undefined, kept)!;
      kept = on.aside;
      const now = kept.get("p")?.x ?? 2.5;
      expect(Math.abs(now - was), `${x}`).toBeLessThan(0.05);
      was = now;
    }
    for (let x = 2.75; x <= 3.6; x += 0.01) {
      const on = wallSpot(map, door(), x, 0.05, undefined, kept)!;
      kept = on.aside;
      const now = kept.get("p")?.x ?? 2.5;
      expect(Math.abs(now - was), `${x}`).toBeLessThan(0.021);
      was = now;
    }
    expect(was).toBe(2.5);
  });

  it("lands as it was shown, in 3D and in the flat picture alike", () => {
    let kept: WallPlace["aside"] | undefined;
    for (const x of [2.3, 2.45, 2.55]) {
      const on = wallSpot(map, door(), x, 0.05, undefined, kept)!;
      kept = on.aside;
      expect(of(landCarried(map, doorObjectId("d"), x, 0.05, 0, ctx, undefined, kept), "p")).toEqual([kept.get("p")!.x, 0]);
    }
    expect(kept!.get("p")!.x).toBe(3.48);
    const by = landsBy(map, doorObjectId("d"), { dx: 0.05, dy: -3.95 }, [], { x: 2.5, y: 4 }, kept);
    expect(by.aside!.get("p")).toEqual({ x: 3.48, y: 0 });
  });
});

describe("a door stepped by the arrows onto a picture", () => {
  const right = { x: 1, y: 0, coarse: false } as const;
  const ref = { kind: "door", structureId: "d" } as const;

  it("pushes it along, and held on past it leaves it where the key found it", () => {
    const began = room([door({ x: 1.5, y: 0 }), picture()]);
    let map = began;
    const seen: number[] = [];
    for (let i = 0; i < 20; i++) {
      map = { ...map, ...ROOM_OBJECT_KINDS.door.nudge(map, ref, right, ctx, began) };
      seen.push(of(map, "p")[0]!);
    }
    expect(of(map, "d")).toEqual([3.5, 0]);
    expect(Math.max(...seen)).toBeGreaterThan(3);
    expect(Math.min(...seen)).toBeLessThan(2);
    expect(map.structures![1]).toEqual(picture());
  });

  it("goes round a corner onto one", () => {
    const map = room([door({ x: 4.55, y: 0 }), picture({ x: 5, y: 0.6 })]);
    const next = ROOM_OBJECT_KINDS.door.nudge(map, ref, { x: 0, y: 1, coarse: false }, ctx);
    expect([of(next, "d"), of(next, "p")]).toEqual([[5, 0.45], [5, 1.38]]);
  });
});

describe("numbers typed", () => {
  it("a door made wider sends the picture it reaches aside, and as far as there is room", () => {
    const one = door({ x: 1.4, y: 0 });
    const next = openingEdited(room([one, picture()]), one, { x: 1.4, y: 0, width: 2 });
    expect(of(next, "p")).toEqual([2.88, 0]);
    const full = room([win({ id: "b", x: 4, y: 0, width: 2 }), one, picture(), ...FULL]);
    // From the corner to the picture, its casing beside it.
    expect(widestMakingWay(full, one)).toBe(2.05);
    const most = openingEdited(full, one, { x: 1.4, y: 0, width: 2.8 });
    expect(most!.structures![1]).toMatchObject({ width: 2.05, x: 1.02 });
    expect(widestMakingWay(room([one, picture()]), one)).toBe(5);
  });

  it("a window made taller or put higher does as well, and with no room anywhere stops at the picture", () => {
    const low = win({ x: 2.4, y: 0, sillMeters: 0.2, heightMeters: 0.8 });
    expect(of(openingEdited(room([low, picture()]), low, { heightMeters: 1.5 }), "p")).toEqual([3.48, 0]);
    expect(of(openingEdited(room([low, picture()]), low, { sillMeters: 0.9 }), "p")).toEqual([3.48, 0]);
    const wide = { ...low, x: 2.5, width: 4.6 };
    const full = room([wide, picture(), ...FULL]);
    expect(openingEdited(full, wide, { heightMeters: 1.5 })!.structures![0]).toMatchObject({ sillMeters: 0.2, heightMeters: 1 });
    expect(openingEdited(full, wide, { sillMeters: 0.9 })!.structures![0]).toMatchObject({ sillMeters: 0.4, heightMeters: 0.8 });
  });

  it("curtains hung over it send it aside, and are hung all the same where it has nowhere to go", () => {
    const beside = win({ x: 1.4, y: 0 });
    expect(of(openingEdited(room([beside, picture()]), beside, { curtains: "closed" }), "p")).toEqual([2.8, 0]);
    const wide = win({ x: 2.5, y: 0, width: 4.6, sillMeters: 1.8, heightMeters: 0.4 });
    const next = openingEdited(room([wide, picture(), ...FULL]), wide, { curtains: "open" });
    expect(next!.structures!.slice(0, 2)).toEqual([{ ...wide, curtains: "open" }, picture()]);
  });
});

describe("a saved room with a picture in a doorway", () => {
  const there = door({ x: 2.5, y: 0 });
  const map = room([there, picture()]);

  it("stays as it is through every edit that moves neither", () => {
    for (const patch of [{ locked: true }, { label: "Hall" }, { hinge: "right" as const, swing: "out" as const }]) {
      expect(of(openingEdited(map, there, patch), "p")).toEqual([2.5, 0]);
    }
    expect(resizeRoom(map, { widthMeters: 5, depthMeters: 4.5, heightMeters: 2.5 }, 100).structures![1]).toMatchObject({ x: 2.5, y: 0 });
  });

  it("stays as it is through a size or curtains given to what it hangs over", () => {
    for (const patch of [{ heightMeters: 2.1 }, { x: 2.5, y: 0, width: 0.91 }, { x: 2.5, y: 0, width: 1.6 }]) {
      const next = openingEdited(map, there, patch)!;
      expect(next.structures, JSON.stringify(patch)).toEqual([{ ...there, ...patch }, picture()]);
    }
    const over = win({ y: 0 });
    for (const patch of [{ curtains: "open" as const }, { heightMeters: 1.4 }, { sillMeters: 1 }, { x: 2.5, y: 0, width: 1.5 }]) {
      expect(openingEdited(room([over, picture()]), over, patch)!.structures, JSON.stringify(patch)).toEqual([{ ...over, ...patch }, picture()]);
    }
    // Under its casing alone.
    const beside = door({ x: 1.68, y: 0 });
    expect(of(openingEdited(room([beside, picture()]), beside, { heightMeters: 2.1 }), "p")).toEqual([2.5, 0]);
  });

  it("stays, and another the size comes to reach goes, clear of it", () => {
    const next = openingEdited(room([there, picture(), picture({ id: "q", x: 3.6, width: 0.6 })]), there, { x: 2.5, y: 0, width: 1.8 });
    expect(of(next, "p")).toEqual([2.5, 0]);
    expect(of(next, "q")).toEqual([3.78, 0]);
    const full = room([there, picture({ locked: true }), picture({ id: "q", x: 3.6, width: 0.6, locked: true })]);
    // As far as the one it does not hang over yet lets it.
    expect(widestMakingWay(full, there)).toBeLessThan(3.6);
    const most = openingEdited(full, there, { x: 2.5, y: 0, width: 4.9 })!.structures![0] as DoorStructure;
    expect(most.x + most.width / 2).toBeLessThanOrEqual(3.3);
  });

  it("stays as it is where the door is put back down on its own place, or has to go back there", () => {
    expect(put(map, doorObjectId("d"), 2.5, 0.05)!.structures).toEqual(map.structures);
    const full = room([there, picture(), ...FULL]);
    expect(put(full, doorObjectId("d"), 0.1, 2)!.structures).toEqual(full.structures);
  });

  it("stays as it is under an arrow that has the door against the wall's end", () => {
    const end = room([door({ x: 4.55, y: 0 }), picture({ x: 4.3 })]);
    const step = (x: -1 | 1) => ROOM_OBJECT_KINDS.door.nudge(end, { kind: "door", structureId: "d" }, { x, y: 0, coarse: false }, ctx);
    expect(step(1).structures).toEqual(end.structures);
    expect(of(step(-1), "p")[0]).toBeLessThan(3.6);
  });

  it("is put right as the door is moved, and the picture goes where the hand takes it", () => {
    expect(of(put(map, doorObjectId("d"), 2.45, 0.05), "p")).toEqual([3.38, 0]);
    expect(of(put(map, pictureObjectId("p"), 2.6, 0.05), "p")).toEqual([2.6, 0]);
  });
});

describe("a new one and a copy", () => {
  const along = (variant: "wardrobe" | "sideboard") =>
    ([["a", 0, 0, 5, 0.6], ["b", 0, 3.4, 5, 0.6], ["c", 0, 0.6, 0.6, 2.8], ["d", 4.4, 0.6, 0.6, 2.8]] as const).map(([id, x, y, width, height]) => ({ id, type: "storage" as const, variant, x, y, width, height }));

  it("sends the picture aside where it is set in over one", () => {
    // A door is walked through, so no wall is free for one; a picture hangs over a sideboard.
    const map = room([picture()], { furniture: along("sideboard") });
    const placed = placeDoor(map)!;
    expect(placed).toMatchObject({ x: 2.5, y: 0 });
    const next = openingAdded(map, { ...placed, id: "new" } as DoorStructure);
    expect([of(next, "p"), of(next, "new")]).toEqual([[3.41, 0], [2.5, 0]]);
  });

  it("is set in beside one that has nowhere to go", () => {
    const map = room([picture()], { furniture: along("wardrobe") });
    for (const placed of [placeDoor(map)!, placeWindow(map)!]) {
      const next = openingAdded(map, { ...placed, id: "new" } as DoorStructure);
      expect(of(next, "p")).toEqual([2.5, 0]);
      const on = anchorWallItem(next.structures![1] as DoorStructure, map)!;
      expect(on.edge !== 0 || Math.abs(on.centre - 2.5) >= (on.width + 0.8) / 2).toBe(true);
    }
  });

  it("a copy goes to free wall, and where there is none makes way as the original would", () => {
    const own = door({ x: 1, y: 0 });
    const free = ROOM_OBJECT_KINDS.door.duplicate(room([own, picture()]), { kind: "door", structureId: "d" })!;
    expect(of(free.patch, "p")).toEqual([2.5, 0]);
    const map = room([own, picture(), ...FULL], { furniture: along("sideboard") });
    const next = ROOM_OBJECT_KINDS.door.duplicate(map, { kind: "door", structureId: "d" })!.patch.structures!;
    const [copy, p] = [next[next.length - 1] as DoorStructure, next[1] as PictureStructure];
    expect(copy.y).toBe(0);
    expect(Math.abs(copy.x - p.x)).toBeGreaterThanOrEqual(0.85);
  });
});

describe("a wall pulled in", () => {
  it("sends the picture to another wall where the door takes the last of its own", () => {
    const from = room([door({ x: 1, y: 0 }), picture({ x: 2.5 })]);
    const pulled = resizeRoomFromSide(from.dimensions, undefined, "right", -3.6)!;
    const next = shiftedContents(from, 0, 0, pulled, 100);
    expect(next.structures![0]).toMatchObject({ y: 0, width: 0.9 });
    expect(next.structures![1]).toMatchObject({ x: 0, y: 2 });
    const typed = resizeRoom(from, { ...from.dimensions, widthMeters: 1.4 }, 100);
    expect(typed.structures![1]).toMatchObject({ x: 0, y: 2 });
  });

  it("and one of another outline too", () => {
    const from = room([door({ x: 3.6, y: 0 }), picture({ x: 5, y: 1 })]);
    const cut = [{ x: 0, y: 0 }, { x: 3.2, y: 0 }, { x: 3.2, y: 2 }, { x: 5, y: 2 }, { x: 5, y: 4 }, { x: 0, y: 4 }];
    const next = { ...from, ...reshaped(from, cut) };
    const [d, p] = next.structures!.map((s) => anchorWallItem(s as DoorStructure, next)!);
    expect(d!.edge !== p!.edge || Math.abs(d!.centre - p!.centre) >= 0.85).toBe(true);
  });

  it("leaves it over the door where no wall has room, as before", () => {
    const from = room([door({ x: 1, y: 0 }), picture({ x: 2.5 }), win({ id: "left", x: 0, y: 2, width: 4 }), win({ id: "right", x: 5, y: 2, width: 4 })]);
    const pulled = resizeRoomFromSide(from.dimensions, undefined, "right", -3.6)!;
    const back = win({ id: "back", x: 2.5, y: 4, width: 5 });
    const next = shiftedContents({ ...from, structures: [...from.structures!, back] }, 0, 0, pulled, 100);
    expect(next.structures![1]).toMatchObject({ y: 0 });
  });
});

describe("what a door leaves alone", () => {
  it("the screen, a strip and a Hue light stay, and the door goes where it is taken", () => {
    const map = room([door()], {
      tvAnchor: { x: 1.9, y: 0.05, width: 1.2, height: 0.08, mountHeightMeters: 1.4 },
      usbStrips: [{ stripId: "s", startX: 1, startY: 0.02, endX: 4, endY: 0.02, mountHeightMeters: 1.5, ledCount: 60 }],
      hueChannels: [{ channelIndex: 0, x: 0, y: 1, z: 0 }],
    });
    const next = put(map, doorObjectId("d"), 2.5, 0.1);
    expect(Object.keys(next!)).toEqual(["structures"]);
    expect(of(next, "d")).toEqual([2.5, 0]);
  });

  it("a picture picked with other things goes with them, and a door among them stays", () => {
    const map = room([door({ y: 0, x: 1 }), picture({ x: 4 })]);
    const next = moveGroup(map, new Set([doorObjectId("d"), pictureObjectId("p")]), null, -1, 0);
    expect([of(next, "d"), of(next, "p")]).toEqual([[1, 0], [3, 0]]);
  });
});

describe("in every template", () => {
  it("a door along any wall never ends under a picture", () => {
    for (const { id, config } of EVERY_ROOM) {
      const base = config();
      const { widthMeters: w, depthMeters: d } = base.dimensions;
      const map = { ...base, structures: [...(base.structures ?? []), door({ id: "new", x: w / 2, y: d }), picture({ id: "extra", x: w / 2, y: 0 })] };
      for (const [x, y] of [[w / 2, 0], [w / 3, 0], [0, d / 2], [w, d / 2], [w / 2 + 0.4, 0]] as const) {
        const next = { ...map, ...put(map, doorObjectId("new"), x, y) };
        const on = anchorWallItem(next.structures!.find((s) => s.id === "new") as DoorStructure, next)!;
        for (const s of resolveRoomStructures(next)) {
          if (s.kind !== "picture") continue;
          const hung = anchorWallItem(s, next)!;
          expect(hung.edge !== on.edge || Math.abs(hung.centre - on.centre) >= (hung.width + on.width) / 2 + 0.04, `${id} ${x},${y} ${s.id}`).toBe(true);
        }
      }
    }
  });
});
