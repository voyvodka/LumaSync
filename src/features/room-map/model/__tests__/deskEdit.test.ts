import { describe, expect, it } from "vitest";

import { coveredPieces, deskPlan } from "@/features/room-view/model/deskPlan";
import { classifyFurniture, pieceAt } from "@/features/room-view/model/furnitureModel";
import { screenHold } from "@/features/room-view/model/screenHold";
import { DEFAULT_ROOM_MAP, DESK_SHAPES, type DeskShape, type FurniturePlacement, type RoomMapConfig } from "@/shared/contracts/roomMap";

import { roomMapReducer, initialRoomMapState } from "../../state/roomMapReducer";
import { deskEdited, furnitureEdited, joinedDesk, reshapeDesk } from "../deskEdit";
import { slidInside } from "../pieceGeometry";
import { ROOM_TEMPLATES } from "../roomTemplates";

const piece = (id: string, type: FurniturePlacement["type"], x: number, y: number, width: number, height: number, over: Partial<FurniturePlacement> = {}): FurniturePlacement => ({ id, type, x, y, width, height, ...over });
const desk = (over: Partial<FurniturePlacement> = {}) => piece("d", "table", 2, 0, 1.4, 0.7, { variant: "desk", ...over });
const room = (furniture: FurniturePlacement[], over: Partial<RoomMapConfig> = {}): RoomMapConfig => ({ ...DEFAULT_ROOM_MAP, dimensions: { widthMeters: 6, depthMeters: 5, heightMeters: 2.6 }, furniture, ...over });
/** The screen's middle at `x`, on the desk at the TV wall. */
const monitor = (x: number, over: Partial<NonNullable<RoomMapConfig["tvAnchor"]>> = {}) => ({ x: Math.round((x - 0.3) * 1000) / 1000, y: 0.12, width: 0.6, height: 0.05, screenKind: "monitor" as const, ...over });

const shaped = (config: RoomMapConfig, shape: DeskShape, id = "d") => {
  const item = config.furniture.find((f) => f.id === id)!;
  const { patch, joined, moved } = reshapeDesk(config, item, shape)!;
  const after = { ...item, ...patch };
  return { after, joined, moved, right: after.x + after.width, wing: deskPlan(after.width, after.height, shape).wingW };
};

