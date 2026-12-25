import { describe, expect, it } from "vitest";

import { DESK_TOP_THICK } from "@/features/room-view/model/furnitureModel";
import { TOP_THICK } from "@/features/room-view/ui/scene/deskParts";
import { DEFAULT_ROOM_MAP, type DoorStructure, type FurniturePlacement, type RoomMapConfig, resolveStripCorners, stripPoints, translateStrip, type UsbStripPlacement } from "@/shared/contracts/roomMap";

import { insideRoom } from "../roomFootprint";
import { stripAround } from "../stripAround";
import { drawnStripPath } from "../stripPath";

const ROOM: RoomMapConfig = { ...DEFAULT_ROOM_MAP, dimensions: { widthMeters: 6, depthMeters: 5, heightMeters: 2.6 }, tvAnchor: undefined, furniture: [] };
const strip = (over: Partial<UsbStripPlacement> = {}): UsbStripPlacement => ({ stripId: "s", startX: 2, startY: 2.5, endX: 4, endY: 2.5, ledCount: 150, ledsPerMeter: 60, ...over });
const door = (over: Partial<DoorStructure> = {}): DoorStructure => ({ id: "d", kind: "door", x: 3, y: 0, width: 0.9, heightMeters: 2.05, hinge: "left", swing: "in", ...over });
const desk = (over: Partial<FurniturePlacement> = {}): FurniturePlacement => ({ id: "t", type: "table", variant: "desk", x: 2, y: 2, width: 1.6, height: 0.75, rotation: 0, ...over });
const shelf = (over: Partial<FurniturePlacement> = {}): FurniturePlacement => ({ id: "b", type: "storage", variant: "bookshelf", x: 2, y: 2, width: 1, height: 0.32, rotation: 180, ...over });
const path = (config: RoomMapConfig, laid: UsbStripPlacement) => drawnStripPath(config, laid).map((p) => [p.x, p.y, p.z].map((v) => Number(v.toFixed(3))));
const around = (over: Partial<RoomMapConfig>, from = strip()) => {
  const config = { ...ROOM, ...over };
  const offer = stripAround(from, config);
  return { config, kind: offer?.kind, laid: offer?.strip, points: offer && path(config, offer.strip) };
};

describe("a strip laid round a door", () => {
  it("goes up beside its frame, over it and down, from the side the strip starts at", () => {
    const from = strip({ startX: 2, startY: 0.3, endX: 4, endY: 0.3 });
    const one = around({ structures: [door()] }, from);
    expect(one.kind).toBe("door");
    expect(one.points).toEqual([[2.485, 0.01, 0], [2.485, 0.01, 2.115], [3.515, 0.01, 2.115], [3.515, 0.01, 0]]);
    expect(one.laid).toMatchObject({ stripId: "s", ledCount: 150, ledsPerMeter: 60 });
    const other = around({ structures: [door()] }, { ...from, startX: 4, endX: 2 });
    expect(other.points).toEqual([...one.points!].reverse());
  });

  it.each([
    ["the back wall", { x: 3, y: 5 }, { startX: 2, startY: 4.8, endX: 4, endY: 4.8 }],
    ["the left wall", { x: 0, y: 2.5 }, { startX: 0.2, startY: 2, endX: 0.2, endY: 3 }],
    ["the right wall", { x: 6, y: 2.5 }, { startX: 5.8, startY: 2, endX: 5.8, endY: 3 }],
    ["a corner of the room", { x: 0.45, y: 0 }, { startX: 0.2, startY: 0.2, endX: 1, endY: 0.2 }],
  ])("stays in the room on %s", (_, at, from) => {
    for (const width of [0.6, 0.9, 1.8]) {
      const { config, laid, kind } = around({ structures: [door({ ...at, width })] }, strip(from));
      expect(kind).toBe("door");
      expect(insideRoom(stripPoints(laid!), config)).toBe(true);
    }
  });

  it("goes up on the frame where a piece stands close beside it, and is not offered with one over the frame", () => {
    const wardrobe = (x: number) => shelf({ variant: "wardrobe", rotation: 0, x, y: 0, width: 1, height: 0.6, topMeters: 2 });
    const from = strip({ startX: 2, startY: 0.3, endX: 3.4, endY: 0.3 });
    const by = (x: number) => around({ structures: [door()], furniture: [wardrobe(x)] }, from);
    expect(by(3.56).points!.map(([x]) => x)).toEqual([2.485, 2.485, 3.515, 3.515]);
    expect(by(3.505).points!.map(([x]) => x)).toEqual([2.485, 2.485, 3.475, 3.475]);
    expect(by(3.46).kind).toBeUndefined();
  });

  it("stays under the ceiling over a door as high as the room", () => {
    expect(around({ structures: [door({ heightMeters: 2.6 })] }, strip({ startY: 0.2, endY: 0.2 })).points![1]![2]).toBe(2.588);
  });
});

