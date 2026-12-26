import { describe, expect, it } from "vitest";

import { DEFAULT_ROOM_MAP, type DoorStructure, type NicheStructure, type RoomMapConfig, type RoomStructure, type WindowStructure } from "@/shared/contracts/roomMap";

import { landCarried } from "../carryLanding";
import { landsBy } from "../flatRoom";
import { doorObjectId, windowObjectId } from "../objectId";
import { widenedOpening, widestOpening } from "../openings";
import { placeDoor, placeWindow } from "../placeExtras";
import { ROOM_OBJECT_KINDS } from "../roomObjectKinds";
import { anchorWallItem } from "../roomStructures";
import { gripOn, nudgeWallItem, wallSpot } from "../wallItems";

const win = (over: Partial<WindowStructure> = {}): WindowStructure => ({ id: "w", kind: "window", x: 2.5, y: 0, width: 1.2, sillMeters: 0.9, heightMeters: 1.2, ...over });
const room = (structures: RoomStructure[], over: Partial<RoomMapConfig> = {}): RoomMapConfig => ({ ...DEFAULT_ROOM_MAP, dimensions: { widthMeters: 5, depthMeters: 4, heightMeters: 2.5 }, structures, ...over });
const door = (x: number, y: number): DoorStructure => ({ id: "d", kind: "door", x, y, width: 0.9, heightMeters: 2.05, hinge: "left", swing: "in" });
const niche = (x: number, y: number): NicheStructure => ({ id: "n", kind: "niche", x, y, width: 0.6, bottomMeters: 1, heightMeters: 0.8, depth: 0.2 });
/** The cut is at the lower right: its corner in the room is at 3, 2.4. */
const L = { footprint: [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 2.4 }, { x: 3, y: 2.4 }, { x: 3, y: 4 }, { x: 0, y: 4 }] };
const at = (patch: Partial<RoomMapConfig> | null, id = "w") => {
  const { x, y } = (patch!.structures as WindowStructure[]).find((s) => s.id === id)!;
  return [x, y];
};
const ctx = { hueAreaId: null };
const step = (x: -1 | 0 | 1, y: -1 | 0 | 1, coarse = false) => ({ x, y, coarse });
const ref = { kind: "window", structureId: "w" } as const;

