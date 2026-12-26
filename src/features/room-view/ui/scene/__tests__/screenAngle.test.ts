// What the room draws of a screen with an angle, against the file the Rust side sorts its lamps by.
import { Box3, type BufferAttribute, Matrix4, type Mesh, type Object3D, Vector3 } from "three";
import { describe, expect, it } from "vitest";

import fixture from "@/shared/contracts/__tests__/fixtures/screenAngle.json";
import { DEFAULT_ROOM_MAP, type FurniturePlacement, resolveScreenRotation, type RoomMapConfig, type TvAnchorPlacement, withScreenRotation } from "@/shared/contracts/roomMap";

import { classifyFurniture } from "../../../model/furnitureModel";
import { facingFoot, middleOf } from "../../../model/screenFrame";
import { screenHold } from "../../../model/screenHold";
import { buildRoomScene, disposeScene } from "../../roomScene";
import * as accents from "../accents";
import { furnitureParts } from "../furniture";
import type { Part } from "../parts";
import { buildScreen, type ScreenBuild } from "../screen";

const { turned, stored } = fixture;
const monitorAt = (rotation: number): TvAnchorPlacement => withScreenRotation(turned.monitor as TvAnchorPlacement, rotation);
const roomOf = (tvAnchor: TvAnchorPlacement, over: Partial<RoomMapConfig> = {}): RoomMapConfig => ({ ...DEFAULT_ROOM_MAP, dimensions: turned.dimensions, tvAnchor, ...over });
const built = (config: RoomMapConfig): ScreenBuild => buildScreen(config, classifyFurniture(config), accents)!;

/** A plan point of the scene's `(x, z)`. */
const onPlan = ({ x, z }: Vector3, { dimensions: { widthMeters: w, depthMeters: d } }: RoomMapConfig) => ({ x: x + w / 2, y: z + d / 2 });
/** Where the picture's lower left and right corners are, by its own `uv`. */
function pictureEnds(screen: ScreenBuild, config: RoomMapConfig) {
  screen.panel.updateMatrixWorld(true);
  const { geometry } = screen.panel;
  const [at, uv] = [geometry.getAttribute("position") as BufferAttribute, geometry.getAttribute("uv")];
  const end = (u: number) => {
    const i = Array.from({ length: at.count }, (_, k) => k).find((k) => uv.getX(k) === u && uv.getY(k) === 0)!;
    return onPlan(new Vector3().fromBufferAttribute(at, i).applyMatrix4(screen.panel.matrixWorld), config);
  };
  return { left: end(0), right: end(1) };
}
const boxOf = (object: Object3D) => {
  object.updateMatrixWorld(true);
  return new Box3().setFromObject(object);
};

