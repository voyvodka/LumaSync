import { Box3, InstancedMesh, Mesh, Vector3 } from "three";
import { afterEach, describe, expect, it } from "vitest";

import { inLamps } from "@/features/room-map/model/hueLamps";
import { DEFAULT_ROOM_MAP, type HueChannelPlacement, type HueFixture, type RoomMapConfig } from "@/shared/contracts/roomMap";

import { type LampLook, NEAREST, needsLooks } from "../../../model/lampLooks";
import { buildRoomScene, disposeScene, type RoomScene } from "../../roomScene";
import { KIT } from "../accentKit";
import { BLOOM_LAYER } from "../bloom";
import * as Looks from "../lookRoom";
import { look } from "../looks";
import type { Part } from "../parts";

const LOOKS = Object.keys(NEAREST) as LampLook[];
const PLACE = { y: 1.5, surface: 0.5, ceiling: 2.6, wall: 0.03 };

function box(parts: readonly Part[]): Box3 {
  const all = new Box3();
  for (const { geometry } of parts) {
    geometry.computeBoundingBox();
    all.union(geometry.boundingBox!);
  }
  return all;
}

describe("a look by itself", () => {
  it.each(LOOKS)("%s is whole, lit, inside the room, and names only zones it has", (kind) => {
    const { body, zones, spill, onWall } = look(KIT, kind, PLACE);
    const parts = [...body, ...zones.flat()];
    for (const { geometry } of parts) for (const name of ["position", "normal"]) expect([...geometry.getAttribute(name).array].every(Number.isFinite)).toBe(true);
    expect(zones.length).toBeGreaterThan(0);
    expect(zones.every((zone) => zone.length > 0)).toBe(true);
    const { min, max } = box(parts);
    // Behind it is the wall, over it the ceiling.
    expect(min.z).toBeGreaterThanOrEqual((onWall ? -PLACE.wall : -0.2) - 1e-6);
    expect(min.y).toBeGreaterThanOrEqual(-1e-6);
    expect(max.y).toBeLessThanOrEqual(PLACE.ceiling + 1e-6);
    for (const { from, to } of spill) expect([from < to, to <= zones.length]).toEqual([true, true]);
  });
});

const ROOM: RoomMapConfig = { ...DEFAULT_ROOM_MAP, tvAnchor: undefined, dimensions: { widthMeters: 5, depthMeters: 4, heightMeters: 2.5 } };
const lamp = (fixture: HueFixture, places: readonly (readonly [number, number, number])[], from = 0): HueChannelPlacement[] =>
  places.map(([x, y, z], i) => ({ channelIndex: from + i, channelId: from + i, lightKey: `${fixture}:${i}`, x, y, z, zOrigin: "bridge", fixture }));
const roomOf = (...lamps: HueChannelPlacement[]) => inLamps({ ...ROOM, hueChannels: lamps });

let scenes: RoomScene[] = [];
const build = (room: RoomMapConfig, options = {}) => {
  const built = buildRoomScene(room, { shadows: false, lambert: true, looks: Looks, ...options });
  scenes.push(built);
  return built;
};
afterEach(() => {
  for (const { scene } of scenes) disposeScene(scene);
  scenes = [];
});
const litOf = (room: RoomScene) => room.scene.children.filter((o): o is Mesh => o instanceof Mesh && !(o instanceof InstancedMesh) && o.layers.isEnabled(BLOOM_LAYER));
/** Where the lit parts of each colour have their middle, under a palette of red, green and blue. */
function coloured(room: RoomScene) {
  room.setMood(null, { level: 1, ambient: 1, strip: 1, daylight: 0.5 }, [0xff0000, 0x00ff00, 0x0000ff]);
  const { geometry } = litOf(room)[0]!;
  const [at, tone] = [geometry.getAttribute("position"), geometry.getAttribute("color")];
  const middle = [new Vector3(), new Vector3(), new Vector3()];
  const count = [0, 0, 0];
  for (let i = 0; i < at.count; i++) {
    const rgb = [tone.getX(i), tone.getY(i), tone.getZ(i)];
    const hue = rgb.indexOf(Math.max(...rgb));
    middle[hue]!.add(new Vector3(at.getX(i), at.getY(i), at.getZ(i)));
    count[hue]!++;
  }
  return middle.map((sum, i) => sum.divideScalar(count[i]!));
}

