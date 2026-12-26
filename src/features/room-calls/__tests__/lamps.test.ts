// A Hue lamp of several zones of colour, whose every zone is a record of its own in the room's file.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { initI18n } from "@/features/i18n/i18n";
import { __resetHueLightCache } from "@/features/hue/state/hueLightCache";
import { hueToPlanMetres, metresToHue, planMetresToHue, resolveHueChannelWorld, resolveHueChannelWorldZ } from "@/features/room-map/model/hueChannelPosition";
import { outsideOutline } from "@/features/room-map/model/roomFootprint";
import { type HueChannelPlacement, type HueZone, resolveRoomFootprint, type RoomMapConfig } from "@/shared/contracts/roomMap";
import { runtimeSnapshot } from "@/test/lightingRuntime";
import { hueRow, lightsNow } from "@/test/lights";
import { file, put } from "@/test/storedFile";

import { lampId } from "../model/things";
import type { CalledLights } from "../model/wire";
import { __forgetLamps } from "../state/lightFacts";
import { ask, change, okOf, onFile, readRoom, seenOf } from "./asking";
import { AREA, LAMP_KEY, livingRoom, stored, studyRoom } from "./fixtures/rooms";

type Spot = readonly [x: number, y: number, height: number];

/** What the bridge has, in its order of now; null while it is away. */
const bridge = vi.hoisted(() => ({ channels: null as { lightKey: string; at: readonly [number, number, number] }[] | null }));
vi.mock("@/features/persistence/shellStore", async () => ({ shellStore: (await import("@/test/storedFile")).shellStore }));
vi.mock("@/features/hue/hueOnboardingApi", async (load) => ({
  ...(await load<object>()),
  getHueAreaChannels: async () => {
    if (!bridge.channels) throw new Error("away");
    const channels = bridge.channels.map(({ lightKey, at: [positionX, positionY, positionZ] }, index) => ({ index, channelId: index, lightKey, lightIds: [`light-${lightKey.split(/[:#]/)[0]}`], positionX, positionY, positionZ }));
    return { status: { code: "HUE_AREA_CHANNELS_OK", message: "", details: null }, areaId: AREA, channels };
  },
  getHueLightNames: async () => ({
    status: { code: "HUE_LIGHT_NAMES_OK", message: "", details: null },
    lights: [
      { id: "light-strip", name: "TV strip", archetype: "hue_lightstrip_tv" },
      { id: "light-tube", name: "Tube", archetype: "hue_tube" },
      { id: "light-signe", name: "Signe", archetype: "hue_signe" },
      { id: "light-service-1", name: "Hue floor", archetype: "floor_shade" },
    ],
  }),
}));
vi.mock("@/features/lights/lightsApi", async (load) => ({ ...(await load<object>()), getLights: async () => lightsNow(hueRow("lit")) }));
vi.mock("@/features/mode/modeApi", async (load) => ({ ...(await load<object>()), getLightingRuntime: async () => runtimeSnapshot({ mode: { kind: "ambilight" }, brightness: 0.8 }) }));

const { widthMeters: W, depthMeters: D, heightMeters: H } = livingRoom.dimensions;
const zone = (lightKey: string, [x, y, z]: Spot, over: Partial<HueChannelPlacement> = {}): HueChannelPlacement => ({ channelIndex: 0, lightKey, entertainmentAreaId: AREA, ...planMetresToHue(x, y, W, D), z: metresToHue(z, H), zOrigin: "bridge", ...over });
const lamp = (service: string, spots: readonly Spot[], over?: (i: number) => Partial<HueChannelPlacement>) => spots.map((spot, i) => zone(`${service}:${i}`, spot, over?.(i)));
const TUBE: Spot[] = [[1, 1, 1], [1.4, 1, 1], [1.8, 1, 1]];
const STRIP: Spot[] = [[1.6, 0.1, 0.8], [1.6, 0.1, 1.2], [2.3, 0.1, 1.4], [3, 0.1, 1.2], [3, 0.1, 0.8]];

