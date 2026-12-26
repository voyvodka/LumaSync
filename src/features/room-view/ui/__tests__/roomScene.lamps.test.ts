import { type InstancedMesh, LineSegments, type Object3D, type PointLight, type SpotLight, Matrix4, Vector3 } from "three";
import { afterEach, describe, expect, it } from "vitest";

import { everySegment, inLamps, storedRoom, withSegments } from "@/features/room-map/model/hueLamps";
import { broughtTogether } from "@/features/room-map/model/lampTogether";
import { DEFAULT_ROOM_MAP, type HueChannelPlacement, type HueFixture, type RoomMapConfig } from "@/shared/contracts/roomMap";

import { pickObject } from "../../model/picking";
import { pieceNudges } from "../../model/pieceNudge";
import { hueChannelScenePoint } from "../../model/roomSpace";
import { buildRoomScene, disposeScene, type RoomScene } from "../roomScene";

const OPTIONS = { shadows: false, lambert: true };

type Place = readonly [number, number, number];
const lamp = (key: string, fixture: HueFixture, places: readonly Place[]): HueChannelPlacement[] =>
  places.map(([x, y, z], i) => ({ channelIndex: i, channelId: i, lightKey: `${key}:${i}`, x, y, z, zOrigin: "bridge", fixture }));
const roomOf = (...lamps: HueChannelPlacement[][]): RoomMapConfig =>
  inLamps({ ...DEFAULT_ROOM_MAP, tvAnchor: undefined, dimensions: { widthMeters: 5, depthMeters: 4, heightMeters: 2.5 }, hueChannels: lamps.flat().map((channel, i) => ({ ...channel, channelIndex: i, channelId: i })) });
const STRIP: readonly Place[] = [[-0.4, 0.5, -0.2], [-0.2, 0.5, -0.2], [0, 0.5, -0.2], [0.2, 0.5, -0.2], [0.4, 0.5, -0.2]];
const TUBE: readonly Place[] = [[0.5, -0.2, 0], [0.5, 0, 0], [0.5, 0.2, 0]];
const SIGNE: readonly Place[] = [[0.8, 0.8, -0.9], [0.8, 0.8, -0.35], [0.8, 0.8, 0.2]];

let scenes: RoomScene[] = [];
const build = (room: RoomMapConfig, options = {}) => {
  const built = buildRoomScene(room, { ...OPTIONS, ...options });
  scenes.push(built);
  return built;
};
afterEach(() => {
  for (const { scene } of scenes) disposeScene(scene);
  scenes = [];
});

const all = <T extends Object3D>(room: RoomScene, is: (o: Object3D) => boolean): T[] => {
  const found: T[] = [];
  room.scene.traverse((o) => {
    if (is(o)) found.push(o as T);
  });
  return found;
};
/** Where each lit bar is, how long, and its colour under a palette of red, green and blue. */
function litBars(room: RoomScene) {
  room.setMood(null, { level: 1, ambient: 1, strip: 1, daylight: 0.5 }, [0xff0000, 0x00ff00, 0x0000ff]);
  const bars = all<InstancedMesh>(room, (o) => (o as InstancedMesh).isInstancedMesh === true && (o as InstancedMesh).geometry.type === "BoxGeometry")[0]!;
  const m = new Matrix4();
  return Array.from({ length: bars.count }, (_, i) => {
    bars.getMatrixAt(i, m);
    const at = new Vector3().setFromMatrixPosition(m);
    const [r = 0, g = 0, b = 0] = Array.from(bars.instanceColor!.array.slice(i * 3, i * 3 + 3));
    return { at, long: 2 * Math.max(...new Vector3().setFromMatrixScale(m).toArray()), hue: r > g && r > b ? "red" : g > b ? "green" : "blue" };
  }).filter(({ long }) => long > 0);
}
const real = (room: RoomScene) => all<PointLight | SpotLight>(room, (o) => (o as PointLight).isPointLight === true || (o as SpotLight).isSpotLight === true).filter((light) => light.intensity > 0);

