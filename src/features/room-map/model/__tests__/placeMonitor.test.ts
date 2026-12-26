import { describe, expect, it } from "vitest";

import { classifyFurniture } from "@/features/room-view/model/furnitureModel";
import { screenHold } from "@/features/room-view/model/screenHold";
import { DEFAULT_ROOM_MAP, type FurniturePlacement, type RoomMapConfig, type TvAnchorPlacement } from "@/shared/contracts/roomMap";

import { initialRoomMapState, roomMapReducer } from "../../state/roomMapReducer";
import { planMetresToHue } from "../hueChannelPosition";
import { placeMonitor } from "../placeAtWall";
import { placeSpeakers } from "../placeExtras";
import { ROOM_OBJECT_KINDS } from "../roomObjectKinds";
import { EVERY_ROOM } from "./fixtures/showroom";

const dims = { widthMeters: 6, depthMeters: 5, heightMeters: 2.6 };
const desk = (over: Partial<FurniturePlacement> = {}): FurniturePlacement => ({ id: "d", type: "table", variant: "desk", x: 2, y: 0, width: 1.4, height: 0.7, ...over });
/** On the middle of that desk, as the library puts it. */
const first = (over: Partial<TvAnchorPlacement> = {}): TvAnchorPlacement => ({ x: 2.401, y: 0.115, width: 0.598, height: 0.05, screenKind: "monitor", ...over });
const room = (over: Partial<RoomMapConfig> = {}): RoomMapConfig => ({ ...DEFAULT_ROOM_MAP, dimensions: dims, tvAnchor: first(), furniture: [desk()], ...over });
const middle = (f: { x: number; y: number; width: number; height: number }) => ({ x: f.x + f.width / 2, y: f.y + f.height / 2 });
/** The two ends of a panel on the plan, the sitter's left first. */
const ends = (f: Pick<FurniturePlacement, "x" | "y" | "width" | "height" | "rotation">) => {
  const a = ((f.rotation ?? 0) * Math.PI) / 180;
  const { x, y } = middle(f);
  return [-1, 1].map((side) => ({ x: x - (side * Math.cos(a) * f.width) / 2, y: y - (side * Math.sin(a) * f.width) / 2 }));
};
const withPiece = (config: RoomMapConfig, piece: Omit<FurniturePlacement, "id">, id = "m"): RoomMapConfig => ({ ...config, furniture: [...config.furniture, { ...piece, id }] });