describe("reshapeDesk", () => {
  it("grows a wing outward, clear of who sits at the screen, and leaves the desk's other end and its back", () => {
    const right = shaped(room([desk()], { tvAnchor: monitor(2.7) }), "cornerRight");
    expect(right.after).toMatchObject({ variant: "desk", deskShape: "cornerRight", x: 2, y: 0, height: 1.4 });
    expect(right.right - right.wing - 2.7).toBeGreaterThanOrEqual(0.35 - 1e-3);
    const left = shaped(room([desk()], { tvAnchor: monitor(2.7) }), "cornerLeft");
    expect(left.right).toBeCloseTo(3.4);
    expect(2.7 - left.after.x - left.wing).toBeGreaterThanOrEqual(0.35 - 1e-3);
  });

  it("keeps the wing off the chair, wider than the knees are", () => {
    const chair = piece("c", "chair", 2.2, 0.75, 1.0, 0.6, { variant: "office" });
    const { right, wing } = shaped(room([desk(), chair], { tvAnchor: monitor(2.7) }), "cornerRight");
    expect(right - wing).toBeGreaterThanOrEqual(3.2);
  });

  it("stops at the wall and at the next piece, and never at a rug or a computer", () => {
    expect(shaped(room([desk({ x: 4.4 })], { tvAnchor: monitor(5.1) }), "cornerRight").right).toBeLessThanOrEqual(6);
    const shelf = piece("s", "storage", 3.5, 0, 0.8, 0.32);
    expect(shaped(room([desk(), shelf], { tvAnchor: monitor(2.7) }), "cornerRight").right).toBeLessThanOrEqual(3.5 + 1e-6);
    const flat = [piece("r", "rug", 3.4, 0, 2, 2), piece("pc", "other", 3.45, 0, 0.22, 0.45, { variant: "computer" })];
    expect(shaped(room([desk(), ...flat], { tvAnchor: monitor(3.1) }), "cornerRight").right).toBeGreaterThan(3.6);
  });

  it("comes no further into the room than what stands before the wing", () => {
    const bed = piece("b", "bed", 3.0, 1.2, 1.6, 2.05);
    const { after } = shaped(room([desk(), bed], { tvAnchor: monitor(2.7) }), "cornerRight");
    expect(after.height).toBeCloseTo(1.18);
    // The same bed off to the side of the wing is in nobody's way.
    expect(shaped(room([desk(), { ...bed, x: 0 }], { tvAnchor: monitor(2.7) }), "cornerRight").after.height).toBe(1.4);
  });

  it("takes a small desk up to what a curve needs, and leaves a larger one its size", () => {
    expect(shaped(room([desk({ width: 0.8, height: 0.45 })]), "curved").after).toMatchObject({ width: 0.9, height: 0.55 });
    expect(shaped(room([desk()]), "curved").after).toMatchObject({ x: 2, y: 0, width: 1.4, height: 0.7 });
  });

  it("goes back to straight at its run's depth, the back edge where it was", () => {
    const corner = desk({ width: 1.6, height: 1.4, deskShape: "cornerLeft" });
    expect(reshapeDesk(room([corner]), corner, "straight")!.patch).toEqual({ variant: "desk", deskShape: undefined, x: 2, y: 0, width: 1.6, height: 0.7 });
  });

  it("swaps the wing's side about who sits there", () => {
    const corner = desk({ width: 1.8, height: 1.4, deskShape: "cornerLeft" });
    const { after } = shaped(room([corner], { tvAnchor: monitor(3.1) }), "cornerRight");
    // The screen was 1.10 m from the left end and is now that far from the right one.
    expect(after.x + after.width - 3.1).toBeCloseTo(1.1);
  });

  it.each([0, 90, 180, 270])("keeps the back edge where it was, turned by %i degrees", (rotation) => {
    const item = desk({ x: 2.4, y: 2, width: 1.2, height: 0.5, rotation });
    const a = (rotation * Math.PI) / 180;
    const back = (f: FurniturePlacement) => -Math.sin(a) * (f.x + f.width / 2) + Math.cos(a) * (f.y + f.height / 2) - f.height / 2;
    for (const shape of Object.values(DESK_SHAPES)) {
      const after = { ...item, ...reshapeDesk(room([item]), item, shape)!.patch };
      expect(after.rotation).toBe(rotation);
      expect(back(after)).toBeCloseTo(back(item), 2);
    }
  });

  it("faces a desk turned about under the screen to its sitter, its box where it was", () => {
    const { after } = shaped(room([desk({ rotation: 180 })], { tvAnchor: monitor(2.7) }), "curved");
    expect(after).toMatchObject({ x: 2, y: 0, width: 1.4, height: 0.7 });
    expect(after.rotation).toBeUndefined();
  });

  it("stays inside a room too small for it", () => {
    const small = room([desk({ x: 0, width: 1.2 })], { dimensions: { widthMeters: 1.5, depthMeters: 1.2, heightMeters: 2.4 } });
    const { after } = shaped(small, "cornerRight");
    expect(after.x).toBeGreaterThanOrEqual(0);
    expect(after.x + after.width).toBeLessThanOrEqual(1.5);
    expect(after.y + after.height).toBeLessThanOrEqual(1.2);
  });

  it.each(["gaming", "ldesk"])("leaves the %s template's pieces clear of the wing, one way and then the other", (id) => {
    const template = ROOM_TEMPLATES.find((t) => t.id === id)!.config();
    for (const [first, shape] of [["straight", "cornerLeft"], ["straight", "cornerRight"], ["cornerLeft", "cornerRight"], ["cornerRight", "cornerLeft"]] as const) {
      const stored = shaped(template, first, "desk-main").after;
      const config = { ...template, furniture: template.furniture.map((f) => (f.id === "desk-main" ? stored : f)) };
      const { after } = shaped(config, shape, "desk-main");
      for (const part of coveredPieces(after)) {
        for (const f of config.furniture.filter((o) => o.id !== "desk-main" && o.type !== "rug" && !(o.type === "chair" && part.y === 0))) {
          const apart = f.x + f.width <= part.x + 0.021 || part.x + part.width <= f.x + 0.021 || f.y + f.height <= part.y + 0.021 || part.y + part.height <= f.y + 0.021;
          expect(apart, `${first} to ${shape}: ${f.id}`).toBe(true);
        }
      }
    }
  });
});

/** How much of `f` the desk's own top or its wing lies over, the shallower way. */
const over = (after: FurniturePlacement, f: { x: number; y: number; width: number; height: number }) =>
  Math.max(...coveredPieces(after).map((part) => Math.min(part.x + part.width - f.x, f.x + f.width - part.x, part.y + part.height - f.y, f.y + f.height - part.y)));

