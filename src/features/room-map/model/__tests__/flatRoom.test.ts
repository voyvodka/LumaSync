import { describe, expect, it } from "vitest";

import { classifyFurniture } from "@/features/room-view/model/furnitureModel";
import { DEFAULT_ROOM_MAP, type FurniturePlacement, type RoomMapConfig } from "@/shared/contracts/roomMap";

import { carriedTo, middleOf } from "../carryLanding";
import { landsBy, metOnTheWay, movesFlat, pieceAt, piecesByHeight, wholeRoom, zoomedAt } from "../flatRoom";

const ROOM = { widthMeters: 5, depthMeters: 4, heightMeters: 2.5 };
const SOFA: FurniturePlacement = { id: "sofa", type: "sofa", x: 1, y: 2, width: 1, height: 1 };
const map = (over: Partial<RoomMapConfig>): RoomMapConfig => ({ ...DEFAULT_ROOM_MAP, dimensions: ROOM, ...over });

describe("wholeRoom", () => {
  it("puts the room in the middle of what is left between the head and the foot, by its tighter side", () => {
    const { scale, x, y } = wholeRoom({ width: 1000, height: 800 }, { top: 60, bottom: 100 }, ROOM);
    expect(scale).toBeCloseTo((800 - 160 - 52) / 4);
    expect(x).toBeCloseTo((1000 - 5 * scale) / 2);
    expect(y).toBeCloseTo(60 + (640 - 4 * scale) / 2);
  });

  it("neither fills the view with a cupboard nor loses a hall", () => {
    const at = (side: number) => wholeRoom({ width: 1000, height: 800 }, { top: 0, bottom: 0 }, { ...ROOM, widthMeters: side, depthMeters: side }).scale;
    expect(at(0.5)).toBe(400);
    expect(at(100)).toBe(24);
  });
});

describe("zoomedAt", () => {
  it("keeps the point it closes in on where it is", () => {
    const view = zoomedAt({ scale: 100, x: 50, y: 20 }, 2, { x: 250, y: 120 });
    expect(view).toEqual({ scale: 200, x: -150, y: -80 });
  });
  it("moves nothing once it can go no further", () => {
    expect(zoomedAt({ scale: 400, x: 50, y: 20 }, 2, { x: 250, y: 120 })).toEqual({ scale: 400, x: 50, y: 20 });
  });
});

describe("piecesByHeight", () => {
  it("lays a rug under what stands on it whatever was added last, and a computer under a desk not at all", () => {
    const furniture: FurniturePlacement[] = [SOFA, { ...SOFA, id: "rug", type: "rug" }, { id: "desk", type: "table", variant: "desk", x: 3, y: 0, width: 1.6, height: 0.7 }, { id: "pc", type: "other", variant: "computer", x: 4.2, y: 0.1, width: 0.22, height: 0.45 }];
    expect(piecesByHeight(furniture, classifyFurniture(map({ furniture }))).map((f) => f.id)).toEqual(["rug", "desk", "sofa"]);
  });
});

describe("pieceAt", () => {
  it("takes the one on top, turned as it stands, and nothing beside it", () => {
    const under = { ...SOFA, id: "rug", x: 0, y: 1, width: 3, height: 3 };
    const turned = { ...SOFA, x: 0.5, y: 2.3, width: 2, height: 0.4, rotation: 90 };
    // Turned a quarter it stands from 1.5 to 3.5, and no longer reaches 0.6.
    expect(pieceAt([under, turned], { x: 1.5, y: 1.7 })?.id).toBe("sofa");
    expect(pieceAt([under, turned], { x: 0.6, y: 2.5 })?.id).toBe("rug");
    expect(pieceAt([turned], { x: 0.6, y: 2.5 })).toBeNull();
  });

  it("leaves a corner desk's open corner to the floor", () => {
    const desk: FurniturePlacement = { id: "d", type: "table", variant: "desk", x: 0, y: 0, width: 2, height: 2, deskShape: "cornerRight" };
    const hits = [[0.3, 0.3], [1.7, 0.3], [0.3, 1.7], [1.7, 1.7]].map(([x, y]) => pieceAt([desk], { x: x!, y: y! }) !== null);
    expect(hits.filter((hit) => !hit)).toHaveLength(1);
  });
});