describe("a window taken along the walls", () => {
  it("lands on the wall nearest the hand, of any wall of a shaped room", () => {
    const one = win();
    for (const [to, lands] of [[[1, 0.4], [1, 0]], [[0.3, 2], [0, 2]], [[4.8, 1.2], [5, 1.2]], [[1.2, 3.9], [1.2, 4]], [[4, 2.2], [4, 2.4]], [[2.8, 3.2], [3, 3.2]]] as const) {
      expect(at(landCarried(room([one], L), windowObjectId("w"), to[0], to[1], 90, ctx))).toEqual(lands);
    }
  });

  it("stops at the edge of the next window, a door or a niche, whatever their heights, and at the wall's own end", () => {
    const others: Record<string, RoomStructure & { width: number }> = { window: win({ id: "o", x: 4, sillMeters: 2, heightMeters: 0.3 }), door: door(4, 0), niche: niche(4, 0) };
    for (const [kind, other] of Object.entries(others)) {
      const [x] = at(landCarried(room([win({ x: 1 }), other]), windowObjectId("w"), 3.6, 0.1, 0, ctx));
      expect(x, kind).toBeCloseTo(4 - other.width / 2 - 0.1 - 0.6);
    }
    expect(at(landCarried(room([win()]), windowObjectId("w"), 4.9, 0.02, 0, ctx))).toEqual([4.4, 0]);
    // A picture there makes way (`makeWay.test.ts`).
    const picture: RoomStructure = { id: "p", kind: "picture", x: 4, y: 0, width: 0.8, bottomMeters: 1.2, heightMeters: 0.6 };
    expect(at(landCarried(room([win(), picture]), windowObjectId("w"), 4, 0.1, 0, ctx))).toEqual([4, 0]);
  });

  it("goes back where the wall has no stretch as wide as it is", () => {
    const full = room([win({ x: 1 }), win({ id: "a", x: 0, y: 1, width: 1.2 }), win({ id: "b", x: 0, y: 3, width: 1.2 })]);
    expect(at(landCarried(full, windowObjectId("w"), 0.1, 2.2, 0, ctx))).toEqual([1, 0]);
    // Wider than the short wall of an L.
    expect(at(landCarried(room([win({ width: 2.2 })], L), windowObjectId("w"), 4, 2.3, 0, ctx))).toEqual([2.5, 0]);
  });

  it("is shown on the way where it lands, in 3D and in the flat picture alike", () => {
    const map = room([win({ x: 1 }), door(4, 0)]);
    for (const [x, y] of [[3.6, 0.2], [0.1, 2], [4.9, 3]] as const) {
      const on = wallSpot(map, win({ x: 1 }), x, y)!;
      const [lx, ly] = at(landCarried(map, windowObjectId("w"), x, y, 0, ctx));
      expect(on.alongX ? [on.centre, on.at] : [on.at, on.centre]).toEqual([expect.closeTo(lx!), expect.closeTo(ly!)]);
      expect(landsBy(map, windowObjectId("w"), { dx: x - 1, dy: y }, [])).toMatchObject({ dx: expect.closeTo(lx! - 1), dy: expect.closeTo(ly!) });
    }
    // From the TV wall onto the left one it faces the room from there.
    expect((landsBy(map, windowObjectId("w"), { dx: -1, dy: 2 }, []).turn! + 360) % 360).toBe(270);
  });

  // Its middle, still as far from the hand as it was gripped, was nearer the wall it came from.
  it("goes to the wall under the hand, wherever along it was gripped", () => {
    const wide = win({ width: 2.4 });
    const taken = (item: WindowStructure, from: readonly [number, number], to: readonly [number, number], over: Partial<RoomMapConfig> = {}) => {
      const map = room([item], over);
      const hand = { x: from[0], y: from[1] };
      const on = wallSpot(map, item, to[0], to[1], gripOn(anchorWallItem(item, map)!, hand))!;
      const by = landsBy(map, windowObjectId("w"), { dx: to[0] - from[0], dy: to[1] - from[1] }, [], hand);
      const spot = on.alongX ? [on.centre, on.at] : [on.at, on.centre];
      expect([item.x + by.dx, item.y + by.dy]).toEqual(spot.map((v) => expect.closeTo(v!)));
      return spot;
    };
    expect(taken(wide, [1.4, -0.05], [-0.03, 0.8])).toEqual([0, 1.2]);
    expect(taken(win(), [1.95, -0.05], [-0.03, 0.4])).toEqual([0, 0.6]);
    // Along a wall the end that was gripped stays under the hand, as seen from the room.
    expect(taken(win(), [1.95, 0], [2.95, 0.3])).toEqual([expect.closeTo(3.5), 0]);
    expect(taken(win(), [1.95, 0], [0.1, 3])).toEqual([0, expect.closeTo(2.45)]);
    expect(taken(win(), [1.95, 0], [4.9, 2])).toEqual([5, expect.closeTo(2.55)]);
    expect(taken(win(), [1.95, 0], [2, 3.9])).toEqual([expect.closeTo(1.45), 4]);
    // Gripped a little into the room by a corner, it does not jump to the next wall at the first step.
    expect(taken(win({ x: 0.6 }), [0.1, 0.25], [0.15, 0.25])).toEqual([expect.closeTo(0.65), 0]);
  });

  it("goes nowhere while it is locked", () => {
    expect(landCarried(room([win({ locked: true })]), windowObjectId("w"), 1, 0, 0, ctx)).toBeNull();
  });
});

describe("a window stepped by the arrows", () => {
  it("goes along its wall, and no further than its end or its neighbour", () => {
    const map = room([win(), door(4.4, 0)]);
    expect(at(ROOM_OBJECT_KINDS.window.nudge(map, ref, step(1, 0)))).toEqual([2.6, 0]);
    expect(at(ROOM_OBJECT_KINDS.window.nudge(map, ref, step(1, 0, true)))).toEqual([3.25, 0]);
    expect(at(ROOM_OBJECT_KINDS.window.nudge(map, ref, step(-1, 0, true)))).toEqual([1.5, 0]);
    expect(ROOM_OBJECT_KINDS.window.nudge(map, ref, step(0, 1))).toEqual({});
  });

  it("goes round every corner of the room and back, by the arrow along the next wall", () => {
    const walk = (dirs: string) => {
      let map = room([win()], L);
      for (const d of dirs) {
        const [x, y] = { r: [1, 0], l: [-1, 0], d: [0, 1], u: [0, -1] }[d] as [number, number];
        map = { ...map, ...nudgeWallItem(map, map.structures![0] as WindowStructure, x, y) };
      }
      return at(map);
    };
    const [r, l, d, u] = ["r", "l", "d", "u"].map((k) => k.repeat(30));
    expect(walk(r!)).toEqual([4.4, 0]);
    expect(walk(`${r}d`)).toEqual([5, 0.6]);
    expect(walk(`${r}${d}`)).toEqual([5, 1.8]);
    expect(walk(`${r}${d}${l}`)).toEqual([3.6, 2.4]);
    // Round the corner that stands out into the room.
    expect(walk(`${r}${d}${l}d`)).toEqual([3, 3]);
    expect(walk(`${r}${d}${l}${d}${l}${u}`)).toEqual([0, 0.6]);
    expect(walk(`${r}${d}${u}l`)).toEqual([4.4, 0]);
  });
});