describe("reshapeDesk — where there is no room", () => {
  it("swaps the wing's side no further than the piece there and the wall", () => {
    const corner = desk({ width: 1.8, height: 1.4, deskShape: "cornerLeft" });
    const shelf = piece("s", "storage", 3.9, 0, 0.8, 0.32);
    const { after, right } = shaped(room([corner, shelf], { tvAnchor: monitor(3.1) }), "cornerRight");
    expect(right).toBeLessThanOrEqual(3.9 + 1e-6);
    expect(after.y).toBe(0);
    // Slid along by the room's edge it was no longer about its sitter.
    const atWall = shaped(room([{ ...corner, x: 4.1 }], { tvAnchor: monitor(5.2) }), "cornerRight");
    expect(atWall.right).toBeLessThanOrEqual(6);
    expect(atWall.after.x).toBeGreaterThanOrEqual(4.1);
  });

  it("takes in the desk at the side the wing is swapped to", () => {
    const corner = desk({ width: 1.8, height: 1.4, deskShape: "cornerLeft" });
    const side = piece("side", "table", 3.8, 0, 0.6, 1.5, { variant: "desk" });
    const { after, joined, right } = shaped(room([corner, side], { tvAnchor: monitor(3.1) }), "cornerRight");
    expect(joined?.id).toBe("side");
    expect(right).toBeCloseTo(4.4);
    expect(after.height).toBeCloseTo(1.5);
  });

  it("has none for a corner that would lie over the next desk", () => {
    // The two desks an L was set up from: the one that looks like the wing has a wall and the other beside it.
    const pair = room([piece("side", "table", 0, 0, 0.6, 1.3, { variant: "desk" }), desk({ x: 0.6 })], { tvAnchor: monitor(1.3) });
    for (const shape of ["cornerLeft", "cornerRight"] as const) expect(reshapeDesk(pair, pair.furniture[0]!, shape)).toBeNull();
    const bed = piece("b", "bed", 1, 0.8, 4, 2);
    expect(reshapeDesk(room([desk(), bed], { tvAnchor: monitor(2.7) }), desk(), "cornerRight")).toBeNull();
  });

  it("comes no further than an inner wall, or the wall the desk faces, its back where it was", () => {
    const footprint = [{ x: 0, y: 0 }, { x: 6, y: 0 }, { x: 6, y: 1.15 }, { x: 3, y: 1.15 }, { x: 3, y: 5 }, { x: 0, y: 5 }];
    const inner = shaped(room([desk()], { tvAnchor: monitor(2.7), footprint }), "cornerRight").after;
    expect([inner.y, inner.height]).toEqual([0, expect.closeTo(1.15)]);
    const facing = desk({ y: 3.8 });
    const { after } = shaped(room([facing]), "cornerRight");
    expect([after.y, after.height]).toEqual([3.8, expect.closeTo(1.2)]);
  });

  it("stops at a column", () => {
    const column = { id: "c", kind: "column" as const, x: 3.7, y: 0.5, width: 0.3, depth: 0.3 };
    const config = room([desk()], { tvAnchor: monitor(3.1), structures: [column] });
    expect(over(shaped(config, "cornerRight").after, { x: 3.55, y: 0.35, width: 0.3, height: 0.3 })).toBeLessThanOrEqual(1e-6);
    const before = { ...column, x: 3.2, y: 1.4 };
    expect(shaped({ ...config, tvAnchor: monitor(2.7), structures: [before] }, "cornerRight").after.height).toBeLessThanOrEqual(1.25);
  });

  it("lies over nothing it did not before, wherever the desk and one piece stand", () => {
    let corners = 0;
    for (const x of [0, 1.3, 4.6]) {
      for (const y of [0, 1.6, 4.3]) {
        for (const deskShape of [undefined, "cornerLeft", "cornerRight"] as const) {
          const item = desk({ x, y, ...(deskShape && { deskShape, width: 1.8, height: 1.3 }) });
          for (const px of [0, 0.7, 1.9, 2.7, 3.4, 5]) {
            for (const py of [0, 0.9, 1.5, 2.6, 4]) {
              const other = piece("o", "storage", px, py, 0.8, 0.45);
              if (item.x + item.width > 6 || item.y + item.height > 5 || over(item, other) > 1e-6) continue;
              for (const shape of ["cornerLeft", "cornerRight"] as const) {
                const made = shape === deskShape ? null : reshapeDesk(room([item, other]), item, shape);
                if (!made) continue;
                corners++;
                const after = { ...item, ...made.patch };
                const where = `${deskShape} at ${x},${y} to ${shape} by ${px},${py}`;
                expect(over(after, other), where).toBeLessThanOrEqual(0.021);
                expect([after.x >= 0, after.x + after.width <= 6, after.y, after.y + after.height <= 5], where).toEqual([true, true, y, true]);
              }
            }
          }
        }
      }
    }
    expect(corners).toBeGreaterThan(200);
  });
});