describe("a strip laid along a desk's edge", () => {
  const front = strip({ startX: 2, startY: 2.9, endX: 3.6, endY: 2.9 });

  it("runs down one side, along the front and back by the other, on the edge of its top", () => {
    const { kind, points } = around({ furniture: [desk()] }, front);
    expect(kind).toBe("desk");
    expect(points).toEqual([[1.99, 2.01, 0.74], [1.99, 2.76, 0.74], [3.61, 2.76, 0.74], [3.61, 2.01, 0.74]]);
    expect(DESK_TOP_THICK).toBe(TOP_THICK);
  });

  it("follows a height of its own, and leaves out a side that stands at a wall", () => {
    const { points } = around({ furniture: [desk({ x: 0, y: 0, topMeters: 0.9 })] }, strip({ startX: 0.2, startY: 1, endX: 1.4, endY: 1 }));
    expect(points).toEqual([[0.01, 0.76, 0.885], [1.61, 0.76, 0.885], [1.61, 0.01, 0.885]]);
    const between = around({ dimensions: { widthMeters: 1.6, depthMeters: 5, heightMeters: 2.6 }, furniture: [desk({ x: 0, y: 0 })] }, strip({ startX: 0.2, startY: 1, endX: 1.4, endY: 1 }));
    expect(between.points).toEqual([[0.01, 0.76, 0.74], [1.59, 0.76, 0.74]]);
  });

  // The editor's own snap puts pieces flush: the tape went down inside the cabinet, its length still counted.
  describe("beside another piece", () => {
    const tall = (over: Partial<FurniturePlacement>) => shelf({ id: "w", variant: "wardrobe", rotation: 0, width: 1, height: 0.6, topMeters: 2, ...over });
    it.each([
      ["a wardrobe on its left", tall({ x: 1 }), [[2.01, 2.76], [3.61, 2.76], [3.61, 2.01]]],
      ["a wardrobe on its right", tall({ x: 3.6 }), [[1.99, 2.01], [1.99, 2.76], [3.59, 2.76]]],
      ["a desk as high as it", desk({ id: "u", x: 3.6 }), [[1.99, 2.01], [1.99, 2.76], [3.59, 2.76]]],
      ["a low chest", tall({ x: 1, variant: "sideboard", topMeters: 0.5 }), [[1.99, 2.01], [1.99, 2.76], [3.61, 2.76], [3.61, 2.01]]],
      ["a wardrobe a hand away", tall({ x: 0.95 }), [[1.99, 2.01], [1.99, 2.76], [3.61, 2.76], [3.61, 2.01]]],
    ])("leaves out the side that is taken: %s", (_, other, expected) => {
      expect(around({ furniture: [desk(), other] }, { ...front, endX: 3.4 }).points!.map(([x, y]) => [x, y])).toEqual(expected);
    });
  });

  it("goes round the wing of a corner desk, either way", () => {
    const right = around({ furniture: [desk({ width: 1.6, height: 1.4, deskShape: "cornerRight" })] }, strip({ startX: 2, startY: 3, endX: 3, endY: 3 }));
    expect(resolveStripCorners(right.laid!)).toHaveLength(6);
    // Along the run, into the hollow, out along the wing and back by its far side.
    expect(right.points!.map(([x, y]) => [x, y])).toEqual([[1.99, 2.01], [1.99, 2.71], [2.934, 2.71], [2.991, 2.733], [3.014, 2.79], [3.014, 3.41], [3.61, 3.41], [3.61, 2.01]]);
    const left = around({ furniture: [desk({ width: 1.6, height: 1.4, deskShape: "cornerLeft" })] }, strip({ startX: 3.6, startY: 3, endX: 2.6, endY: 3 }));
    expect(left.points!.map(([x, y]) => [Number((5.6 - x!).toFixed(3)), y])).toEqual(right.points!.map(([x, y]) => [x, y]));
  });

  it("keeps out of the top along a curved front", () => {
    const { points } = around({ furniture: [desk({ deskShape: "curved" })] }, front);
    expect(points).toHaveLength(9);
    expect(Math.min(...points!.slice(1, -1).map(([, y]) => y!))).toBe(2.663);
  });
});