describe("a window made wider", () => {
  it("grows about its middle as far as its neighbours and the wall's ends let it", () => {
    const map = room([win({ x: 1 }), door(4, 0)]);
    expect(widenedOpening(map, win({ x: 1 }), 1.6)).toEqual({ x: 1, y: 0, width: 1.6 });
    expect(widestOpening(map, win({ x: 1 }))).toBe(3.45);
    expect(widenedOpening(map, win({ x: 1 }), 3)).toEqual({ x: 1.5, y: 0, width: 3 });
    expect(widenedOpening(map, win({ x: 1 }), 0.5)).toEqual({ x: 1, y: 0, width: 0.5 });
    expect(widestOpening(room([win()]), win())).toBe(5);
  });

  it("leaves one an older room has over another as wide as it is", () => {
    const map = room([win(), door(2.6, 0)]);
    expect(widestOpening(map, win())).toBe(1.2);
    expect(widenedOpening(map, win(), 1)).toEqual({ x: 2.5, y: 0, width: 1 });
  });
});

describe("a new window", () => {
  it("is set in the middle of the left wall, else in the next one round, clear of what reaches its height", () => {
    expect(placeWindow(room([]))).toEqual({ kind: "window", x: 0, y: 2, width: 1.2, sillMeters: 0.9, heightMeters: 1.3 });
    const wardrobe = { id: "f", type: "storage" as const, variant: "wardrobe" as const, x: 0, y: 1.4, width: 0.6, height: 1.2 };
    const beside = placeWindow(room([], { furniture: [wardrobe] }))!;
    expect(beside.x).toBe(0);
    expect(Math.abs(beside.y - 2)).toBeGreaterThanOrEqual(1.2);
    expect(placeWindow(room([win({ x: 0, y: 2, width: 3 })]))).toMatchObject({ x: 2.5, y: 4 });
    expect(placeWindow(room([], L))).toMatchObject({ x: 0, y: 2 });
  });

  it("goes in the longest stretch where furniture stands at them all, narrower where it must, and nowhere in full walls", () => {
    const row = (id: string, x: number, y: number, width: number, height: number) => ({ id, type: "storage" as const, variant: "wardrobe" as const, x, y, width, height });
    const furniture = [row("a", 0, 0, 5, 0.5), row("b", 0, 3.5, 5, 0.5), row("c", 0, 0, 0.5, 4), row("d", 4.5, 0, 0.5, 4)];
    expect(placeWindow(room([], { furniture }))).toMatchObject({ x: 2.5, y: 0, width: 1.2 });
    const walls = (width: number) => [win({ id: "a", width }), win({ id: "b", y: 4, width: 5 }), win({ id: "c", x: 0, y: 2, width: 4 }), win({ id: "d", x: 5, y: 2, width: 4 })];
    expect(placeWindow(room(walls(3)))).toMatchObject({ y: 0, width: 0.9 });
    expect(placeWindow(room(walls(4.8)))).toBeNull();
  });

  it("is no taller than a low room lets it be", () => {
    expect(placeWindow(room([], { dimensions: { widthMeters: 5, depthMeters: 4, heightMeters: 2 } }))!.heightMeters).toBeCloseTo(1.1);
  });
});