describe("the looks in a room", () => {
  it.each(LOOKS)("%s is one thing to press, where it is drawn, and one lit mesh that goes out", (kind) => {
    const room = build(roomOf(...lamp(kind, [[0, 0.98, 0]])));
    expect(room.pickables.filter((pick) => pick.kind === "light")).toHaveLength(1);
    const [lit] = litOf(room);
    lit!.geometry.computeBoundingBox();
    const { centre, half } = room.pickables.find((pick) => pick.kind === "light")!;
    const away = lit!.geometry.boundingBox!.getCenter(new Vector3()).sub(new Vector3(centre.x, centre.y, centre.z));
    expect(Math.abs(away.x)).toBeLessThan(half[0] + 0.01);
    expect(Math.abs(away.y)).toBeLessThan(half[1] + 0.01);
    room.setMood(null, { level: 0, ambient: 0, strip: 0, daylight: 1 });
    expect(lit!.visible).toBe(false);
  });

  it("have each channel's colour where its zone is, whichever way the lamp was laid", () => {
    const along = [[-0.1, 0.98, 0], [0, 0.98, 0], [0.1, 0.98, 0]] as const;
    const [red, , blue] = coloured(build(roomOf(...lamp("lightLines", along))));
    expect(red!.x).toBeLessThan(blue!.x);
    const [first, , last] = coloured(build(roomOf(...lamp("lightLines", [...along].reverse()))));
    expect(first!.x).toBeGreaterThan(last!.x);
    const up = [[0, 0, -0.5], [0, 0, -0.4], [0, 0, -0.3]] as const;
    const [low, , high] = coloured(build(roomOf(...lamp("glowColumn", up))));
    expect(low!.y).toBeLessThan(high!.y);
  });

  it("show each part in what its channel is sent, a dark one dark", () => {
    const room = build(roomOf(...lamp("lightLines", [[-0.1, 0.98, 0], [0, 0.98, 0], [0.1, 0.98, 0]])));
    room.setMood(0x00ff00, { level: 1, ambient: 1, strip: 1, daylight: 0.5 });
    room.setLive(new Map([["hue-0", Uint8Array.from([255, 0, 0])], ["hue-1", new Uint8Array(3)], ["hue-2", Uint8Array.from([0, 0, 255])]]), 1, 1);
    const { geometry } = litOf(room)[0]!;
    const [at, tone] = [geometry.getAttribute("position"), geometry.getAttribute("color")];
    const parts = Array.from({ length: at.count }, (_, i) => ({ x: at.getX(i), rgb: [tone.getX(i), tone.getY(i), tone.getZ(i)] }));
    const mean = (list: typeof parts) => list.reduce((sum, { x }) => sum + x, 0) / list.length;
    const [red, dark, blue] = [parts.filter(({ rgb }) => rgb[0]! > rgb[2]!), parts.filter(({ rgb }) => Math.max(...rgb) === 0), parts.filter(({ rgb }) => rgb[2]! > rgb[0]!)];
    expect(dark.length).toBeGreaterThan(0);
    expect(mean(red)).toBeLessThan(mean(dark));
    expect(mean(dark)).toBeLessThan(mean(blue));
  });

  // Of panels on the wall cut away for the camera a metre of light hung in the air.
  it("go out of sight with the wall they lie on, and are not pressed there", () => {
    const room = build(roomOf(...lamp("hexPanels", [[0, 0.98, 0.3]]), ...lamp("glowColumn", [[0, 0.8, -0.5]], 5)));
    const [lit] = litOf(room);
    const seen = () => {
      const at = lit!.geometry.getAttribute("position");
      return Array.from({ length: at.count }, (_, i) => Math.hypot(at.getX(i), at.getY(i), at.getZ(i))).filter((away) => away > 0).length;
    };
    const pressed = () => room.pickables.filter((pick) => pick.kind === "light" && !pick.hidden).map(({ id }) => id);
    room.cutWalls(new Vector3(0.3, 0, 1).normalize());
    const whole = seen();
    expect(pressed()).toEqual(["hue-0", "hue-5"]);
    room.cutWalls(new Vector3(0.3, 0, -1).normalize());
    expect(seen()).toBeLessThan(whole / 1.2);
    expect(seen()).toBeGreaterThan(0);
    expect(pressed()).toEqual(["hue-5"]);
    room.cutWalls(new Vector3(0.3, 0, 1).normalize());
    expect(seen()).toBe(whole);
    expect(pressed()).toEqual(["hue-0", "hue-5"]);
  });

  it("leave a rope to its zones where those say how it runs", () => {
    expect(litOf(build(roomOf(...lamp("neonRope", [[-0.3, 0.98, 0], [0, 0.98, 0], [0.3, 0.98, 0]]))))).toEqual([]);
    expect(litOf(build(roomOf(...lamp("neonRope", [[0, 0.98, 0], [0, 0.98, 0]]))))).toHaveLength(1);
    expect(litOf(build(roomOf(...lamp("neonRope", [[0, 0.98, -0.6], [0, 0.98, 0], [0, 0.98, 0.5]])))), "straight up").toEqual([]);
    expect(litOf(build(roomOf(...lamp("neonRope", [[0, 0.98, 0], [0.3, 0.98, 0], [0, 0.98, 0]])))), "a ring").toEqual([]);
  });

  it("shine by all their channels where they have more of them than parts", () => {
    const room = build(roomOf(...lamp("ceilingPanel", [[-0.1, 0, 1], [0, 0, 1], [0.1, 0, 1]])));
    room.setMood(null, { level: 1, ambient: 1, strip: 1, daylight: 0.5 }, [0xff0000, 0x00ff00, 0x0000ff]);
    const tone = litOf(room)[0]!.geometry.getAttribute("color");
    expect(Math.min(tone.getX(0), tone.getY(0), tone.getZ(0))).toBeGreaterThan(0.05);
  });

  it("are the nearest fixture there is while their chunk is not to be had, and nothing without light from above", () => {
    const room = roomOf(...lamp("neonRope", [[0, 0.98, 0]]), ...lamp("ceilingPanel", [[0.3, 0, 1]], 5));
    expect(litOf(build(room, { looks: undefined }))).toEqual([]);
    expect(build(room, { looks: undefined }).pickables).toHaveLength(2);
    expect(litOf(build(room, { calm: true }))).toEqual([]);
  });

  it("are asked for by a fixture that was picked, or that the bridge says", () => {
    const plain = roomOf({ ...lamp("bulb", [[0, 0, 0]])[0]!, fixture: undefined });
    expect(needsLooks(plain, new Map())).toBe(false);
    expect(needsLooks(plain, new Map([[0, "ceilingPanel"]]))).toBe(true);
    expect(needsLooks(roomOf(...lamp("hexPanels", [[0, 0, 0]])), new Map())).toBe(true);
    expect(needsLooks(roomOf(...lamp("bulb", [[0, 0, 0]])), new Map([[0, "ceilingPanel"]]))).toBe(false);
  });
});