/** The living room with these lights in it, and a bridge that has them in that order. */
function putRoom(lights: readonly HueChannelPlacement[], over: Partial<RoomMapConfig> = {}): void {
  const hueChannels = [...livingRoom.hueChannels, ...lights].map((light, i) => ({ ...light, channelIndex: i, channelId: i }));
  put({ ...stored(), roomMap: { ...livingRoom, ...over, hueChannels } });
  bridge.channels = hueChannels.map(({ lightKey, x, y, z }) => ({ lightKey: lightKey!, at: [x, y, z] }));
  __forgetLamps();
}
const zonesOf = (service: string, room = onFile()) => room.hueChannels.filter(({ lightKey }) => lightKey?.startsWith(`${service}:`)).sort((a, b) => a.lightKey!.localeCompare(b.lightKey!));
const spotsOf = (service: string, room = onFile()): Spot[] =>
  zonesOf(service, room).map((light) => {
    const { x, y } = hueToPlanMetres(resolveHueChannelWorld(light, room.zones), room.dimensions.widthMeters, room.dimensions.depthMeters);
    return [x, y, ((resolveHueChannelWorldZ(light, room.zones) + 1) / 2) * room.dimensions.heightMeters];
  });
const near = (spots: readonly Spot[]) => spots.map((spot) => spot.map((v) => expect.closeTo(v, 6) as number));
const moved = (spots: readonly Spot[], [dx, dy, dz]: Spot): Spot[] => spots.map(([x, y, z]) => [x + dx, y + dy, z + dz]);
const named = async (name: string, room?: string) => (await readRoom(room)).lamps.find((one) => one.name === name)!;
/** The lamp said again as it is read, but for `other`. */
async function set(name: string, other: object, { room = "room-1", trial = false } = {}) {
  const { id, light, looks, at, height, turn } = await named(name, room);
  expect(light).toBe(id);
  return change(room, [{ do: "lamp", light, looks, at, height, ...(turn !== undefined && { turn }), ...other }], { trial, seen: (await readRoom(room)).seen });
}

