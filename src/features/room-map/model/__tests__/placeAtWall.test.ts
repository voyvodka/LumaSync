import { describe, expect, it } from "vitest";

import { autoScreenKind, classifyFurniture } from "@/features/room-view/model/furnitureModel";
import { screenHold } from "@/features/room-view/model/screenHold";
import { DEFAULT_ROOM_MAP, type FurniturePlacement, resolveRoomFootprint, type RoomMapConfig, type RoomStructure, type TvAnchorPlacement } from "@/shared/contracts/roomMap";

import type { NewPiece } from "../furnitureKinds";
import { boxInside } from "../insideWalls";
import { placeAtWall, placeDesk, placeScreen, screenAs } from "../placeAtWall";
import { buildFootprint } from "../roomFootprint";
import { boxAround, shared } from "../roomGroups";
import { ROOM_TEMPLATES } from "../roomTemplates";

const room = (over: Partial<RoomMapConfig> = {}): RoomMapConfig => ({ ...DEFAULT_ROOM_MAP, dimensions: { widthMeters: 5, depthMeters: 4, heightMeters: 2.5 }, ...over });
const door = (x: number, y: number, width = 0.9): RoomStructure => ({ id: "door", kind: "door", x, y, width, heightMeters: 2.05, hinge: "left", swing: "in" });
const window = (x: number, y: number, width: number, sillMeters = 0.9): RoomStructure => ({ id: `w-${x}-${y}`, kind: "window", x, y, width, sillMeters, heightMeters: 1.2 });
const add = (config: RoomMapConfig, piece: NewPiece | null, id = "new"): RoomMapConfig => ({ ...config, furniture: [...config.furniture, { ...piece!, id }] });
const block = (id: string, x: number, y: number, width: number, height: number): FurniturePlacement => ({ id, type: "storage", variant: "sideboard", x, y, width, height });
const box = (piece: NewPiece | null) => {
  const { x0, x1, y0, y1 } = boxAround(piece!);
  return [x0, x1, y0, y1].map((v) => Math.round(v * 1000) / 1000 + 0);
};