describe("a strip laid in front of a bookshelf", () => {
  const before = strip({ startX: 2, startY: 2.6, endX: 3, endY: 2.6 });

  it("runs to and fro along its boards, up a side between two, from the end the strip starts at", () => {
    const { kind, points } = around({ furniture: [shelf()] }, before);
    expect(kind).toBe("shelf");
    expect(points!.map(([x]) => x)).toEqual([2.02, 2.98, 2.98, 2.02, 2.02, 2.98, 2.98, 2.02]);
    expect(new Set(points!.map(([, y]) => y))).toEqual(new Set([2.335]));
    const heights = points!.map(([, , z]) => z!);
    expect(heights[0]).toBe(heights[1]);
    expect(heights[2]! - heights[1]!).toBeCloseTo(0.347, 2);
    expect(around({ furniture: [shelf()] }, { ...before, startX: 3, endX: 2 }).points![0]![0]).toBe(2.98);
  });

  it("takes as many boards as eight corners reach, the lowest ones", () => {
    const tall = around({ furniture: [shelf({ topMeters: 3 })], dimensions: { widthMeters: 6, depthMeters: 5, heightMeters: 3.2 } }, before);
    expect(resolveStripCorners(tall.laid!)).toHaveLength(8);
    expect(tall.points![0]![2]).toBeLessThan(0.5);
    const low = around({ furniture: [shelf({ topMeters: 0.7 })] }, before);
    expect(low.laid!.corners).toBeNull();
    expect(low.points).toHaveLength(2);
  });
});