/** A point of `f`'s own frame, from its middle, on the plan. */
const planOf = (f: FurniturePlacement, x: number, y: number): [number, number] => {
  const a = ((f.rotation ?? 0) * Math.PI) / 180;
  return [f.x + f.width / 2 + x * Math.cos(a) - y * Math.sin(a), f.y + f.height / 2 + x * Math.sin(a) + y * Math.cos(a)];
};
/** Whether the plan point is on the desk, further in than `by`; a negative one takes in as much round it. */
const isOn = (item: FurniturePlacement, px: number, py: number, by: number) =>
  coveredPieces(item).some((part) => {
    const a = ((part.rotation ?? 0) * Math.PI) / 180;
    const [dx, dy] = [px - part.x - part.width / 2, py - part.y - part.height / 2];
    return Math.abs(dx * Math.cos(a) + dy * Math.sin(a)) < part.width / 2 - by && Math.abs(-dx * Math.sin(a) + dy * Math.cos(a)) < part.height / 2 - by;
  });
/** Whether `after` lies over more than a rounded 2 cm of `f` that `before` did not. */
const liesOverMore = (before: FurniturePlacement, after: FurniturePlacement, f: FurniturePlacement) => {
  const IN = 0.0215;
  const steps = (length: number) => Array.from({ length: 13 }, (_, i) => (length / 2 - IN) * (i / 6 - 1));
  return steps(f.width).some((x) => steps(f.height).some((y) => {
    const [px, py] = planOf(f, x, y);
    return isOn(after, px, py, IN) && !isOn(before, px, py, -IN);
  }));
};