describe("placeAtWall", () => {
  it("stands a bookshelf in the TV wall's far corner, its front to the room", () => {
    expect(placeAtWall(room(), "storage", "bookshelf")).toEqual({ type: "storage", variant: "bookshelf", x: 0, y: 0, width: 0.9, height: 0.32, rotation: 180 });
  });

  // The TV wall, the left, the right, the back: each once the one before it is full.
  it("goes on to the next wall round, always with its back to it", () => {
    let config = room();
    const seen: string[] = [];
    for (let i = 0; i < 12; i++) {
      const piece = placeAtWall(config, "storage", "wardrobe");
      if (!piece) break;
      const [x0, x1, y0, y1] = box(piece);
      const wall = y0 === 0 ? "tv" : x0 === 0 && piece.rotation === 90 ? "left" : x1 === 5 && piece.rotation === 270 ? "right" : y1 === 4 && !piece.rotation ? "back" : "none";
      seen.push(wall);
      config = add(config, piece, `n${i}`);
    }
    expect([...new Set(seen)]).toEqual(["tv", "left", "right", "back"]);
    const boxes = config.furniture.map(boxAround);
    boxes.forEach((a, i) => boxes.slice(i + 1).forEach((b) => expect(shared(a, b)).toBeLessThan(-0.04)));
    expect(placeAtWall(config, "storage", "wardrobe")).toBeNull();
  });

  it("turns a desk the other way round, which is sat at from its front", () => {
    const full = room({ furniture: [block("a", 0, 0, 5, 0.4)] });
    expect(placeAtWall(full, "table", "desk")).toMatchObject({ rotation: 270 });
    expect(box(placeAtWall(full, "table", "desk"))).toEqual([0, 0.7, 0.45, 1.85]);
    expect(placeAtWall(room(), "table", "desk")).not.toHaveProperty("rotation");
  });

  it("keeps clear of a door in its wall and of the leaf of one beside it", () => {
    expect(box(placeAtWall(room({ structures: [door(0.6, 0)] }), "storage", "bookshelf"))).toEqual([1.1, 2, 0, 0.32]);
    // In the left wall by the corner: the shelf stood in its opening.
    expect(box(placeAtWall(room({ structures: [door(0, 0.6)] }), "storage", "bookshelf"))[0]).toBeCloseTo(0.95);
  });

  it("stands before a window only where it is lower than that", () => {
    const structures = [window(2.5, 0, 5)];
    expect(placeAtWall(room({ structures }), "storage", "bookshelf")!.rotation).toBe(90);
    // Lower than the sill, both may stand under it.
    expect(placeAtWall(room({ structures }), "storage")).toMatchObject({ y: 0, rotation: 180 });
    expect(placeAtWall(room({ structures }), "table", "desk")).toMatchObject({ y: 0 });
    // A curtain comes down to the floor.
    expect(placeAtWall(room({ structures: [{ ...window(2.5, 0, 5), curtains: "open" } as RoomStructure] }), "table", "desk")!.rotation).toBe(270);
  });

  it("keeps out of what stands within its depth, a rug apart", () => {
    const bed: FurniturePlacement = { id: "bed", type: "bed", x: 0, y: 1, width: 3.5, height: 2 };
    expect(placeAtWall(room({ furniture: [bed] }), "storage", "bookshelf")).toMatchObject({ x: 0, y: 0 });
    // Two metres deep, another bed does not go there.
    expect(box(placeAtWall(room({ furniture: [{ ...bed, width: 3 }] }), "bed"))).toEqual([3.05, 4.65, 0, 2.05]);
    expect(placeAtWall(room({ furniture: [{ ...bed, type: "rug", y: 0 }] }), "bed")).toMatchObject({ x: 0, y: 0 });
  });

  it("keeps clear of the screen, the unit drawn under it and a lamp by the wall", () => {
    const tvAnchor = { x: 0.2, y: 0.3, width: 1, height: 0.1 };
    expect(box(placeAtWall(room({ tvAnchor }), "storage", "bookshelf"))[0]).toBeGreaterThan(1.2);
    const lamp = { channelIndex: 0, x: -0.8, y: 1, z: 0, zOrigin: "user" as const };
    expect(box(placeAtWall(room({ hueChannels: [lamp] }), "storage", "bookshelf"))[0]).toBeGreaterThan(0.6);
  });

  it("stays inside an L, none of it past the cut corner", () => {
    const dimensions = room().dimensions;
    const config = room({ footprint: buildFootprint({ kind: "L", corner: "topLeft", width: 3, depth: 2 }, dimensions), furniture: [block("a", 3, 0, 2, 0.5)] });
    const piece = placeAtWall(config, "storage", "wardrobe")!;
    expect(boxInside(boxAround(piece), config.footprint!)).toBe(true);
    // The wall across the cut faces the room as the TV wall does.
    expect(box(piece)).toEqual([0, 1.5, 2, 2.6]);
  });

  it.each(ROOM_TEMPLATES.map((template) => [template.id, template.config()] as const))("puts every wall piece in %s where nothing is, or nowhere", (_, config) => {
    for (const [type, variant] of [["storage", undefined], ["storage", "bookshelf"], ["bed", undefined], ["kitchen", undefined], ["table", "desk"]] as const) {
      const piece = placeAtWall(config, type, variant);
      if (!piece) continue;
      const now = boxAround(piece);
      for (const other of config.furniture.filter((f) => f.type !== "rug")) expect(shared(now, boxAround(other))).toBeLessThan(0);
    }
  });
});

describe("placeDesk", () => {
  it("goes to the TV wall's middle, and beside a TV that hangs there", () => {
    expect(placeDesk(room())).toEqual({ type: "table", variant: "desk", x: 1.8, y: 0, width: 1.4, height: 0.7 });
    const [x0, x1] = box(placeDesk(room({ tvAnchor: { x: 2, y: 0.3, width: 1, height: 0.1 } })));
    expect(x1! < 2 || x0! > 3).toBe(true);
  });

  it("goes under a monitor that hangs with no desk", () => {
    const config = room({ tvAnchor: { x: 0.8, y: 0.1, width: 0.6, height: 0.05, screenKind: "monitor" } });
    const after = add(config, placeDesk(config));
    expect(screenHold(after)!.desk?.id).toBe("new");
    expect(box(placeDesk(config)).slice(0, 2)).toEqual([0.4, 1.8]);
  });
});