describe("a screen's angle", () => {
  it.each(stored)("read from a file that holds $rotation, faces $faces", ({ rotation, faces }) => {
    expect(resolveScreenRotation({ rotation })).toBeCloseTo(faces, 6);
  });

  it("is written only where it does not face the room, from 0 up to 360", () => {
    const tv = turned.monitor as TvAnchorPlacement;
    for (const none of [180, 540, -180, 180 + 1e-9, Number.NaN]) expect(withScreenRotation({ ...tv, rotation: 90 }, none)).toEqual(tv);
    expect([0, 360, -90, 269.9999999999].map((degrees) => withScreenRotation(tv, degrees).rotation)).toEqual([0, 0, 270, 270]);
  });

  it.each(turned.cases)("$name, has its picture's left and right where the lamps are sorted by", ({ rotation, lamps }) => {
    const config = roomOf(monitorAt(rotation));
    const { left, right } = pictureEnds(built(config), config);
    const middle = middleOf(config.tvAnchor!);
    const way = { x: right.x - left.x, y: right.y - left.y };
    const long = Math.hypot(way.x, way.y);
    lamps.forEach(({ across }, i) => {
      const lamp = turned.lamps[i]!;
      const drawn = ((lamp.x - middle.x) * way.x + (lamp.y - middle.y) * way.y) / long / (turned.monitor.width / 2);
      expect(drawn, lamp.lamp).toBeCloseTo(across, 4);
      // And so does whatever is asked of the screen's own frame.
      expect((facingFoot(config.tvAnchor!)(lamp).x - middle.x) / (turned.monitor.width / 2)).toBeCloseTo(across, 4);
    });
  });

  it.each(turned.cases)("$name, lies where a second monitor there does", ({ rotation }) => {
    const config = roomOf(monitorAt(rotation));
    const { x, y } = middleOf(config.tvAnchor!);
    const second: FurniturePlacement = { id: "m", type: "other", variant: "monitor", x: x - 0.3, y: y - 0.1, width: 0.6, height: 0.2, rotation, topMeters: 1.02 + (0.6 * 9) / 32 };
    const own = furnitureParts(second, classifyFurniture({ ...config, tvAnchor: undefined, furniture: [second] }).get("m")!, accents).filter((part) => part.finish !== "glass");
    const place = new Matrix4().makeTranslation(x - 2, 0, y - 2.5).multiply(new Matrix4().makeRotationY((-rotation * Math.PI) / 180));
    for (const { geometry } of own) geometry.applyMatrix4(place);
    const spans = (parts: readonly Part[]) =>
      parts.map(({ geometry }) => new Box3().setFromBufferAttribute(geometry.getAttribute("position") as BufferAttribute)).map(({ min, max }) => [...min.toArray(), ...max.toArray()]);
    const there = spans(built(config).parts);
    expect(own).toHaveLength(there.length);
    for (const span of spans(own)) expect(there.some((other) => other.every((v, i) => Math.abs(v - span[i]!) < 1e-4)), `${span}`).toBe(true);
  });
});

describe("a TV flat on a wall", () => {
  const on = { front: [1.4, 0, 180], right: [3.36, 2.46, 270], back: [1.4, 4.92, 0], left: [-0.56, 2.46, 90] } as const;
  const hung = (wall: keyof typeof on, over: Partial<TvAnchorPlacement> = {}) => {
    const [x, y, rotation] = on[wall];
    return withScreenRotation({ x, y, width: 1.2, height: 0.08, screenKind: "tv", mountHeightMeters: 1.5, ...over }, over.rotation ?? rotation);
  };
  const behind = { stripId: "s", startX: 1.4, startY: 0.04, endX: 2.6, endY: 0.04, ledCount: 60 };
  const walls = Object.keys(on) as (keyof typeof on)[];

  it.each(walls)("hangs there, 4 cm before it, its light on that wall and its back not through it: %s", (wall) => {
    const tv = hung(wall);
    const { x, y } = middleOf(tv);
    const strip = wall === "front" || wall === "back" ? { ...behind, startY: y, endY: y } : { ...behind, startX: x, endX: x, startY: y - 0.6, endY: y + 0.6 };
    const config = roomOf(tv, { usbStrips: [strip] });
    const hold = screenHold(config)!;
    expect(hold.by).toBe("wall");
    expect(hold.toWall).toBeCloseTo(0.04);
    const screen = built(config);
    expect(screen.layout.backlight).not.toBeNull();
    const glow = screen.spill({ width: 4, top: 2 });
    const box = boxOf(glow);
    const face = { front: -2.5, right: 2, back: 2.5, left: -2 }[wall];
    const reached = { front: box.min.z, right: box.max.x, back: box.max.z, left: box.min.x }[wall];
    expect(Math.abs(reached - face)).toBeLessThan(0.013);
    const room = new Box3(new Vector3(-2, 0, -2.5), new Vector3(2, 2.5, 2.5)).expandByScalar(3e-3);
    const drawn = new Box3();
    for (const { geometry } of screen.parts) drawn.union(new Box3().setFromBufferAttribute(geometry.getAttribute("position") as BufferAttribute));
    expect(room.clone().union(drawn)).toEqual(room);
    expect(room.clone().union(box)).toEqual(room);
  });

  it("stands on its own with no light on a wall that runs at another angle", () => {
    const config = roomOf(hung("right", { rotation: 250, x: 3 }), { usbStrips: [{ ...behind, startX: 3.6, endX: 3.6, startY: 1.9, endY: 3.1 }] });
    expect(screenHold(config)!).toMatchObject({ by: "column", toWall: Number.POSITIVE_INFINITY });
    expect(built(config).layout.backlight).toBeNull();
  });

  // One with no angle goes by the TV wall alone: hung there by this rule, old rooms were drawn anew.
  it("hangs on an L's inner wall once it has the angle of one, and stands before it as it did without", () => {
    const footprint = [[0, 0], [4, 0], [4, 2], [2.4, 2], [2.4, 5], [0, 5]].map(([x, y]) => ({ x: x!, y: y! }));
    const inner = (rotation: number) => screenHold(roomOf(withScreenRotation({ x: 2.6, y: 1.92, width: 1.2, height: 0.08, screenKind: "tv", mountHeightMeters: 1.5 }, rotation), { footprint }))!.by;
    expect([inner(0), inner(180)]).toEqual(["wall", "column"]);
  });

  it("is picked, marked and shaded where it hangs, its strip with it", () => {
    const config = roomOf(hung("right"), { usbStrips: [{ ...behind, startX: 3.96, endX: 3.96, startY: 1.9, endY: 3.1 }] });
    const room = buildRoomScene(config, { shadows: false, lambert: true, accents });
    const angles = room.pickables.filter(({ id }) => id === "tv" || id === "usb-s").map(({ angle }) => (angle * 180) / Math.PI);
    expect(angles).toEqual([expect.closeTo(90), expect.closeTo(90)]);
    const lifted = room.lift("tv")!;
    const glass = (room.scene.children as Mesh[]).length;
    expect(glass).toBeGreaterThan(0);
    lifted.turnTo(-Math.PI / 2);
    lifted.moveTo(0, -2.46);
    const panel = boxOf(room.scene.getObjectByProperty("type", "Group")!);
    // Carried to the front wall and turned to it, it is as wide along that as it is.
    expect(panel.max.x - panel.min.x).toBeGreaterThan(1.1);
    disposeScene(room.scene);
  });
});