describe("reshapeDesk — a corner wherever the desk stands", () => {
  // Each neighbour by its middle from the desk's, in the desk's frame, for one 1.4 × 0.7 m: some apart, some
  // flush and some a little over it.
  const shelf = (x: number, y: number, rotation = 0) => ({ type: "storage" as const, x, y, w: 0.8, h: 0.32, rotation });
  const bed = (x: number, y: number, rotation = 0) => ({ type: "bed" as const, x, y, w: 1.6, h: 2, rotation });
  const chair = (x: number, y: number) => ({ type: "chair" as const, x, y, w: 0.55, h: 0.55, rotation: 0 });
  const ROUND = [
    [],
    ...[0, 0.02, 0.03, 0.05, 0.12].map((under) => [shelf(1.1 - under, -0.19)]),
    ...[0, 0.03, 0.1].map((under) => [shelf(-1.1 + under, -0.19), chair(0, 0.5)]),
    ...[0, 0.03, 0.4].map((off) => [bed(0.6, 1.35 - 0.03 + off)]),
    [shelf(1.3, 0.3, 30), bed(-1.6, 0.9, 75)],
    [shelf(1.05, 0.45, 90), shelf(-1.2, 0.5)],
    [chair(-0.4, 0.45), chair(0.5, 0.45)],
    [chair(0.5, 0.3), shelf(1.6, -0.1), bed(0.4, 2)],
  ];

  it("lies over no more than it did, moves neither its back nor its other end, and is the same in any order", () => {
    let [corners, none] = [0, 0];
    for (const rotation of [0, 17, 45, 90, 135, 180, 200, 270, 318]) {
      for (const x of [0, 1, 2.3, 4.6]) {
        for (const y of [0, 0.4, 2.1, 4.3]) {
          const item = slidInside(desk({ x, y, rotation }), { width: 6, depth: 5 });
          for (const [i, set] of ROUND.entries()) {
            const pieces = set.map((n, k) => {
              const [cx, cy] = planOf(item, n.x, n.y);
              return piece(`n${k}`, n.type, cx - n.w / 2, cy - n.h / 2, n.w, n.h, { rotation: (n.rotation + rotation) % 360 });
            });
            for (const shape of ["cornerLeft", "cornerRight"] as const) {
              const made = reshapeDesk(room([item, ...pieces]), item, shape);
              const where = `${shape} at ${x},${y} turned ${rotation}, round ${i}`;
              if (pieces.length > 1) expect(reshapeDesk(room([...[...pieces].reverse(), item]), item, shape)?.patch, where).toEqual(made?.patch);
              if (!made) {
                none++;
                continue;
              }
              corners++;
              const after = { ...item, ...made.patch };
              // The run may come out over the chair drawn up to it; the wing may not.
              const lying = pieces.filter((f) => liesOverMore(item, f.type === "chair" ? coveredPieces(after)[1]! : after, f));
              expect(lying.map((f) => f.id), where).toEqual([]);
              const end = shape === "cornerLeft" ? 1 : -1;
              const [was, is] = [item, after].map((f) => planOf(f, (end * f.width) / 2, -f.height / 2));
              expect(Math.hypot(is![0] - was![0], is![1] - was![1]), where).toBeLessThan(0.005);
              for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
                const [px, py] = planOf(after, (sx * after.width) / 2, (sy * after.height) / 2);
                expect(Math.min(px, 6 - px, py, 5 - py), where).toBeGreaterThan(-0.002);
              }
            }
          }
        }
      }
    }
    expect(corners).toBeGreaterThan(1000);
    expect(none).toBeGreaterThan(200);
  });

  it("covers no more of a shelf pushed under the desk's end, nor comes over a bed pushed under its front", () => {
    for (const under of [0.02, 0.03, 0.05]) {
      const pushed = piece("s", "storage", 3.4 - under, 0, 0.8, 0.32);
      const { right } = shaped(room([desk(), pushed], { tvAnchor: monitor(2.7) }), "cornerRight");
      expect(right).toBeLessThanOrEqual(3.42 + 1e-6);
      const under3 = piece("b", "bed", 2.4, 0.7 - under, 1.6, 2);
      expect(reshapeDesk(room([desk(), under3], { tvAnchor: monitor(2.7) }), desk(), "cornerRight")).toBeNull();
    }
  });

  it("clears every chair at the desk, whichever was put there first", () => {
    const wide = desk({ width: 1.8 });
    const chairs = [2.1, 3.1].map((x, i) => piece(`c${i}`, "chair", x - 0.275, 0.6, 0.55, 0.55));
    for (const pair of [chairs, [...chairs].reverse()]) {
      const { right, wing } = shaped(room([wide, ...pair], { tvAnchor: monitor(2.1) }), "cornerRight");
      expect(right - wing).toBeGreaterThanOrEqual(3.375);
    }
  });

  it("leaves the end away from the wing where it is, with a wall or a piece at the other", () => {
    const atWall = shaped(room([desk({ x: 4.6 })]), "cornerRight").after;
    expect([atWall.x, atWall.width]).toEqual([4.6, 1.4]);
    const low = desk({ width: 1, x: 5 });
    expect(reshapeDesk(room([low]), low, "cornerRight")).toBeNull();
  });

  it("mirrors a corner no further than what stands at the end the wing leaves", () => {
    const corner = desk({ width: 1.8, height: 1.4, deskShape: "cornerLeft" });
    const other = piece("s", "storage", 1.2, 0, 0.7, 0.4);
    // Mirrored about a screen near its left end it would come 0.80 m out there.
    const { after } = shaped(room([corner, other], { tvAnchor: monitor(2.5) }), "cornerRight");
    expect(after.x).toBeCloseTo(1.9);
  });

  it("is less deep where only that clears what stands before it", () => {
    const narrow = desk({ width: 1 });
    const before = piece("s", "storage", 3, 1.1, 1, 0.5);
    const { after } = shaped(room([narrow, before]), "cornerRight");
    expect(after.height).toBeCloseTo(1.08);
    expect(after.width).toBeGreaterThanOrEqual(1.2);
  });

  it("has none where its deeper run would lie over what stands before the desk", () => {
    const shallow = desk({ height: 0.4 });
    const before = piece("s", "storage", 1.8, 0.42, 0.6, 0.4);
    expect(reshapeDesk(room([shallow, before], { tvAnchor: monitor(2.9) }), shallow, "cornerRight")).toBeNull();
    // A chair there is drawn up to it, and gives way.
    const drawnUp = piece("c", "chair", 2.1, 0.42, 0.55, 0.55);
    expect(reshapeDesk(room([shallow, drawnUp], { tvAnchor: monitor(2.4) }), shallow, "cornerRight")).not.toBeNull();
  });

  it("goes on past its end behind what stands before it and past that end alike", () => {
    const bed = piece("b", "bed", 2.9, 1.2, 1.6, 2);
    const { after, right, wing } = shaped(room([desk(), bed], { tvAnchor: monitor(2.7) }), "cornerRight");
    expect(right - wing).toBeGreaterThanOrEqual(3.05 - 1e-3);
    expect(after.height).toBeCloseTo(1.18);
  });

  it("has none for one turned about under the screen whose run would come over what stood in its open corner", () => {
    const turned = desk({ width: 1.8, height: 1.4, rotation: 180, deskShape: "cornerLeft" });
    const tvAnchor = monitor(3.5);
    const inside = piece("s", "storage", 2.1, 0.1, 0.8, 0.3);
    expect(reshapeDesk(room([turned], { tvAnchor }), turned, "cornerRight")).not.toBeNull();
    expect(reshapeDesk(room([turned, inside], { tvAnchor }), turned, "cornerRight")).toBeNull();
  });

  it("mirrors no corner too small for its wing, which is drawn straight", () => {
    const shrunk = desk({ deskShape: "cornerRight" });
    expect(shaped(room([shrunk], { tvAnchor: monitor(2.5) }), "cornerLeft").right).toBeCloseTo(3.4);
  });

  it("takes in no desk its wing could not come as far as", () => {
    const side = piece("side", "table", 1.4, 0, 0.6, 1.6, { variant: "desk" });
    const config = room([side, desk()], { tvAnchor: monitor(2.7) });
    expect(shaped(config, "cornerLeft").joined?.id).toBe("side");
    const pushedIn = piece("b", "bed", 0.4, 1.3, 1.6, 2);
    expect(reshapeDesk({ ...config, furniture: [...config.furniture, pushedIn] }, desk(), "cornerLeft")?.joined ?? null).toBeNull();
  });
});