describe("movesFlat", () => {
  it("is pieces, lights and what is on a wall, and nothing else", () => {
    const ids = ["furniture-a", "tv", "hue-0", "decor-l", "usb-s", "picture-p", "window-w", "door-d", "img-i"];
    expect(ids.filter(movesFlat)).toEqual(["furniture-a", "tv", "hue-0", "decor-l", "picture-p", "window-w", "door-d"]);
  });
});

describe("metOnTheWay", () => {
  const other = { ...SOFA, id: "chair", x: 3, y: 0.5 };
  const step = (dx: number, dy: number, more: Partial<Parameters<typeof metOnTheWay>[3]> = {}, furniture = [SOFA, other]) =>
    metOnTheWay(map({ furniture }), "furniture-sofa", { dx, dy }, { scale: 100, grid: 0, hold: {}, own: new Set(["furniture-sofa"]), ...more });

  // Its foot reaches 7.5 cm further back than its panel, and snapped to the wall it took the monitor off it.
  it("leaves a monitor on its wall as it goes along it", () => {
    const furniture = [{ ...SOFA, type: "other" as const, variant: "monitor" as const, y: -0.075, width: 0.6, height: 0.2, rotation: 180 }];
    expect(step(0.31, 0.01, {}, furniture).dy).toBeCloseTo(0);
  });

  it("holds its side to one of another piece, and says so by a line", () => {
    // 6 cm short of the chair's left side, at a hundred pixels a metre.
    const met = step(1.94, 0.31);
    expect(met.dx).toBeCloseTo(2);
    expect(met.guides.map((g) => g.axis)).toContain("x");
  });

  it("is not held by what goes along with it", () => {
    expect(step(1.94, 0.31, { own: new Set(["furniture-sofa", "furniture-chair"]) }).dx).toBeCloseTo(1.94);
  });

  it("takes the grid, counted from the room's middle, on the axis no guide has", () => {
    // Half a metre of grid: lines at 2.5, 3, 3.5 across and at 2, 2.5, 3 down.
    const met = step(1.55, -0.45, { grid: 0.5 }, [SOFA]);
    expect(met.dx).toBeCloseTo(1.5);
    expect(met.dy).toBeCloseTo(-0.5);
    expect(step(1.75, -0.25, { grid: 0.5 }, [SOFA]).dx).toBeCloseTo(1.75);
  });

  it("reaches as far on screen at any size, so less of the room close in", () => {
    expect(step(1.94, 0.31, { scale: 400 }).dx).toBeCloseTo(1.94);
  });
});

describe("landsBy", () => {
  it("stops at the wall it would land at", () => {
    const by = landsBy(map({ furniture: [SOFA] }), "furniture-sofa", { dx: 9, dy: 0 }, []);
    expect(by).toEqual({ dx: expect.closeTo(3), dy: expect.closeTo(0) });
  });
  it.each(["furniture-sofa", "tv", "hue-0", "decor-l"])("stops %s at an inner wall, as it is stopped in 3D", (id) => {
    const room = map({
      footprint: [{ x: 0, y: 0 }, { x: 3, y: 0 }, { x: 3, y: 3.5 }, { x: 5, y: 3.5 }, { x: 5, y: 4 }, { x: 0, y: 4 }],
      furniture: [SOFA],
      tvAnchor: { x: 0.5, y: 0.1, width: 1.2, height: 0.1 },
      structures: [{ id: "l", kind: "light", x: 2, y: 1, fixture: "ceiling" }],
      hueChannels: [{ channelIndex: 0, x: 0, y: 0, z: 0 }],
    });
    const from = middleOf(room, id)!;
    const by = landsBy(room, id, { dx: 9, dy: 0 }, []);
    expect(from.x + by.dx).toBeCloseTo(carriedTo(room, id, { x: from.x + 9, y: from.y }, 0).x);
    expect(from.x + by.dx).toBeLessThanOrEqual(3);
    expect(by.dx).toBeGreaterThan(0.4);
  });
  it("takes a light as far as the room goes", () => {
    const by = landsBy(map({ hueChannels: [{ channelIndex: 0, x: 0, y: 0, z: 0 }] }), "hue-0", { dx: 9, dy: 0 }, []);
    expect(by).toEqual({ dx: expect.closeTo(2.5), dy: expect.closeTo(0) });
  });
});