describe("a desk under a turned screen", () => {
  const desk = (rotation: number, over: Partial<FurniturePlacement> = {}): FurniturePlacement => ({ id: "d", type: "table", variant: "desk", x: 2.85, y: 2.15, width: 1.6, height: 0.7, rotation, ...over });
  const at = (rotation: number, faces: number, over: Partial<FurniturePlacement> = {}) => roomOf(withScreenRotation({ x: 3.56, y: 2.475, width: 0.6, height: 0.05, screenKind: "monitor" }, faces), { furniture: [desk(rotation, over)] });
  const builtAs = (config: RoomMapConfig) => furnitureParts(config.furniture[0]!, classifyFurniture(config).get("d")!, accents).map(({ geometry }) => [...(geometry.getAttribute("position") as BufferAttribute).array]);

  it("is built for who the screen faces along each wall, and for who sits at its back where the screen is there", () => {
    // The desk about the middle of the screen, so that this is over the same spot of the top at each turn.
    const on = (rotation: number, faces: number) => builtAs(at(rotation, faces, { x: 3.06, y: 2.15 })).flat();
    const same = (one: number[], other: number[]) => one.length === other.length && one.every((v, i) => Math.abs(v - other[i]!) < 1e-5);
    const front = on(0, 180);
    for (const [rotation, faces] of [[90, 270], [270, 90], [180, 0]] as const) expect(same(on(rotation, faces), front), `${rotation}`).toBe(true);
    expect(same(on(270, 270), on(180, 180))).toBe(true);
    expect(same(on(270, 270), front)).toBe(false);
  });

  it("has its drawers there too", () => {
    const look = (rotation: number, faces: number) => {
      const model = classifyFurniture(at(rotation, faces, { deskLegs: "drawers" })).get("d")!;
      return model.kind === "desk" && model.look?.flipped === true;
    };
    expect([look(90, 270), look(180, 0), look(270, 270)]).toEqual([false, false, true]);
  });
});