describe("reshapeDesk — what stands on the desk", () => {
  const speaker = (x: number, y: number, over: Partial<FurniturePlacement> = {}) => piece("sp", "other", x - 0.085, y - 0.1, 0.17, 0.2, { variant: "speaker", ...over });
  const standsOn = (config: RoomMapConfig, shape: DeskShape) => {
    const made = reshapeDesk(config, config.furniture.find((f) => f.id === "d")!, shape)!;
    const next = { ...config, ...deskEdited(config, "d", made.patch, { remove: made.joined?.id, put: made.moved }) };
    const sp = next.furniture.find((f) => f.id === "sp")!;
    return { made, sp, on: pieceAt(next.furniture, classifyFurniture(next), sp.x + sp.width / 2, sp.y + sp.height / 2)?.item.id ?? null };
  };
  const main = desk({ x: 0.8 });
  const deep = piece("side", "table", 0, 0, 0.8, 1.6, { variant: "desk" });

  it("covers a joined desk as far as it came into the room", () => {
    const { made, on, sp } = standsOn(room([main, deep, speaker(0.3, 1.5)], { tvAnchor: monitor(1.5) }), "cornerLeft");
    expect(made.joined?.id).toBe("side");
    expect(made.patch.height).toBeCloseTo(1.6);
    expect(on).toBe("d");
    expect(sp).toEqual(speaker(0.3, 1.5));
  });

  it("takes along what stood on the part that goes: a wide desk's inner side, a deep one's front, a wing", () => {
    const inner = standsOn(room([main, deep, speaker(0.7, 1.4)], { tvAnchor: monitor(1.5) }), "cornerLeft");
    expect(inner.on).toBe("d");
    expect(inner.sp.x + inner.sp.width).toBeCloseTo(deskPlan(2.2, 1.6, "cornerLeft").wingW);
    expect(inner.sp.y).toBeCloseTo(1.3);
    expect(standsOn(room([desk({ height: 1 }), speaker(2.2, 0.85)], { tvAnchor: monitor(2.7) }), "cornerRight").on).toBe("d");
    expect(standsOn(room([desk({ width: 1.8, height: 1.4, deskShape: "cornerLeft" }), speaker(2.2, 1.2)]), "straight").on).toBe("d");
    // Locked, it stays where it was put.
    expect(standsOn(room([desk({ height: 1 }), speaker(2.2, 0.85, { locked: true })], { tvAnchor: monitor(2.7) }), "cornerRight").made.moved).toEqual([]);
  });

  it("puts two that lose their place side by side, the same whichever was put there first", () => {
    const pair = [speaker(2.1, 0.5, { id: "a" }), speaker(2.1, 0.78), speaker(2.1, 0.8, { id: "z" })];
    const ends = [pair, [...pair].reverse()].map((order) => {
      const config = room([desk({ height: 1 }), ...order], { tvAnchor: monitor(2.7) });
      const { made } = standsOn(config, "cornerRight");
      const next = { ...config, ...deskEdited(config, "d", made.patch, { put: made.moved }) };
      return next.furniture.filter((f) => f.type === "other").sort((a, b) => a.id.localeCompare(b.id));
    });
    expect(ends[1]).toEqual(ends[0]);
    const [a, b, c] = ends[0]!;
    expect(a).toEqual(pair[0]);
    for (const [one, two] of [[a, b], [a, c], [b, c]] as const) expect(Math.abs(one!.x - two!.x) >= 0.17 || Math.abs(one!.y - two!.y) >= 0.2).toBe(true);
  });

  describe("the screen on a wing that goes", () => {
    const corner = desk({ width: 1.8, height: 1.5, deskShape: "cornerLeft" });
    const tv = { ...monitor(2.3), y: 1.175 };
    const strip = { stripId: "s", startX: 2.05, startY: 1.2, endX: 2.55, endY: 1.2, ledCount: 30 };
    const onWing = room([corner], { tvAnchor: tv, usbStrips: [strip] as RoomMapConfig["usbStrips"] });
    const after = (config: RoomMapConfig, shape: DeskShape) => {
      const made = reshapeDesk(config, corner, shape)!;
      const state = roomMapReducer({ ...initialRoomMapState(), config }, { type: "apply", patch: (cfg) => deskEdited(cfg, "d", made.patch, { put: made.moved, screen: made.screen }) });
      return state;
    };

    it.each(["straight", "curved", "cornerRight"] as const)("goes to the back of the run, its strip behind it: %s", (shape) => {
      const state = after(onWing, shape);
      const hold = screenHold(state.config)!;
      expect(hold.desk?.id).toBe("d");
      expect([hold.x, hold.y]).toEqual([expect.closeTo(2.3), expect.closeTo(0.14)]);
      expect(state.config.usbStrips[0]).toMatchObject({ startY: expect.closeTo(0.14), endY: expect.closeTo(0.14) });
      expect(roomMapReducer(state, { type: "undo" }).config).toEqual(onWing);
    });

    it("stays where it is locked, and where the desk is still under it", () => {
      expect(reshapeDesk({ ...onWing, tvAnchor: { ...tv, locked: true } }, corner, "straight")!.screen).toBeNull();
      expect(reshapeDesk({ ...onWing, tvAnchor: monitor(2.9) }, corner, "straight")!.screen).toBeNull();
    });
  });

  it("says that a Hue light on a strip that goes would have no top", () => {
    const light = { channelIndex: 0, x: (2.2 / 6) * 2 - 1, y: 1 - (0.85 / 5) * 2, z: (0.8 / 2.6) * 2 - 1, zOrigin: "user" as const };
    const config = room([desk({ height: 1 })], { tvAnchor: monitor(2.7), hueChannels: [light] });
    expect(reshapeDesk(config, config.furniture[0]!, "cornerRight")!.strands).toBe(true);
    expect(reshapeDesk(config, config.furniture[0]!, "curved")!.strands).toBe(false);
  });

  it("leaves alone a desk with a Hue light on the part that would go, and one no wing covers", () => {
    const config = room([main, deep], { tvAnchor: monitor(1.5) });
    const light = (x: number, y: number) => ({ channelIndex: 0, x: (x / 6) * 2 - 1, y: 1 - (y / 5) * 2, z: (0.8 / 2.6) * 2 - 1, zOrigin: "user" as const });
    const withLight = (x: number) => reshapeDesk({ ...config, hueChannels: [light(x, 1.4)] }, main, "cornerLeft");
    expect(withLight(0.3)?.joined?.id).toBe("side");
    expect(withLight(0.75)?.joined ?? null).toBeNull();
    const wide = piece("side", "table", 0.4, 0, 1.6, 0.85, { variant: "desk" });
    expect(joinedDesk(room([wide, desk()]), desk(), "cornerLeft")).toBeNull();
  });
});