describe("placeScreen", () => {
  const show = (config: RoomMapConfig, kind: "tv" | "monitor") => {
    const placed = placeScreen(config, kind)!;
    return { placed, after: { ...(placed.desk ? add(config, placed.desk) : config), tvAnchor: placed.screen } };
  };

  it("puts a monitor on the desk nearest the TV wall, at its middle", () => {
    const desk = (id: string, x: number, y: number, over: Partial<FurniturePlacement> = {}): FurniturePlacement => ({ id, type: "table", variant: "desk", x, y, width: 1.4, height: 0.7, ...over });
    const config = room({ furniture: [desk("far", 0, 3), desk("near", 3, 0.2)] });
    const { placed, after } = show(config, "monitor");
    expect(placed.desk).toBeUndefined();
    expect(placed.screen.x + placed.screen.width / 2).toBeCloseTo(3.7);
    expect(placed.screen).toMatchObject({ width: 0.598, screenKind: "monitor" });
    expect(screenHold(after)).toMatchObject({ kind: "monitor", desk: { id: "near" }, by: "column" });
    // A corner desk's run, not the chair in its open corner; and one turned to a side wall.
    const corner = show(room({ furniture: [desk("L", 0, 0, { width: 2, height: 1.6, deskShape: "cornerLeft" })] }), "monitor").placed.screen;
    expect([corner.x + corner.width / 2, corner.y < 0.7]).toEqual([1, true]);
    const turned = desk("side", -0.35, 1.35, { rotation: 270 });
    expect(screenHold(show(room({ furniture: [turned] }), "monitor").after)!.desk?.id).toBe("side");
  });

  it("brings its own desk to the TV wall in a room with none, a dining table being none", () => {
    for (const furniture of [[], [{ id: "t", type: "table" as const, variant: "dining" as const, x: 1.7, y: 1.5, width: 1.6, height: 0.9 }]]) {
      const { placed, after } = show(room({ furniture }), "monitor");
      expect(placed.desk).toMatchObject({ variant: "desk", x: 1.8, y: 0 });
      expect(placed.screen.x + placed.screen.width / 2).toBeCloseTo(2.5);
      expect(screenHold(after)!.desk?.id).toBe("new");
    }
  });

  it("takes a plain table at the TV wall for the desk", () => {
    const config = room({ furniture: [{ id: "t", type: "table", x: 1, y: 0, width: 1.2, height: 0.7 }] });
    const { placed, after } = show(config, "monitor");
    expect(placed.desk).toBeUndefined();
    expect(classifyFurniture(after).get("t")!.kind).toBe("desk");
  });

  it("puts the desk on the floor where the TV wall is full, and in the middle of a full room", () => {
    const wall = room({ furniture: [block("a", 0, 0, 5, 0.4)] });
    const { desk } = placeScreen(wall, "monitor")!;
    expect(desk!.rotation).toBeUndefined();
    expect(shared(boxAround(desk!), boxAround(wall.furniture[0]!))).toBeLessThan(0);
    const full = placeScreen(room({ furniture: [block("a", 0, 0, 5, 4)] }), "monitor")!;
    expect(box(full.desk!)).toEqual([1.8, 3.2, 1.65, 2.35]);
  });

  it("puts a TV on its unit, and leaves one with no unit to be hung", () => {
    expect(placeScreen(room({ furniture: [block("a", 0, 0, 1.6, 0.45)] }), "tv")).toBeNull();
    const unit: FurniturePlacement = { id: "u", type: "storage", variant: "tvUnit", x: 0.4, y: 0, width: 1.8, height: 0.42, rotation: 180 };
    const { placed, after } = show(room({ furniture: [unit] }), "tv");
    expect([placed.screen.x, placed.screen.y, placed.screen.width]).toEqual([0.8, 0.05, 1]);
    expect(screenHold(after)).toMatchObject({ kind: "tv", unit: null, support: 0.46 });
  });
});