describe("placeMonitor", () => {
  it("puts one on the sitter's right, 2 cm from the followed one, turned in by 20° and at its height", () => {
    const { piece, desk: brought } = placeMonitor(room())!;
    expect(brought).toBeUndefined();
    expect(piece).toMatchObject({ type: "other", variant: "monitor", width: 0.598, height: 0.2, rotation: 200 });
    expect(piece).not.toHaveProperty("topMeters");
    const [near] = ends(piece);
    expect(near!.x).toBeCloseTo(2.999 + 0.02, 2);
    expect(near!.y).toBeCloseTo(screenHold(room())!.y, 2);
    // Its far end comes toward who sits there.
    expect(ends(piece)[1]!.y).toBeGreaterThan(near!.y + 0.15);
  });

  it("puts the next on the left, and says no where neither side is free", () => {
    const wide = room({ furniture: [desk({ x: 1.5, width: 2.4 })] });
    const two = withPiece(wide, placeMonitor(wide)!.piece);
    const third = placeMonitor(two)!.piece;
    expect(third.rotation).toBe(160);
    expect(ends(third)[1]!.x).toBeCloseTo(2.401 - 0.02, 2);
    expect(placeMonitor(withPiece(two, third, "n"))).toBeNull();
  });

  // 27" and 27" just fit on a real 1.40 m desk, the second one's end past the top's.
  it("may reach past the desk's end, its own middle 10 cm in from it", () => {
    const { piece } = placeMonitor(room())!;
    expect(ends(piece)[1]!.x).toBeGreaterThan(3.4);
    expect(middle(piece).x).toBeLessThanOrEqual(3.3 + 1e-3);
    expect(placeMonitor(room({ furniture: [desk({ x: 2.2, width: 1 })] }))).toBeNull();
  });

  it("goes to the left where a wall, a taller piece or a lamp is on the right", () => {
    // The desk's right end is against the wall.
    const corner = room({ furniture: [desk({ x: 4.4, width: 1.6 })], tvAnchor: first({ x: 5.2 }) });
    expect(placeMonitor(corner)!.piece.rotation).toBe(160);
    const shelf: FurniturePlacement = { id: "s", type: "storage", variant: "bookshelf", x: 3.42, y: 0.1, width: 0.9, height: 0.32 };
    expect(placeMonitor(room({ furniture: [desk({ x: 1.8, width: 1.6 }), shelf] }))!.piece.rotation).toBe(160);
    const lamp = { channelIndex: 0, ...planMetresToHue(3.25, 0.25, dims.widthMeters, dims.depthMeters), z: (1 / dims.heightMeters) * 2 - 1, zOrigin: "user" as const };
    expect(placeMonitor(room({ furniture: [desk({ x: 1.6, width: 1.8 })], hueChannels: [lamp] }))!.piece.rotation).toBe(160);
  });

  it("stands as high as a followed one that was given a height, their middles level", () => {
    const raised = room({ tvAnchor: first({ mountHeightMeters: 1.3 }) });
    const { piece } = placeMonitor(raised)!;
    const model = classifyFurniture(withPiece(raised, piece)).get("m")!;
    if (model.kind !== "monitor") throw new Error(model.kind);
    expect(model.base + model.mount).toBeCloseTo(1.3, 2);
  });

  it("goes on the desk of a room whose TV is followed, facing its sitter, and brings one to a room with none", () => {
    const tv: TvAnchorPlacement = { x: 0.5, y: 0.05, width: 1.2, height: 0.08, mountHeightMeters: 1.4, screenKind: "tv" };
    const side = desk({ x: 4.95, y: 2, rotation: 90 });
    const onSide = placeMonitor(room({ tvAnchor: tv, furniture: [side] }))!;
    expect(onSide.desk).toBeUndefined();
    expect(onSide.piece.rotation).toBe(270);
    expect(classifyFurniture(withPiece(room({ tvAnchor: tv, furniture: [side] }), onSide.piece)).get("m")).toMatchObject({ on: "furniture-d" });
    const bare = room({ tvAnchor: tv, furniture: [] });
    const brought = placeMonitor(bare)!;
    expect(brought.desk).toMatchObject({ type: "table", variant: "desk" });
    const both = withPiece(withPiece(bare, brought.desk!, "new"), brought.piece);
    expect(classifyFurniture(both).get("m")).toMatchObject({ on: "furniture-new" });
  });

  it("brings the desk a followed monitor waits for, and stands beside it", () => {
    const waiting = room({ furniture: [], tvAnchor: first({ x: 2.7 }) });
    const { desk: brought, piece } = placeMonitor(waiting)!;
    expect(brought).toBeDefined();
    expect([160, 200]).toContain(piece.rotation);
  });

  it("changes neither the followed screen nor a strip nor a light, in any room, and is one step to undo", () => {
    for (const { id, config } of EVERY_ROOM) {
      const before = config();
      const placed = placeMonitor(before);
      if (!before.tvAnchor || !placed) continue;
      const hydrated = roomMapReducer(initialRoomMapState(), { type: "hydrate", roomId: "r", config: before });
      const furniture = [...hydrated.config.furniture, ...(placed.desk ? [{ ...placed.desk, id: "new-desk" }] : []), { ...placed.piece, id: "m" }];
      const after = roomMapReducer(hydrated, { type: "apply", patch: { furniture } });
      for (const key of ["tvAnchor", "usbStrips", "hueChannels", "zones", "dimensions"] as const) {
        expect(JSON.stringify(after.config[key]), `${id} ${key}`).toBe(JSON.stringify(hydrated.config[key]));
      }
      expect(after.config.furniture.slice(0, before.furniture.length), id).toEqual(before.furniture);
      expect(after.past, id).toHaveLength(1);
    }
  });
});