describe("a desk joined at the wing's side", () => {
  const side = (over: Partial<FurniturePlacement> = {}) => piece("side", "table", 1.4, 0, 0.6, 1.3, { variant: "desk", ...over });
  const config = room([side(), desk()], { tvAnchor: monitor(2.7) });

  it("is taken in, and the corner reaches as far as the two did", () => {
    const { after, joined, right } = shaped(config, "cornerLeft");
    expect(joined?.id).toBe("side");
    expect(after.x).toBeCloseTo(1.4);
    expect(right).toBeCloseTo(3.4);
    expect(shaped(config, "cornerRight").joined).toBeNull();
  });

  it("is left where it is locked, at another height, shaped, apart or no desk", () => {
    const others = [side({ locked: true }), side({ topMeters: 1.1 }), side({ deskShape: "curved" }), side({ x: 1.2 }), side({ variant: "dining" }), side({ height: 0.7 })];
    for (const other of others) expect(joinedDesk(room([other, desk()], { tvAnchor: monitor(2.7) }), desk(), "cornerLeft")).toBeNull();
  });

  it("is taken in by a desk turned about under the screen as by one that was not", () => {
    const turned = room([side(), desk({ rotation: 180 })], { tvAnchor: monitor(2.7) });
    expect(shaped(turned, "cornerLeft").joined?.id).toBe("side");
    expect(joinedDesk(turned, turned.furniture[1]!, "cornerLeft")?.id).toBe("side");
    expect(joinedDesk(turned, turned.furniture[1]!, "cornerRight")).toBeNull();
  });

  it("goes and comes back in one step each", () => {
    const { patch, joined } = reshapeDesk(config, config.furniture[1]!, "cornerLeft")!;
    const before = { ...initialRoomMapState(), config };
    const one = roomMapReducer(before, { type: "apply", patch: (cfg) => deskEdited(cfg, "d", patch, { remove: joined!.id }) });
    expect(one.config.furniture.map((f) => f.id)).toEqual(["d"]);
    expect(roomMapReducer(one, { type: "undo" }).config).toEqual(config);
    const { x, y, width, height } = config.furniture[1]!;
    const two = roomMapReducer(one, { type: "apply", patch: (cfg) => deskEdited(cfg, "d", { x, y, width, height, deskShape: undefined }, { put: [joined!] }) });
    expect(two.config.furniture.map((f) => f.id).sort()).toEqual(["d", "side"]);
    expect(two.config.furniture.find((f) => f.id === "d")).toMatchObject({ x, y, width, height });
    expect(two.past).toHaveLength(2);
  });
});