describe("buildRoomScene — a lamp of several zones", () => {
  it("is one thing to press, and one real light", () => {
    const room = build(roomOf(lamp("strip", "lightstrip", STRIP), lamp("tube", "tube", TUBE), lamp("signe", "signe", SIGNE), lamp("bulb", "bulb", [[0, -0.5, 0]])));
    expect(room.pickables.map(({ id }) => id)).toEqual(["hue-0", "hue-5", "hue-8", "hue-11"]);
    expect(real(room)).toHaveLength(4);
  });

  it("shows each zone in its own channel's colour, along the lamp", () => {
    const tube = litBars(build(roomOf(lamp("tube", "tube", TUBE))));
    expect(tube.map(({ hue }) => hue)).toEqual(["red", "green", "blue"]);
    // The bridge's y runs toward the screen, the scene's z away from it.
    expect(tube[0]!.at.z).toBeGreaterThan(tube[2]!.at.z);
    expect(tube.reduce((sum, { long }) => sum + long, 0)).toBeCloseTo(1.377);
    for (const { at } of tube) expect(at.x).toBeCloseTo(1.25);

    const signe = litBars(build(roomOf(lamp("signe", "signe", SIGNE))));
    expect(signe.map(({ hue }) => hue)).toEqual(["red", "green", "blue"]);
    expect(signe[0]!.at.y).toBeLessThan(signe[2]!.at.y);
    const upsideDown = litBars(build(roomOf(lamp("signe", "signe", [...SIGNE].reverse()))));
    expect(upsideDown[0]!.at.y).toBeGreaterThan(upsideDown[2]!.at.y);
  });

  it("counts the colours of what comes after it from its last zone", () => {
    const bars = litBars(build(roomOf(lamp("tube", "tube", TUBE.slice(0, 2)), lamp("play", "playBar", [[0, 0, 0]]))));
    expect(bars.map(({ hue }) => hue)).toEqual(["red", "green", "blue"]);
  });

  it("gives each zone its own channel's colour when the bridge mixed them with another lamp's", () => {
    const tube = lamp("tube", "tube", TUBE);
    const play = lamp("play", "playBar", [[0, 0, 0]]);
    const bars = litBars(build(roomOf([tube[2]!], play, [tube[0]!], [tube[1]!])));
    // In the lamp's own order: its channels are the third, the fourth and the first of the list, the fourth red again.
    expect(bars.map(({ hue }) => hue)).toEqual(["blue", "red", "red", "green"]);
  });

  it("lights the room in the mean of its zones", () => {
    const room = build(roomOf(lamp("tube", "tube", TUBE)));
    room.setMood(null, { level: 1, ambient: 1, strip: 1, daylight: 0.5 }, [0xff0000, 0x00ff00, 0x0000ff]);
    const { r, g, b } = real(room)[0]!.color;
    expect([r, g, b]).toEqual([expect.closeTo(1 / 3), expect.closeTo(1 / 3), expect.closeTo(1 / 3)]);
  });

  it("draws a strip through its zones, round a corner too, and is pressed all along", () => {
    const bent: readonly Place[] = [[-0.4, 0.2, 0], [-0.4, 0.6, 0], [0, 0.6, 0], [0.4, 0.6, 0], [0.4, 0.2, 0]];
    const room = build(roomOf(lamp("strip", "lightstrip", bent)));
    expect(litBars(room)).toHaveLength(5);
    const down = (x: number, z: number) => pickObject({ origin: { x, y: 3, z }, direction: { x: 0, y: -1, z: 0 } }, room.pickables, 0.05);
    expect(down(-1, -0.4)).toBe("hue-0");
    expect(down(1, -0.4)).toBe("hue-0");
    expect(down(0, -1.2)).toBe("hue-0");
    expect(down(0, -0.4)).toBeNull();
  });

  it("keeps a strip whose zones are on one spot as long as it is sold", () => {
    const bars = litBars(build(roomOf(lamp("strip", "lightstrip", [[0, 0, 0], [0, 0, 0]]))));
    expect(bars.map(({ long }) => long)).toEqual([expect.closeTo(1), expect.closeTo(1)]);
  });

  it("shows where the zones are of one that was taken apart, and draws no line for any other", () => {
    const lines = (room: RoomScene) => all<LineSegments>(room, (o) => o instanceof LineSegments && o.parent === room.scene && o.visible);
    const together = lines(build(roomOf(lamp("tube", "tube", TUBE), lamp("signe", "signe", SIGNE), lamp("strip", "lightstrip", STRIP)))).length;
    const apart = lines(build(roomOf(lamp("tube", "tube", [...TUBE.slice(0, 2), [-0.8, -0.8, 0]]))));
    expect(apart).toHaveLength(together + 1);
  });

  it("casts no more draws than a lamp of one colour", () => {
    const count = (room: RoomScene) => all(room, (o) => "geometry" in o && o.visible).length;
    expect(count(build(roomOf(lamp("tube", "tube", TUBE))))).toBe(count(build(roomOf(lamp("tube", "tube", TUBE.slice(0, 1))))));
  });
});

