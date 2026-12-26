import { Box3, OrthographicCamera, Vector3 } from "three";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_ROOM_MAP, type FurniturePlacement, type RoomMapConfig } from "@/shared/contracts/roomMap";

import type { Pickable } from "../../../model/picking";
import { buildRoomScene } from "../../roomScene";
import { EDIT_KIT } from "../editKit";
import { hasOnIt, remodelled, screenBox, SETTLE_MS, settleNewModel } from "../newModel";

const CHAIR: FurniturePlacement = { id: "c", type: "chair", variant: "armchair", x: 1, y: 1, width: 0.8, height: 0.8 };
const roomOf = (...furniture: FurniturePlacement[]): RoomMapConfig => ({ ...DEFAULT_ROOM_MAP, furniture });
const build = (config: RoomMapConfig) => buildRoomScene(config, { lambert: true, shadows: false });
const camera = () => {
  const made = new OrthographicCamera(-4, 4, 3, -3, 0.1, 100);
  made.position.set(5, 5, 5);
  made.lookAt(0, 0, 0);
  made.updateMatrixWorld();
  return made;
};

afterEach(() => document.body.replaceChildren());

function settle(was: RoomMapConfig, config: RoomMapConfig) {
  const canvas = document.createElement("canvas");
  Object.defineProperties(canvas, { clientWidth: { value: 800 }, clientHeight: { value: 600 } });
  document.body.append(canvas);
  const after = build(config);
  const drawOld = vi.fn<() => void>();
  const morph = settleNewModel(EDIT_KIT, { was, config, before: build(was), after, camera: camera(), canvas, drawOld });
  return { morph, after, drawOld, stills: () => document.querySelectorAll("canvas").length - 1 };
}

describe("which pieces have another model", () => {
  it("names those picked anew, not one moved, painted, resized, added or taken away", () => {
    const was = roomOf(CHAIR, { ...CHAIR, id: "d" }, { ...CHAIR, id: "gone" });
    const now = roomOf({ ...CHAIR, variant: "office", width: 0.65 }, { ...CHAIR, id: "d", x: 2, tone: "sage", width: 0.9 }, { ...CHAIR, id: "new", variant: "stool" });
    expect(remodelled(was, now)).toEqual(["furniture-c"]);
  });

  it("counts a desk's shape and legs", () => {
    const desk: FurniturePlacement = { id: "k", type: "table", variant: "desk", x: 0, y: 0, width: 1.6, height: 0.8 };
    expect(remodelled(roomOf(desk), roomOf({ ...desk, deskLegs: "lift" }))).toEqual(["furniture-k"]);
  });
});

describe("what stands on a piece", () => {
  const desk: Pickable = { id: "desk", kind: "furniture", centre: { x: 0, y: 0.37, z: 0 }, half: [0.8, 0.37, 0.4], angle: Math.PI / 2 };
  const at = (kind: Pickable["kind"], x: number, y: number, z: number): Pickable => ({ id: "o", kind, centre: { x, y, z }, half: [0.1, 0.1, 0.1], angle: 0 });
  it("is found by its place, turned desk and all, locked or not", () => {
    expect(hasOnIt(desk, [desk, at("furniture", 0, 0.84, 0.7)])).toBe(true);
    expect(hasOnIt(desk, [desk, at("furniture", 0.7, 0.84, 0)])).toBe(false);
  });
  it("is a lamp by its lit part, which stands off what carries it, and no lamp over the desk", () => {
    expect(hasOnIt(desk, [at("light", 0, 1.15, 0)])).toBe(true);
    expect(hasOnIt(desk, [at("light", 0, 1.9, 0)])).toBe(false);
  });
  it("is not what stands under it or beside it", () => {
    expect(hasOnIt(desk, [at("furniture", 0, 0.1, 0.3), at("furniture", 2, 0.84, 0)])).toBe(false);
  });
});

describe("the still of the old model", () => {
  it("is as large as the piece and its shadow, and stays inside the canvas", () => {
    const { pickables } = build(roomOf(CHAIR));
    const box = screenBox(pickables, camera(), 800, 600, new Vector3());
    expect(box.width).toBeGreaterThan(60);
    expect(box.width).toBeLessThan(400);
    const cut = screenBox([{ id: "far", kind: "furniture", centre: { x: -4, y: 0, z: 4 }, half: [1, 1, 1], angle: 0 }], camera(), 800, 600, new Vector3());
    expect(cut.x).toBe(0);
    expect(cut.x + cut.width).toBeLessThanOrEqual(800);
  });
});

describe("a new model that settles", () => {
  it("draws the old room once, comes up to its size and leaves nothing behind", () => {
    const { morph, after, drawOld, stills } = settle(roomOf(CHAIR), roomOf({ ...CHAIR, variant: "office" }));
    expect(drawOld).toHaveBeenCalledTimes(1);
    expect(stills()).toBe(1);
    // The room's canvas fades in by its stylesheet, and would drag the still's own fade out behind it.
    expect((document.querySelectorAll("canvas")[1] as HTMLCanvasElement).style.transition).toBe("none");
    const standing = after.scene.children.length;
    let now = 0;
    while (morph!.step(now) && now < 2000) now += 16;
    expect(now).toBeGreaterThanOrEqual(SETTLE_MS);
    expect(now).toBeLessThan(SETTLE_MS + 40);
    expect(stills()).toBe(0);
    // The piece was out of the merged room while it grew.
    expect(after.scene.children.length).toBe(standing - 1);
  });

  // From the floor, a computer on a desk came up through its top.
  it("comes up from where it stands", () => {
    const table: FurniturePlacement = { id: "t", type: "table", variant: "desk", x: 1, y: 1, width: 1.6, height: 0.8 };
    const computer: FurniturePlacement = { id: "c", type: "other", variant: "computer", x: 1.2, y: 1.2, width: 0.2, height: 0.4 };
    const { after } = settle(roomOf(table, computer), roomOf(table, { ...computer, variant: "speaker" }));
    const foot = after.pickables.find(({ id }) => id === "furniture-c")!;
    const bottom = foot.centre.y - foot.half[1];
    expect(bottom).toBeGreaterThan(0.5);
    const lifted = after.scene.children[after.scene.children.length - 1]!;
    lifted.updateMatrixWorld(true);
    expect(new Box3().setFromObject(lifted, true).min.y).toBeCloseTo(bottom, 2);
  });

  it("is whole at once when it is cut short, as a hand on the piece does", () => {
    const { morph, stills } = settle(roomOf(CHAIR), roomOf({ ...CHAIR, variant: "office" }));
    morph!.step(0);
    morph!.finish();
    expect(stills()).toBe(0);
    expect(morph!.step(16)).toBe(false);
  });

  it("starts nothing for a piece that only moved", () => {
    const { morph, drawOld } = settle(roomOf(CHAIR), roomOf({ ...CHAIR, x: 2 }));
    expect(morph).toBeNull();
    expect(drawOld).not.toHaveBeenCalled();
  });
});