describe("placeScreen by the walls", () => {
  const unit = (over: Partial<FurniturePlacement>): FurniturePlacement => ({ id: "u", type: "storage", variant: "tvUnit", x: 0, y: 0, width: 1.8, height: 0.42, ...over });
  const inRoom = (config: RoomMapConfig, tv: TvAnchorPlacement) => boxInside({ x0: tv.x, x1: tv.x + tv.width, y0: tv.y, y1: tv.y + tv.height }, resolveRoomFootprint(config));

  // Facing the room from the TV wall whatever its unit did, a third of it stood through the wall there.
  it.each([
    ["left", { x: -0.69, y: 1.8, rotation: 90 }, 0.1],
    ["right", { x: 3.89, y: 1.8, rotation: 270 }, 4.9],
  ])("puts a TV on a unit against the %s wall, turned as that is", (_, over, x) => {
    const { screen } = placeScreen(room({ furniture: [unit(over)] }), "tv")!;
    expect(screen.rotation).toBe(over.rotation);
    expect(screen.x + screen.width / 2).toBeCloseTo(x, 2);
    expect(screen.y + screen.height / 2).toBeCloseTo(2.01, 2);
  });

  it("puts one on a unit against the back wall facing the TV wall, and on one loose in the room facing the room", () => {
    const on = (y: number) => placeScreen(room({ furniture: [unit({ x: 2, y })] }), "tv")!.screen;
    expect([on(3.58).rotation, on(2).rotation]).toEqual([0, undefined]);
  });

  it("takes the next unit where the first cannot hold it", () => {
    // Half of it stands outside the room.
    const config = room({ furniture: [unit({ x: -1.2, y: 0.7, rotation: 90 }), unit({ id: "loose", x: 2, y: 2.5 })] });
    expect(placeScreen(config, "tv")!.screen).toMatchObject({ x: 2.4, y: 2.66 });
  });

  it("moves a TV in from the wall over a unit narrower than itself", () => {
    const config = room({ furniture: [unit({ width: 0.7 })] });
    expect(placeScreen(config, "tv")!.screen).toMatchObject({ x: 0, y: 0.05 });
    const footprint = buildFootprint({ kind: "L", corner: "topRight", width: 2, depth: 2 }, config.dimensions)!;
    const ell = room({ footprint, furniture: [unit({ x: 2.3, width: 0.7 })] });
    const { screen } = placeScreen(ell, "tv")!;
    expect([screen.x, inRoom(ell, screen)]).toEqual([2, true]);
  });

  it("moves a monitor in from the wall over a narrow desk", () => {
    const config = room({ furniture: [{ id: "d", type: "table", variant: "desk", x: -0.5, y: 1.5, width: 1.4, height: 0.4, rotation: 90 }] });
    const { screen } = placeScreen(config, "monitor")!;
    // Its front is to that wall, which nobody sits at.
    expect(screen.rotation).toBe(90);
    expect(boxInside(boxAround(screen), resolveRoomFootprint(config))).toBe(true);
    expect(screenHold({ ...config, tvAnchor: screen })!.desk?.id).toBe("d");
  });

  // The middle of the box round the room is in the cut, and the desk stood through both inner walls.
  it("keeps the desk it brings to a full L within the walls, over what stands there", () => {
    const dimensions = { widthMeters: 3.2, depthMeters: 3, heightMeters: 2.5 };
    const footprint = buildFootprint({ kind: "L", corner: "topLeft", width: 2, depth: 1.8 }, dimensions)!;
    const config = room({ dimensions, footprint, furniture: [{ id: "bed", type: "bed", x: 0, y: 1.8, width: 2, height: 1.2 }, { id: "w", type: "storage", variant: "wardrobe", x: 2, y: 0, width: 1.2, height: 0.6 }] });
    const { desk, screen } = placeScreen(config, "monitor")!;
    expect(boxInside(boxAround(desk!), footprint)).toBe(true);
    expect(inRoom(config, screen)).toBe(true);
  });
});

describe("screenAs", () => {
  const middle = (tv: TvAnchorPlacement) => [tv.x + tv.width / 2, tv.y + tv.height / 2].map((v) => Math.round(v * 1000) / 1000 + 0);
  const tv: TvAnchorPlacement = { x: 2, y: 0.3, width: 1, height: 0.1 };

  it("makes a TV a monitor where it stands and back, each at the size it comes in", () => {
    const monitor = screenAs(room({ tvAnchor: tv }), "monitor")!;
    expect(monitor).toMatchObject({ screenKind: "monitor", width: 0.598, height: 0.05 });
    expect(middle(monitor)).toEqual(middle(tv));
    const back = screenAs(room({ tvAnchor: monitor }), "tv")!;
    expect(back).toMatchObject({ screenKind: "tv", width: 1, height: 0.1 });
    expect(middle(back)).toEqual(middle(tv));
  });

  it("keeps a size that was set, or a shape", () => {
    expect(screenAs(room({ tvAnchor: { ...tv, width: 1.22 } }), "monitor")).toMatchObject({ width: 1.22, height: 0.1 });
    expect(screenAs(room({ tvAnchor: { ...tv, screenAspect: "21:9" } }), "monitor")).toMatchObject({ width: 1 });
    expect(screenAs(room(), "monitor")).toBeNull();
  });

  it("says TV over a desk, where it would be read as a monitor", () => {
    const desk: FurniturePlacement = { id: "d", type: "table", variant: "desk", x: 1.8, y: 0, width: 1.4, height: 0.7 };
    const config = room({ furniture: [desk], tvAnchor: placeScreen(room({ furniture: [desk] }), "monitor")!.screen });
    expect(autoScreenKind(config)).toBe("monitor");
    expect(screenAs(config, "tv")).toMatchObject({ screenKind: "tv", width: 1 });
  });
});
