import { describe, expect, it } from "vitest";

import { autoScreenKind, classifyFurniture } from "@/features/room-view/model/furnitureModel";
import { ridersOf } from "@/features/room-view/model/riders";
import { DEFAULT_ROOM_MAP, type FurniturePlacement, type RoomMapConfig, type TvAnchorPlacement } from "@/shared/contracts/roomMap";

import { placedAt, turnedBy } from "../carryLanding";
import { deskEdited, furnitureEdited, reshapeDesk } from "../deskEdit";
import { moveGroup } from "../groupMove";
import { EVERY_ROOM } from "./fixtures/showroom";

const desk: FurniturePlacement = { id: "d", type: "table", variant: "desk", x: 2, y: 0, width: 1.6, height: 0.7 };
const second = (over: Partial<FurniturePlacement> = {}): FurniturePlacement => ({ id: "m", type: "other", variant: "monitor", x: 2.9, y: 0.14, width: 0.6, height: 0.2, rotation: 200, ...over });
const first = (over: Partial<TvAnchorPlacement> = {}): TvAnchorPlacement => ({ x: 2.2, y: 0.115, width: 0.6, height: 0.05, screenKind: "monitor", ...over });
const room = (furniture: FurniturePlacement[] = [desk, second()], over: Partial<RoomMapConfig> = {}): RoomMapConfig => ({
  ...DEFAULT_ROOM_MAP,
  dimensions: { widthMeters: 6, depthMeters: 5, heightMeters: 2.6 },
  tvAnchor: first(),
  furniture,
  ...over,
});
const after = (config: RoomMapConfig, patch: Partial<RoomMapConfig> | null) => ({ ...config, ...patch }).furniture.find((f) => f.id === "m")!;
const middle = (f: FurniturePlacement) => [f.x + f.width / 2, f.y + f.height / 2];
const ctx = { hueAreaId: null };

describe("a second monitor on a desk", () => {
  it("is carried and stepped with the desk, beside the followed one, unless it is locked", () => {
    const config = room();
    expect(ridersOf(config, new Set(["furniture-d"])).sort()).toEqual(["furniture-m", "tv"]);
    expect(after(config, placedAt(config, "furniture-d", 2.5, 1, ctx))).toMatchObject({ x: 3.4, y: 1.14, rotation: 200 });
    expect(after(config, moveGroup(config, new Set(["furniture-d", ...ridersOf(config, new Set(["furniture-d"]))]), null, 0.1, 0.2))).toMatchObject({ x: 3, y: 0.34 });
    const still = room([desk, second({ locked: true })]);
    expect(after(still, placedAt(still, "furniture-d", 2.5, 1, ctx))).toMatchObject({ x: 2.9, y: 0.14 });
  });

  it("goes round with the desk, and turns by as much", () => {
    const config = room([{ ...desk, y: 2 }, second({ y: 2.14 })], { tvAnchor: first({ y: 2.115 }) });
    const turned = after(config, turnedBy(config, "furniture-d", 90));
    expect(turned.rotation).toBe(290);
    // 40 cm to the right of the desk's middle, now as far before it.
    expect(middle(turned)[0]).toBeCloseTo(2.8 + 0.11);
    expect(middle(turned)[1]).toBeCloseTo(2.35 + 0.4);
  });

  it("goes up with a raised desk, a height of its own kept as it is", () => {
    const config = room([desk, second({ topMeters: 0.6 })]);
    const raised = { ...config, ...furnitureEdited(config, "d", { topMeters: 1.1 }) };
    expect(classifyFurniture(raised).get("m")).toMatchObject({ base: 1.1 });
    expect(after(raised, null).topMeters).toBe(0.6);
  });

  it("slides onto what is left of a desk that is made another shape", () => {
    const corner: FurniturePlacement = { ...desk, height: 1.4, deskShape: "cornerRight" };
    const config = room([corner, second({ x: 2.95, y: 1, rotation: 270 })]);
    const made = reshapeDesk(config, corner, "straight")!;
    const now = { ...config, ...deskEdited(config, "d", made.patch, { put: made.moved, screen: made.screen }) };
    expect(classifyFurniture(now).get("m")).toMatchObject({ on: "furniture-d" });
    expect(after(now, null).rotation).toBe(270);
  });

  it("stands in the way of no wing", () => {
    const wingOf = (furniture: FurniturePlacement[]) => reshapeDesk(room(furniture, { tvAnchor: first({ x: 2.7 }) }), desk, "cornerRight")!.patch;
    expect(wingOf([desk, second({ x: 3.3 })])).toEqual(wingOf([desk]));
  });

  // The unturned box keeps its left edge, which pushed a turned panel along the desk as it grew.
  it("grows about its middle, and is sized where a handle leaves it", () => {
    const config = room();
    const grown = after(config, furnitureEdited(config, "m", { width: 0.8, screenAspect: "21:9" }));
    expect([grown.width, ...middle(grown)]).toEqual([0.8, ...middle(second())].map((v) => expect.closeTo(v, 6)));
    expect(after(config, furnitureEdited(config, "m", { x: 2.7, y: 0.2, width: 0.8, height: 0.2 }))).toMatchObject({ x: 2.7, y: 0.2 });
  });
});