describe("furnitureEdited — a desk raised", () => {
  const gap = (config: RoomMapConfig) => screenHold(config)!.gap;
  const at = (mountHeightMeters: number | undefined) => room([desk()], { tvAnchor: monitor(2.7, { mountHeightMeters }) });

  it("takes along the monitor on it, its height stored or its own", () => {
    for (const mount of [1.1, undefined]) {
      const config = at(mount);
      const up = { ...config, ...furnitureEdited(config, "d", { topMeters: 1.155 }) };
      expect(gap(up)).toBeCloseTo(gap(config));
      expect(up.tvAnchor!.mountHeightMeters).toBe(mount === undefined ? undefined : 1.5);
      const down = { ...up, ...furnitureEdited(up, "d", { topMeters: undefined }) };
      expect(gap(down)).toBeCloseTo(gap(config));
    }
  });

  it("leaves a locked monitor where it was put", () => {
    const config = room([desk()], { tvAnchor: monitor(2.7, { mountHeightMeters: 1.1, locked: true }) });
    expect(furnitureEdited(config, "d", { topMeters: 1.1 }).tvAnchor).toBeUndefined();
  });

  it("leaves the screen for any other piece, and any other edit of the desk", () => {
    const config = room([desk(), piece("s", "storage", 0, 3, 1, 0.4)], { tvAnchor: monitor(2.7, { mountHeightMeters: 1.1 }) });
    expect(furnitureEdited(config, "s", { topMeters: 1.5 }).tvAnchor).toBeUndefined();
    expect(furnitureEdited(config, "d", { width: 1.6 }).tvAnchor).toBeUndefined();
    expect(furnitureEdited(config, "gone", { width: 1.6 })).toEqual({});
  });

  it("gives the monitor its height back after a height the room has no place for", () => {
    const config = at(1.1);
    const up = { ...config, ...furnitureEdited(config, "d", { topMeters: 2.5 }) };
    expect(up.tvAnchor!.mountHeightMeters).toBeLessThanOrEqual(2.6);
    expect({ ...up, ...furnitureEdited(up, "d", { topMeters: undefined }) }.tvAnchor!.mountHeightMeters).toBe(1.1);
    // One that stays over the top is stopped at the ceiling.
    const high = at(2.5);
    expect(furnitureEdited(high, "d", { topMeters: 0.955 }).tvAnchor!.mountHeightMeters).toBe(2.6);
  });

  it("leaves a stored height finer than a millimetre as it is, with no rise", () => {
    const config = { ...at(1.10004), furniture: [desk({ topMeters: 0.8 })] };
    expect(furnitureEdited(config, "d", { topMeters: 0.8 }).tvAnchor!.mountHeightMeters).toBe(1.10004);
  });

  // Each step is made from where the drag began, so a step with no rise left the monitor at the one before's.
  it("puts the monitor back when a drag of the height comes back to where it began", () => {
    const config = { ...at(1.1), furniture: [desk({ topMeters: 0.8 })] };
    const step = (state: ReturnType<typeof initialRoomMapState>, topMeters: number, t: number) =>
      roomMapReducer(state, { type: "apply", patch: (_cfg, base) => furnitureEdited(base, "d", { topMeters }), gesture: { key: "furniture:d:topMeters", at: t, continued: true } });
    let state = step({ ...initialRoomMapState(), config }, 1.0, 0);
    expect(state.config.tvAnchor!.mountHeightMeters).toBeCloseTo(1.3);
    state = step(state, 1.2, 50);
    expect(state.config.tvAnchor!.mountHeightMeters).toBeCloseTo(1.5);
    expect(state.past).toHaveLength(1);
    state = step(state, 0.8, 100);
    expect(state.config.tvAnchor!.mountHeightMeters).toBeCloseTo(1.1);
    expect(state.past).toHaveLength(0);
  });
});
