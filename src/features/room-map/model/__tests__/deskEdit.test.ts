import { describe, expect, it } from "vitest";

import { coveredPieces, deskPlan } from "@/features/room-view/model/deskPlan";
import { screenHold } from "@/features/room-view/model/screenHold";
import { DEFAULT_ROOM_MAP, DESK_SHAPES, type DeskShape, type FurniturePlacement, type RoomMapConfig } from "@/shared/contracts/roomMap";

import { roomMapReducer, initialRoomMapState } from "../../state/roomMapReducer";
import { deskEdited, furnitureEdited, joinedDesk, reshapeDesk } from "../deskEdit";
import { ROOM_TEMPLATES } from "../roomTemplates";

const piece = (id: string, type: FurniturePlacement["type"], x: number, y: number, width: number, height: number, over: Partial<FurniturePlacement> = {}): FurniturePlacement => ({ id, type, x, y, width, height, ...over });
const desk = (over: Partial<FurniturePlacement> = {}) => piece("d", "table", 2, 0, 1.4, 0.7, { variant: "desk", ...over });
const room = (furniture: FurniturePlacement[], over: Partial<RoomMapConfig> = {}): RoomMapConfig => ({ ...DEFAULT_ROOM_MAP, dimensions: { widthMeters: 6, depthMeters: 5, heightMeters: 2.6 }, furniture, ...over });
/** The screen's middle at `x`, on the desk at the TV wall. */
const monitor = (x: number, over: Partial<NonNullable<RoomMapConfig["tvAnchor"]>> = {}) => ({ x: Math.round((x - 0.3) * 1000) / 1000, y: 0.12, width: 0.6, height: 0.05, screenKind: "monitor" as const, ...over });

const shaped = (config: RoomMapConfig, shape: DeskShape, id = "d") => {
  const item = config.furniture.find((f) => f.id === id)!;
  const { patch, joined } = reshapeDesk(config, item, shape);
  const after = { ...item, ...patch };
  return { after, joined, right: after.x + after.width, wing: deskPlan(after.width, after.height, shape).wingW };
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
    expect(reshapeDesk(room([corner]), corner, "straight").patch).toEqual({ variant: "desk", deskShape: undefined, x: 2, y: 0, width: 1.6, height: 0.7 });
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
      const after = { ...item, ...reshapeDesk(room([item]), item, shape).patch };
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

  it("leaves both computer templates' pieces clear of the wing", () => {
    const gaming = ROOM_TEMPLATES.find((t) => t.id === "gaming")!.config();
    for (const shape of ["cornerLeft", "cornerRight"] as const) {
      const { after } = shaped(gaming, shape, "desk-main");
      for (const part of coveredPieces(after)) {
        for (const f of gaming.furniture.filter((o) => o.id !== "desk-main" && o.type !== "rug" && !(o.type === "chair" && part.y === 0))) {
          const apart = f.x + f.width <= part.x + 0.021 || part.x + part.width <= f.x + 0.021 || f.y + f.height <= part.y + 0.021 || part.y + part.height <= f.y + 0.021;
          expect(apart, `${shape} ${f.id}`).toBe(true);
        }
      }
    }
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

  it("goes and comes back in one step each", () => {
    const { patch, joined } = reshapeDesk(config, config.furniture[1]!, "cornerLeft");
    const before = { ...initialRoomMapState(), config };
    const one = roomMapReducer(before, { type: "apply", patch: (cfg) => deskEdited(cfg, "d", patch, { remove: joined!.id }) });
    expect(one.config.furniture.map((f) => f.id)).toEqual(["d"]);
    expect(roomMapReducer(one, { type: "undo" }).config).toEqual(config);
    const { x, y, width, height } = config.furniture[1]!;
    const two = roomMapReducer(one, { type: "apply", patch: (cfg) => deskEdited(cfg, "d", { x, y, width, height, deskShape: undefined }, { add: joined! }) });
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

  it("leaves the screen for any other piece, and any other edit of the desk", () => {
    const config = room([desk(), piece("s", "storage", 0, 3, 1, 0.4)], { tvAnchor: monitor(2.7, { mountHeightMeters: 1.1 }) });
    expect(furnitureEdited(config, "s", { topMeters: 1.5 }).tvAnchor).toBeUndefined();
    expect(furnitureEdited(config, "d", { width: 1.6 }).tvAnchor).toBeUndefined();
    expect(furnitureEdited(config, "gone", { width: 1.6 })).toEqual({});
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