describe("a lamp in the colours it is sent", () => {
  const LIT = { level: 1, ambient: 1, strip: 1, daylight: 0.5 };
  const [RED, BLUE, DARK] = [[255, 0, 0], [0, 0, 255], [0, 0, 0]].map((rgb) => Uint8Array.from(rgb)) as [Uint8Array, Uint8Array, Uint8Array];
  const bars = (room: RoomScene) => {
    const mesh = all<InstancedMesh>(room, (o) => (o as InstancedMesh).isInstancedMesh === true && (o as InstancedMesh).geometry.type === "BoxGeometry")[0]!;
    const m = new Matrix4();
    return Array.from({ length: mesh.count }, (_, i) => {
      mesh.getMatrixAt(i, m);
      return { isOut: new Vector3().setFromMatrixScale(m).x === 0, rgb: Array.from(mesh.instanceColor!.array.slice(i * 3, i * 3 + 3)) };
    });
  };
  const strongest = ([r, g, b]: number[]) => (r! > g! && r! > b! ? "red" : g! > b! ? "green" : "blue");

  it("shows each zone in its own, a dark one out, and one that is sent nothing in the mode's", () => {
    const room = build(roomOf(lamp("tube", "tube", TUBE), lamp("play", "playBar", [[0, 0, 0]])));
    room.setMood(0x00ff00, LIT);
    expect(room.setLive(new Map([["hue-0", RED], ["hue-1", DARK], ["hue-2", BLUE]]), 1, 1)).toBe(true);
    const seen = bars(room);
    expect(seen.map(({ isOut }) => isOut)).toEqual([false, true, false, false]);
    expect([seen[0]!, seen[2]!, seen[3]!].map(({ rgb }) => strongest(rgb))).toEqual(["red", "blue", "green"]);
    // The one real light the lamp has is the mean of what its zones are sent.
    const tube = real(room).find(({ color }) => color.g < 0.01)!;
    expect(tube.color.r).toBeCloseTo(tube.color.b);
    expect(tube.intensity).toBeLessThan(real(room).find(({ color }) => color.g > 0.5)!.intensity);
  });

  it("is brighter the more light it is sent, and draws nothing anew for the same again", () => {
    const room = build(roomOf(lamp("bar", "playBar", [[0, 0, 0]])));
    const at = (byte: number) => {
      room.setLive(new Map([["hue-0", Uint8Array.from([byte, byte, byte])]]), 1, 1);
      return bars(room)[0]!.rgb[0]!;
    };
    const [dim, half, full] = [at(20), at(120), at(255)];
    expect(dim).toBeLessThan(half);
    expect(half).toBeLessThan(full);
    expect(room.setLive(new Map([["hue-0", Uint8Array.from([255, 255, 255])]]), 1, 1)).toBe(false);
  });

  it("goes out with an Off in its own colour, and is the mode's again once none follow", () => {
    const room = build(roomOf(lamp("bar", "playBar", [[0, 0, 0]])));
    room.setMood(0x00ff00, LIT);
    const sent = new Map([["hue-0", RED]]);
    room.setLive(sent, 1, 0.4);
    expect(strongest(bars(room)[0]!.rgb)).toBe("red");
    room.setLive(sent, 1, 0);
    expect(bars(room)[0]!.isOut).toBe(true);
    room.setLive(null, 0, 1);
    expect(strongest(bars(room)[0]!.rgb)).toBe("green");
  });
});

describe("pieceNudges — a lamp of several zones", () => {
  it("slides one carried with another as it stood, and builds one that was turned", () => {
    const pair = (tube: readonly Place[], x: number) => roomOf(lamp("tube", "tube", tube), lamp("bulb", "bulb", [[x, -0.5, 0]]));
    const room = pair(TUBE, 0);
    const moved = (tube: readonly Place[]) => ({ ...room, hueChannels: pair(tube, -0.1).hueChannels });
    const nudge = { dx: expect.closeTo(-0.25), dy: expect.closeTo(0) };
    expect(pieceNudges(room, moved(TUBE.map(([x, y, z]) => [x - 0.1, y, z] as const)))).toEqual([{ objectId: "hue-0", ...nudge }, { objectId: "hue-3", ...nudge }]);
    expect(pieceNudges(room, moved([[0.3, 0, 0], [0.4, 0, 0], [0.5, 0, 0]]))).toBeNull();
  });
});

describe("a lamp brought together", () => {
  // What is sent for each zone is where that part of the lamp is seen.
  it.each([
    ["tube", [[0.5, -0.2, 0], [0.5, 0, 0], [-0.8, -0.8, 0]]],
    ["signe", [[0.3, 0.5, -0.9], [0.3, 0.5, -0.3], [-0.5, -0.5, 0.2]]],
    ["playBar", [[0.3, 0.5, -0.4], [0.3, 0.5, 0], [-0.5, -0.5, 0.2]]],
  ] as const)("has the zones of a %s where its lit part is drawn", (family, places) => {
    const torn = roomOf(lamp("lamp", family, places));
    const room = inLamps({ ...torn, ...withSegments(storedRoom(torn), broughtTogether(torn, 0, family, null)!) });
    const spots = everySegment(room).map((one) => hueChannelScenePoint(one, room.zones, room.dimensions, 0));
    const bars = litBars(build(room));
    expect(bars).toHaveLength(3);
    bars.forEach(({ at }, i) => expect(Math.hypot(at.x - spots[i]!.x, at.y - spots[i]!.y, at.z - spots[i]!.z)).toBeLessThan(0.03));
  });
});