describe("a copy of a second monitor", () => {
  const ref = { kind: "furniture" as const, furnitureId: "m" };
  const wide = room({ furniture: [desk({ x: 1.5, width: 2.4 })] });
  const two = withPiece(wide, { ...placeMonitor(wide)!.piece, screenAspect: "16:10", topMeters: 0.5 });

  // 20 cm off its original it hung through it.
  it("stands on the free side of the screens on its desk, the same in all but its place", () => {
    const { patch } = ROOM_OBJECT_KINDS.furniture.duplicate(two, ref, 0.2)!;
    const copy = patch.furniture![2]!;
    expect(copy).toMatchObject({ rotation: 160, screenAspect: "16:10", topMeters: 0.5 });
    expect(classifyFurniture({ ...two, ...patch }).get(copy.id)).toMatchObject({ on: "furniture-d" });
    expect(ends(copy)[1]!.x).toBeLessThan(2.401);
  });

  it("is none where the desk has no side left", () => {
    const three = withPiece(two, placeMonitor(two)!.piece, "n");
    expect(ROOM_OBJECT_KINDS.furniture.duplicate(three, ref, 0.2)).toBeNull();
  });

  // On a cabinet, a TV unit, the floor or a wall it still did, 20 cm off a panel 60 cm wide.
  it.each<[string, FurniturePlacement[], Partial<FurniturePlacement> & { x: number; y: number }, string | null]>([
    ["a wide cabinet", [{ id: "c", type: "storage", variant: "dresser", x: 2, y: 2, width: 1.6, height: 0.45 }], { x: 2.2, y: 2.12 }, "furniture-c"],
    ["a TV unit", [{ id: "c", type: "storage", variant: "tvUnit", x: 2, y: 2, width: 1.8, height: 0.4 }], { x: 2.6, y: 2.1 }, "furniture-c"],
    ["a cabinet as wide as itself", [{ id: "c", type: "storage", variant: "dresser", x: 2, y: 2, width: 0.6, height: 0.45 }], { x: 2, y: 2.12 }, null],
    ["the floor", [], { x: 3, y: 3 }, null],
    ["a wall", [], { x: 4.4, y: -0.075, topMeters: 1.6 }, null],
    ["the room's corner", [], { x: 5.4, y: 3 }, null],
  ])("is beside its original by its width on %s", (_name, stands, place, on) => {
    const src: FurniturePlacement = { id: "m", type: "other", variant: "monitor", width: 0.598, height: 0.2, rotation: 180, ...place };
    let config = room({ tvAnchor: undefined, furniture: [...stands, src] });
    // One after the other, each clear of all before it.
    for (const n of [1, 2]) {
      const { patch } = ROOM_OBJECT_KINDS.furniture.duplicate(config, ref, 0.2)!;
      config = { ...config, ...patch };
      const panels = config.furniture.filter((f) => f.variant === "monitor").map(middle);
      expect(panels).toHaveLength(n + 1);
      panels.forEach((a, i) => panels.slice(i + 1).forEach((b) => expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(0.598)));
      if (n === 1) expect(classifyFurniture(config).get(config.furniture[config.furniture.length - 1]!.id)).toMatchObject({ on });
    }
    expect(config.furniture[config.furniture.length - 1]).toMatchObject({ rotation: 180, height: 0.2 });
  });
});

describe("speakers at a desk with two monitors", () => {
  it("go outside both, on the desk where it is wide enough", () => {
    const wide = room({ furniture: [desk({ x: 1.6, width: 2.4 })] });
    const two = withPiece(wide, placeMonitor(wide)!.piece);
    const pair = placeSpeakers(two);
    expect(pair).toHaveLength(2);
    const [left, right] = pair.map((piece) => middle(piece).x);
    expect(left).toBeLessThan(2.401);
    expect(right).toBeGreaterThan(ends(two.furniture[1]!)[1]!.x);
    // Each as near its own side as it goes, not both as far out as the further one.
    expect(2.401 - left!).toBeLessThan(0.25);
  });

  // With no place beside the second one it put down the left speaker alone.
  it("stand beside the desk, both, where one of them has no place on it", () => {
    const two = withPiece(room(), placeMonitor(room())!.piece);
    const pair = placeSpeakers(two);
    expect(pair).toHaveLength(2);
    const bases = pair.map((piece) => classifyFurniture(withPiece(two, piece, "x")).get("x"));
    expect(new Set(bases.map((model) => (model as { base: number }).base)).size).toBe(1);
  });
});