describe("a door", () => {
  const own = door(1, 0);
  it("goes along the walls as a window does, and stops at one", () => {
    const map = room([own, win({ x: 4 })]);
    expect(at(landCarried(map, doorObjectId("d"), 3.4, 0.1, 0, ctx), "d")).toEqual([2.85, 0]);
    expect(at(landCarried(map, doorObjectId("d"), 4.9, 3, 0, ctx), "d")).toEqual([5, 3]);
    expect(at(ROOM_OBJECT_KINDS.door.nudge(map, { kind: "door", structureId: "d" }, step(-1, 0, true)), "d")).toEqual([0.45, 0]);
    const cornered = { ...map, structures: [{ ...own, x: 0.45 }] };
    expect(at(ROOM_OBJECT_KINDS.door.nudge(cornered, { kind: "door", structureId: "d" }, step(0, 1)), "d")).toEqual([0, 0.45]);
  });

  it("opens the way it did, seen from the room, on whichever wall it is put", () => {
    const moved = landCarried(room([own]), doorObjectId("d"), 4.9, 3, 0, ctx)!.structures![0];
    expect(moved).toEqual({ ...own, x: 5, y: 3 });
  });

  it("comes on the back wall, across from the screen, with nothing in its way", () => {
    expect(placeDoor(room([]))).toEqual({ kind: "door", x: 2.5, y: 4, width: 0.85, heightMeters: 2.05, hinge: "left", swing: "in" });
    // Low and off the wall, it still stands where the leaf opens; a rug is walked over.
    const stool = { id: "f", type: "chair" as const, variant: "stool" as const, x: 2.3, y: 3.1, width: 0.4, height: 0.4 };
    const rug = { id: "r", type: "rug" as const, x: 1.5, y: 2.6, width: 2, height: 1.4 };
    expect(Math.abs(placeDoor(room([], { furniture: [stool, rug] }))!.x - 2.5)).toBeGreaterThan(0.6);
    expect(placeDoor(room([], { furniture: [rug] }))).toMatchObject({ x: 2.5, y: 4 });
    expect(placeDoor(room([], { dimensions: { widthMeters: 5, depthMeters: 4, heightMeters: 1.9 } }))!.heightMeters).toBe(1.9);
    expect(placeDoor(room([win({ y: 4, width: 5 })]))).toMatchObject({ x: 5, y: 2 });
  });

  it("is copied beside itself on free wall, hung the same way", () => {
    const { patch, objectId } = ROOM_OBJECT_KINDS.door.duplicate(room([{ ...own, hinge: "right" }]), { kind: "door", structureId: "d" })!;
    const copy = patch.structures![1] as DoorStructure;
    expect(objectId).toBe(doorObjectId(copy.id));
    expect(copy).toMatchObject({ y: 0, hinge: "right", width: 0.9 });
    expect(copy.x - 1).toBeGreaterThanOrEqual(1 - 1e-9);
  });
});

describe("a window's row in ROOM_OBJECT_KINDS", () => {
  it("copies it with its curtains onto free wall, and not where every wall is full", () => {
    const own = win({ x: 1, curtains: "open", label: "Bay" });
    const { patch, objectId } = ROOM_OBJECT_KINDS.window.duplicate(room([own]), ref)!;
    const copy = patch.structures![1] as WindowStructure;
    expect(objectId).toBe(windowObjectId(copy.id));
    expect(copy).toMatchObject({ curtains: "open", label: "Bay", width: 1.2, y: 0 });
    // Neither's cloth hangs over the other's.
    expect(copy.x - 1).toBeGreaterThanOrEqual(1.2 + 2 * 0.32);
    const full = [win({ width: 5 }), win({ id: "b", y: 4, width: 5 }), win({ id: "c", x: 0, y: 2, width: 4 }), win({ id: "d", x: 5, y: 2, width: 4 })];
    expect(ROOM_OBJECT_KINDS.window.duplicate(room(full), ref)).toBeNull();
  });

  it("locks it, renames it and takes it away, keeping what it does not know", () => {
    const skylight = { id: "s", kind: "skylight", x: 1, y: 1 } as unknown as RoomStructure;
    const map = room([skylight, win()]);
    expect(ROOM_OBJECT_KINDS.window.toggleLock(map, ref)).toEqual({ structures: [skylight, win({ locked: true })] });
    expect(ROOM_OBJECT_KINDS.window.rename(map, ref, "Bay")).toEqual({ structures: [skylight, win({ label: "Bay" })] });
    expect(ROOM_OBJECT_KINDS.window.remove(map, ref)).toEqual({ structures: [skylight] });
  });
});