describe("a desk with a second monitor on it", () => {
  const models = (furniture: FurniturePlacement[], tvAnchor?: TvAnchorPlacement) => classifyFurniture(room(furniture, { tvAnchor }));
  const table: FurniturePlacement = { ...desk, variant: undefined };

  it("is a desk by that monitor alone, with its keyboard before it", () => {
    expect(models([table, second()]).get("d")).toEqual({ kind: "desk", screenX: null, keys: { x: expect.closeTo(0.4), turned: false } });
    expect(models([table]).get("d")).toEqual({ kind: "diningTable" });
    // Its sitter is on the side it faces.
    expect(models([table, second({ rotation: 0 })]).get("d")).toMatchObject({ keys: { turned: true } });
    expect(models([{ ...table, rotation: 180 }, second({ rotation: 0 })]).get("d")).toMatchObject({ keys: { x: expect.closeTo(-0.4), turned: false } });
  });

  it("has its keyboard before the followed one where that stands on it too", () => {
    expect(models([desk, second()], first()).get("d")).toEqual({ kind: "desk", screenX: expect.closeTo(-0.3) });
  });

  it("keeps another model it was given", () => {
    expect(models([{ ...table, variant: "dining" }, second()]).get("d")).toEqual({ kind: "diningTable" });
  });

  it("lays none on a run whose monitor is on the wing, and has its drawers at the sitter's side", () => {
    const corner: FurniturePlacement = { ...desk, height: 1.4, deskShape: "cornerRight" };
    expect(models([corner, second({ x: 2.95, y: 1, rotation: 270 })]).get("d")).not.toHaveProperty("keys");
    const chest: FurniturePlacement = { ...desk, y: 2, deskLegs: "drawers" };
    expect(models([chest, second({ y: 2.1, rotation: 0 })]).get("d")).toMatchObject({ look: { flipped: true } });
  });

  // Through the reading for a picked desk, a TV standing low over a plain table became a monitor as one was added.
  it("leaves a low TV over it a TV", () => {
    const low: TvAnchorPlacement = { x: 2.1, y: 0.1, width: 1.2, height: 0.08, mountHeightMeters: 0.8 };
    const before = room([table], { tvAnchor: low });
    expect(autoScreenKind(before)).toBe("tv");
    expect(autoScreenKind({ ...before, furniture: [table, second({ x: 3 })] })).toBe("tv");
  });

  it("changes how nothing else in a room with a screen on a desk is read", () => {
    for (const { id, config } of EVERY_ROOM) {
      const was = config();
      const tv = was.tvAnchor;
      if (!tv || autoScreenKind(was) !== "monitor") continue;
      const read = classifyFurniture(was);
      const now = new Map(classifyFurniture({ ...was, furniture: [...was.furniture, second({ x: tv.x + 0.1, y: tv.y })] }));
      now.delete("m");
      expect(now, id).toEqual(read);
    }
  });
});