describe("the offer", () => {
  const pieces = [
    ...[[0.8, 0.5], [1.6, 0.75], [2.4, 1]].map(([width, height]) => desk({ width, height })),
    ...(["curved", "cornerLeft", "cornerRight"] as const).flatMap((deskShape) => [[1.2, 1], [1.6, 1.4], [2.4, 1.8]].map(([width, height]) => desk({ width, height, deskShape }))),
    ...[[0.4, 0.25], [1, 0.32], [2.2, 0.36]].flatMap(([width, height]) => [0.6, 1.8, 2.5].map((topMeters) => shelf({ width, height, topMeters }))),
  ];

  it.each([0, 30, 90, 180, 270])("is never outside the room nor past eight corners, for any piece turned by %s degrees", (rotation) => {
    for (const piece of pieces) {
      for (const [x, y] of [[0, 0], [2, 2], [6 - piece.width, 5 - piece.height], [0, 5 - piece.height]] as const) {
        const item = { ...piece, x, y, rotation };
        const mid = { x: x + piece.width / 2, y: y + piece.height / 2 };
        const { config, laid } = around({ furniture: [item] }, strip({ startX: mid.x - 0.4, startY: mid.y, endX: mid.x + 0.4, endY: mid.y }));
        if (x === 2) expect(laid).toBeDefined();
        if (!laid) continue;
        expect(resolveStripCorners(laid).length).toBeLessThanOrEqual(8);
        expect(insideRoom(stripPoints(laid), config)).toBe(true);
      }
    }
  });

  it("is the one piece the strip lies along, and none out of reach", () => {
    const furniture = [desk({ x: 2, y: 0 }), shelf({ x: 4, y: 0 })];
    expect(around({ furniture, structures: [door({ x: 1 })] }, strip({ startX: 2.1, startY: 0.8, endX: 3.5, endY: 0.8 })).kind).toBe("desk");
    expect(around({ furniture, structures: [door({ x: 1 })] }, strip({ startX: 4.1, startY: 0.5, endX: 4.9, endY: 0.5 })).kind).toBe("shelf");
    expect(around({ furniture, structures: [door({ x: 1 })] }, strip({ startX: 0.6, startY: 0.1, endX: 1.4, endY: 0.1 })).kind).toBe("door");
    expect(around({ furniture }, strip({ startX: 2, startY: 3, endX: 4, endY: 3 })).kind).toBeUndefined();
    expect(around({}, strip()).kind).toBeUndefined();
  });

  it("goes once the strip lies so, whichever end it starts from", () => {
    const { config, laid } = around({ furniture: [shelf()] }, strip({ startX: 2, startY: 2.6, endX: 3, endY: 2.6 }));
    expect(stripAround(laid!, config)).toBeNull();
    const desked = around({ furniture: [desk()] }, strip({ startX: 2, startY: 2.9, endX: 3.6, endY: 2.9 }));
    const { startX, startY, endX, endY, corners, ...rest } = desked.laid!;
    expect(stripAround({ ...rest, startX: endX, startY: endY, endX: startX, endY: startY, corners: [...corners!].reverse() }, desked.config)).toBeNull();
    // A corner moved since, it is offered again.
    expect(stripAround({ ...desked.laid!, corners: [{ x: 1.8, y: 2.9 }, corners![1]!] }, desked.config)?.kind).toBe("desk");
  });

  it("knows a strip laid round another piece and carried here, from one shaped by hand", () => {
    const [one, other] = [desk({ x: 0.5, y: 1 }), desk({ id: "u", x: 3.5, y: 3, width: 1.8 })];
    const furniture = [one, other, shelf({ x: 4, y: 0.6 })];
    const { config, laid } = around({ furniture }, strip({ startX: 0.5, startY: 1.9, endX: 2.1, endY: 1.9 }));
    const at = (x: number, y: number, over = {}) => stripAround({ ...translateStrip(laid!, x, y), ...over }, config);
    expect(at(2.95, 2)).toMatchObject({ kind: "desk", fromOther: true });
    expect(at(3.6, -0.3)).toMatchObject({ kind: "shelf", fromOther: true });
    // Raised on the way it is the same shape.
    expect(at(2.95, 2, { mountHeightMeters: 1 })).toMatchObject({ fromOther: true });
    // Only a little off its own desk, or with a corner moved since.
    expect(at(0.1, 0.1)).toMatchObject({ kind: "desk", fromOther: false });
    const [a, b] = translateStrip(laid!, 2.95, 2).corners!;
    expect(at(2.95, 2, { corners: [a, { ...b!, y: b!.y + 0.1 }] })).toMatchObject({ kind: "desk", fromOther: false });
  });

  it("is not made for a table to eat at, nor for a wardrobe", () => {
    for (const item of [desk({ variant: "dining" }), shelf({ variant: "wardrobe" })]) {
      expect(around({ furniture: [item] }, strip({ startX: 2, startY: 2.5, endX: 3, endY: 2.5 })).kind).toBeUndefined();
    }
  });
});