beforeAll(() => initI18n("en"));
beforeEach(() => {
  __resetHueLightCache();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("a lamp of several zones, read", () => {
  it("is one lamp: in the middle of its zones, at their height, and lying the way they do", async () => {
    putRoom([...lamp("tube", TUBE), ...lamp("strip", STRIP)]);
    const { lamps } = await readRoom();
    expect(lamps.map(({ name }) => name)).toEqual(["Corner lamp", "Tube", "TV strip", undefined]);
    expect(lamps[1]).toEqual({ id: lamps[1]!.id, light: lamps[1]!.id, name: "Tube", looks: "tube", at: [1.4, 1], height: 1, turn: 0 });
    expect(lamps[2]).toMatchObject({ looks: "lightstrip", at: [2.3, 0.1], height: 1.08, turn: 0 });
    // Its others are as they always were.
    expect(lamps[0]).toEqual({ id: "lamp-19oy27g3a2b", light: "lamp-19oy27g3a2b", name: "Corner lamp", looks: "floor_lamp", at: [4.2, 0.45], height: 1.3 });
  });

  it("says a turn of its light for one that shines to one side, and of its length from the first zone for any other", async () => {
    putRoom([...lamp("signe", [[4, 3, 0.2], [4, 3, 0.7], [4, 3, 1.2]], () => ({ facing: 90 })), ...lamp("tube", [[1, 2, 1], [1, 1.5, 1], [1, 1, 1]])]);
    expect(await named("Signe")).toMatchObject({ looks: "signe", at: [4, 3], height: 0.7, turn: 270 });
    expect(await named("Tube")).toMatchObject({ turn: 270 });
  });

  it("goes by its first zone, whichever of them is asked for, and a lamp of one by its own key", () => {
    const id = (lightKey: string) => lampId({ channelIndex: 0, channelId: 0, entertainmentAreaId: AREA, lightKey });
    expect(id("strip:3")).toBe(id("strip:0"));
    expect(new Set([id("strip:0"), id("tube:0"), id("strip"), id(LAMP_KEY), id("strip:0+tube:0")]).size).toBe(5);
  });

  it("is one of the lights too, by the same id, whatever order the bridge has and while it is away", async () => {
    putRoom([...lamp("tube", TUBE), ...lamp("strip", STRIP)]);
    const lights = async () => okOf(await ask<CalledLights>("lights")).lights.filter(({ kind }) => kind === "hue_lamp");
    const before = await lights();
    const ids = (await readRoom()).lamps.flatMap(({ light }) => light ?? []);
    expect(before.map(({ id, name }) => [id, name])).toEqual([[ids[0], "Corner lamp"], [ids[1], "Tube"], [ids[2], "TV strip"]]);
    expect(before[1]).toMatchObject({ can: ["blink", "place"] });
    bridge.channels!.reverse();
    __forgetLamps();
    expect((await lights()).map(({ id }) => id)).toEqual([ids[2], ids[1], ids[0]]);
    bridge.channels = null;
    __forgetLamps();
    expect((await lights()).map(({ id }) => id)).toEqual(ids);
    expect((await readRoom()).lamps.flatMap(({ light }) => light ?? [])).toEqual(ids);
  });
});

describe("a lamp of several zones, set another way", () => {
  it("goes, rises and is made another whole", async () => {
    putRoom([...lamp("strip", STRIP), ...lamp("tube", TUBE)]);
    const others = zonesOf("tube");
    const { room, along, made } = okOf(await set("TV strip", { at: [2, 2], height: 1.5, looks: "bulb" }));
    expect(spotsOf("strip")).toEqual(near(moved(STRIP, [-0.3, 1.9, 0.42])));
    expect(zonesOf("strip").map(({ fixture }) => fixture)).toEqual(Array(5).fill("bulb"));
    expect(room.lamps.find(({ name }) => name === "TV strip")).toMatchObject({ looks: "bulb", at: [2, 2], height: 1.5 });
    expect([along, made]).toEqual([[], []]);
    expect(zonesOf("tube")).toEqual(others);
  });

  it("is turned about its middle, by the shorter way", async () => {
    putRoom(lamp("tube", TUBE));
    okOf(await set("Tube", { at: [2, 2], turn: 90 }));
    expect(spotsOf("tube")).toEqual(near([[2, 1.6, 1], [2, 2, 1], [2, 2.4, 1]]));
    expect(okOf(await set("Tube", { turn: -30 })).room.lamps.find(({ name }) => name === "Tube")).toMatchObject({ at: [2, 2], turn: 330 });
  });

  it("stops at a wall and at the ceiling with all of it where the first zone does, and says where that is", async () => {
    putRoom(lamp("tube", TUBE.map(([x, y], i): Spot => [x, y, 1 + i * 0.2])));
    const { room } = okOf(await set("Tube", { at: [0.1, 3.9], height: 2.6 }));
    expect(spotsOf("tube")).toEqual(near([[0, 3.9, 2.2], [0.4, 3.9, 2.4], [0.8, 3.9, 2.6]]));
    expect(room.lamps.find(({ name }) => name === "Tube")).toMatchObject({ at: [0.4, 3.9], height: 2.4 });
  });

  it("stands clear of an inner wall with all of it", async () => {
    const { dimensions, footprint } = studyRoom;
    const strip = lamp("strip", [[0.4, 1, 1], [1.2, 1, 1], [2, 1, 1]]);
    putRoom(strip, { dimensions, footprint, furniture: [], structures: [], tvAnchor: undefined, usbStrips: [] });
    okOf(await set("TV strip", { at: [2.9, 3.5] }));
    const outline = resolveRoomFootprint(onFile());
    const spots = spotsOf("strip");
    expect(spots.every(([x, y]) => !outsideOutline(x - 1e-6, y, outline))).toBe(true);
    expect(spots[2]![0]).toBeCloseTo(3, 2);
    expect(spots[0]![1]).toBeCloseTo(3.5, 2);
  });

  it("is refused where the room has no place for it lying so, and nothing is done", async () => {
    putRoom(lamp("strip", [[0.2, 1, 1], [2.3, 1, 1], [4.4, 1, 1]]));
    const before = onFile();
    expect(await set("TV strip", { turn: 90 })).toEqual({ no: { code: "does_not_fit", about: "changes.0" } });
    expect(onFile()).toEqual(before);
  });

  it("is refused while any of its zones is locked, and cannot be taken out", async () => {
    putRoom(lamp("tube", TUBE, (i) => (i === 2 ? { locked: true } : {})));
    const { id, locked } = await named("Tube");
    expect(locked).toBe(true);
    expect(await set("Tube", { at: [2, 2] })).toEqual({ no: { code: "locked", about: id } });
    putRoom(lamp("tube", TUBE));
    expect(await change("room-1", [{ do: "take_out", id }])).toEqual({ no: { code: "does_not_fit", about: id } });
  });

  const cube = (channelIndices: number[]): HueZone => ({ id: "c", name: "Sofa", entertainmentAreaId: AREA, centerX: planMetresToHue(1.4, 1, W, D).x, centerY: planMetresToHue(1.4, 1, W, D).y, centerZ: metresToHue(1, H), scaleX: 1.4 / W, scaleY: 1.4 / D, scaleZ: 1.4 / H, channelIndices });
  const inCube = ([x, y, z]: Spot) => ({ zoneId: "c", zoneRelativePosition: { x: (x - 1.4) / 0.7, y: (1 - y) / 0.7, z: (z - 1) / 0.7 } });

  it("stays in its zone of the room, up to the edge of that with all of it", async () => {
    putRoom(lamp("tube", TUBE, (i) => inCube(TUBE[i]!)), { zones: [cube([1, 2, 3])] });
    okOf(await set("Tube", { at: [3, 1.2], height: 2.5 }));
    expect(spotsOf("tube")).toEqual(near([[1.3, 1.2, 1.7], [1.7, 1.2, 1.7], [2.1, 1.2, 1.7]]));
    expect(zonesOf("tube").map(({ zoneId }) => zoneId)).toEqual(["c", "c", "c"]);
    expect(onFile().zones[0]!.channelIndices).toEqual([1, 2, 3]);
  });

  it("goes whole where some of it is in a zone of the room and some is not", async () => {
    const reach: Spot[] = [[1.8, 1, 1], [2.2, 1, 1], [2.6, 1, 1]];
    putRoom(lamp("tube", reach, (i) => (i === 0 ? inCube(reach[0]!) : {})), { zones: [cube([1])] });
    okOf(await set("Tube", { at: [3.2, 1.3] }));
    expect(spotsOf("tube")).toEqual(near(moved(reach, [0.3, 0.3, 0])));
    expect(zonesOf("tube").map(({ zoneId }) => zoneId)).toEqual(["c", undefined, undefined]);
  });

  it.each<[string, Spot[]]>([
    ["round a screen", STRIP.map(([x, y, z]): Spot => [x + 0.0003, y + 0.0004, z])],
    ["with a zone carried off by itself", [[1, 1, 1], [1.4003, 1, 1], [3.1, 2.7, 0.4]]],
  ])("is as it was when it is said again as it was read: %s", async (_what, spots) => {
    putRoom(lamp("strip", spots));
    const before = onFile();
    const { seen } = await readRoom();
    expect(okOf(await set("TV strip", {})).room.seen).toBe(seen);
    expect(onFile()).toEqual(before);
    // And a torn one goes as it stands.
    okOf(await set("TV strip", { height: 1.2 }));
    const by = 1.2 - spots.reduce((sum, [, , z]) => sum + z, 0) / spots.length;
    expect(spotsOf("strip")).toEqual(near(moved(spots, [0, 0, by])));
  });
});

describe("a lamp of several zones that the room does not have yet", () => {
  const inStudy = () => file.state.roomLayouts!.rooms.find(({ id }) => id === "room-2")!.config!;
  const lightId = async (name: string) => okOf(await ask<CalledLights>("lights")).lights.find((light) => light.name === name)!.id;
  const place = async (name: string, looks: string, other: object = {}) => change("room-2", [{ do: "lamp", light: await lightId(name), looks, at: [1.5, 1.5], height: 1, ...other }], { seen: (await readRoom("room-2")).seen });

  it("is put with all of them, as they stand to one another in the bridge", async () => {
    putRoom(lamp("strip", STRIP));
    const { room } = okOf(await place("TV strip", "lightstrip"));
    const [w, d, h] = [5.2 / W, 4.4 / D, 2.5 / H];
    const as = STRIP.map(([x, y, z]): Spot => [(x - 2.3) * w + 1.5, (y - 0.1) * d + 1.5, (z - 1.08) * h + 1]);
    expect(spotsOf("strip", inStudy())).toEqual(near(as));
    expect(room.lamps).toEqual([expect.objectContaining({ name: "TV strip", at: [1.5, 1.5], height: 1 })]);
    expect(inStudy().hueChannels).toHaveLength(5);
  });

  it.each([
    ["on one spot there", (): void => void (bridge.channels = bridge.channels!.map((one) => ({ ...one, at: [0, 0, 0] as const })))],
    ["and the bridge is away", (): void => void (bridge.channels = null)],
  ])("lies along its body: %s", async (_what, before) => {
    putRoom(lamp("tube", TUBE));
    before();
    __forgetLamps();
    const name = bridge.channels ? "Tube" : "Channel #1";
    const third = 1.377 / 3;
    okOf(await place(name, "tube", { turn: 90 }));
    expect(spotsOf("tube", inStudy())).toEqual(near([[1.5, 1.5 - third, 1], [1.5, 1.5, 1], [1.5, 1.5 + third, 1]]));
  });

  it("cannot be told from records of an older build while the bridge is away, and nothing is taken apart", async () => {
    putRoom(lamp("tube", TUBE));
    const id = await lightId("Tube");
    const old = [1, 2, 3].map((n): HueChannelPlacement => ({ channelIndex: n, channelId: n, entertainmentAreaId: AREA, x: 0, y: n / 10, z: 0 }));
    inStudy().hueChannels = old;
    bridge.channels = null;
    expect(await change("room-2", [{ do: "lamp", light: id, looks: "tube", at: [1, 1], height: 1 }])).toEqual({ no: { code: "not_reached", about: id } });
    expect(inStudy().hueChannels).toEqual(old);
  });
});

describe("a lamp of several zones and the ways back", () => {
  it("is undone and put back whole, under the numbers the bridge has by then", async () => {
    putRoom([...lamp("strip", STRIP), ...lamp("tube", TUBE)]);
    const before = await readRoom();
    okOf(await set("TV strip", { at: [2, 2], turn: 90 }));
    okOf(await set("Tube", { at: [3, 3], turn: 45 }));
    bridge.channels!.reverse();
    __forgetLamps();
    const list = async (what: string, more: object = {}) => {
      const trial = await ask("list", { do: what, room: "room-1", trial: true, ...more });
      expect(await ask("list", { do: what, room: "room-1", ...more })).toEqual(trial);
      expect(trial).toHaveProperty("ok");
    };
    await list("undo");
    expect(spotsOf("tube")).toEqual(near(TUBE));
    await list("put_back", { seen: (await readRoom()).seen });
    expect(spotsOf("strip")).toEqual(near(STRIP));
    const now = await readRoom();
    expect({ ...now, lamps: [...now.lamps].sort((a, b) => a.id.localeCompare(b.id)) }).toEqual({ ...before, lamps: [...before.lamps].sort((a, b) => a.id.localeCompare(b.id)) });
    expect(zonesOf("strip").map(({ channelIndex }) => channelIndex)).toEqual([7, 6, 5, 4, 3]);
  });

  it("is away with all of it while it is out of the area, and back as it was with all of it", async () => {
    putRoom([...lamp("strip", STRIP), ...lamp("tube", TUBE)]);
    const [was, id] = [await named("TV strip"), (await named("TV strip")).id];
    const all = bridge.channels!;
    bridge.channels = all.filter(({ lightKey }) => !lightKey.startsWith("strip"));
    __forgetLamps();
    expect((await readRoom()).lamps.map(({ name }) => name)).not.toContain("TV strip");
    expect(await change("room-1", [{ do: "lamp", light: id, looks: "lightstrip", at: [2, 2], height: 1 }], { seen: (await readRoom()).seen })).toEqual({ no: { code: "not_found", about: id } });
    okOf(await set("Tube", { at: [3, 3] }));
    expect(onFile().hueLightsAside).toHaveLength(5);
    bridge.channels = [...all].reverse();
    __forgetLamps();
    expect(await named("TV strip")).toEqual(was);
  });

  it("is one lamp in a room that was made since", async () => {
    putRoom(lamp("strip", STRIP));
    const { room } = okOf(await ask<{ room: { lamps: unknown[] } }>("change", { room: "new", once: "another-room-1", trial: false, changes: [] }));
    expect(room.lamps).toEqual([expect.objectContaining({ name: "Corner lamp" }), expect.objectContaining({ name: "TV strip" })]);
    expect(zonesOf("strip").map(({ x, y, z }) => [x, y, z])).toEqual(lamp("strip", STRIP).map(({ x, y, z }) => [x, y, z]));
    expect(seenOf()).toBe((await readRoom()).seen);
  });
});

describe("the lamps of a room at another size", () => {
  const resize = async (corners: [number, number][], height = H) => change("room-1", [{ do: "size", corners, height }], { seen: (await readRoom()).seen });
  const L: [number, number][] = [[0, 0], [W, 0], [W, 2.4], [3, 2.4], [3, D], [0, D]];

  it("come out of a corner that is cut off, whole, and are said to have gone along; the others stay", async () => {
    putRoom([...lamp("strip", [[2.6, 2.9, 1], [3.2, 2.9, 1], [3.8, 2.9, 1]]), ...lamp("tube", TUBE)], { structures: [], furniture: [] });
    const before = zonesOf("tube");
    const { room, along } = okOf(await resize(L));
    expect(spotsOf("strip")).toEqual(near([[2.6, 2.4, 1], [3.2, 2.4, 1], [3.8, 2.4, 1]]));
    expect(along).toEqual([(await named("TV strip")).id]);
    expect(room.lamps.find(({ name }) => name === "TV strip")).toMatchObject({ at: [3.2, 2.4] });
    expect(zonesOf("tube")).toEqual(before);
  });

  // Whose height it is was left for the next read of the bridge to say, which made the room another than was answered.
  it.each([["one the zone had it at", 0.6], ["none, which is a placeholder", 0]])("that leave their zone at a height nobody knows are read again as they were answered: %s", async (_what, z) => {
    const edge = 1.4;
    const [cx, cy] = [planMetresToHue(1.4, 1, W, D).x, planMetresToHue(1.4, 1, W, D).y];
    const cube: HueZone = { id: "c", name: "Sofa", entertainmentAreaId: AREA, centerX: cx, centerY: cy, centerZ: 0, scaleX: edge / W, scaleY: edge / D, scaleZ: edge / H, channelIndices: [1, 2, 3] };
    const reach = TUBE.map(([, y, h], i): Spot => [0.75 + i * 0.65, y, h]);
    const lights = lamp("tube", reach, () => ({ zOrigin: undefined })).map((one) => ({ ...one, z, zoneId: "c", zoneRelativePosition: { x: (one.x - cube.centerX) / cube.scaleX, y: (one.y - cube.centerY) / cube.scaleY, z: z / cube.scaleZ } }));
    putRoom(lights, { zones: [cube] });
    bridge.channels = bridge.channels!.map((one) => ({ ...one, at: [one.at[0], one.at[1], 0.25] }));
    __forgetLamps();
    const { room } = okOf(await resize([[0, 0], [8, 0], [8, 1.1], [0, 1.1]], 7.5));
    const freed = zonesOf("tube").filter(({ zoneId }) => !zoneId);
    expect(freed).not.toHaveLength(0);
    expect(await readRoom()).toEqual(room);
    for (const one of freed) expect([one.z, one.zOrigin]).toEqual(z === 0 ? [0.25, "bridge"] : [expect.closeTo(0.6), "user"]);
  });
});
