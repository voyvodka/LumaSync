import { describe, expect, it } from "vitest";

import type { HueAreaChannelInfo } from "@/shared/contracts/hue";
import { DEFAULT_ROOM_MAP, type HueChannelPlacement, type HueZone, type RoomMapConfig } from "@/shared/contracts/roomMap";
import type { StoredRoomLayouts } from "@/shared/contracts/roomLayouts";
import type { ShellState } from "@/shared/contracts/shell";

import { roomMapReducer, initialRoomMapState } from "../../state/roomMapReducer";
import { detachHueChannel, resolveHueChannelWorld, resolveHueChannelWorldZ } from "../hueChannelPosition";
import { lightReader, numberLights, readLights, readLightsInRooms } from "../hueLightNumbers";
import { deleteZone } from "../hueZoneRules";
import { reconcileRoomSwitch } from "../roomLayouts";
import { mergeEditorSave } from "../roomMapMerge";
import { resizeRoom } from "../roomResize";
import { applyRoomTemplate } from "../roomTemplate";
// The case file `channels_tests.rs` holds the stream's side of the rule to.
import places from "../../../../../src-tauri/src/commands/hue/fixtures/light_places.json";
import * as before from "./fixtures/huePlacesBeforeKeys";

const AREA = "area-1";

/** The area as the bridge lists it, numbered from 0 in this order. `id` is the bridge's own number. */
const area = (...lights: (string | [light: string, id: number])[]): HueAreaChannelInfo[] =>
  lights.map((entry, index) => {
    const [light, channelId] = typeof entry === "string" ? [entry, index] : entry;
    return { index, channelId, lightKey: `${light}:0`, lightIds: [`light-${light}`], positionX: 0, positionY: 0, positionZ: 0, lightCount: 1, autoRegion: "center" };
  });
const read = (...lights: Parameters<typeof area>) => ({ areaId: AREA, channels: area(...lights) });
const unkeyed = (channels: HueAreaChannelInfo[]) => channels.map(({ lightKey: _key, ...ch }) => ch);

const placed = (light: string, channelIndex: number, x: number, patch: Partial<HueChannelPlacement> = {}): HueChannelPlacement => ({
  channelIndex,
  channelId: channelIndex,
  lightKey: `${light}:0`,
  entertainmentAreaId: AREA,
  x,
  y: 0.5,
  z: 0.1,
  zOrigin: "user",
  label: light,
  ...patch,
});
const withoutKey = ({ lightKey: _key, ...light }: HueChannelPlacement): HueChannelPlacement => light;
const zone = (channelIndices: number[], patch: Partial<HueZone> = {}): HueZone => ({
  id: "z",
  name: "Desk",
  entertainmentAreaId: AREA,
  centerX: 0.4,
  centerY: 0,
  centerZ: 0,
  scaleX: 0.4,
  scaleY: 0.5,
  scaleZ: 0.8,
  channelIndices,
  ...patch,
});
const inZone = { zoneId: "z", zoneRelativePosition: { x: 0.5, y: 0.5, z: 0 } };

const LEFT = placed("left", 0, -0.8, { locked: true, fixture: "playBar", facing: 90 });
const RIGHT = placed("right", 1, 0.8);
const LAMP = placed("lamp", 2, 0.1);
const room = (patch: Partial<RoomMapConfig> = {}): RoomMapConfig => ({ ...DEFAULT_ROOM_MAP, hueChannels: [LEFT, RIGHT, LAMP], ...patch });

/** Each light by its name, where it stands, and the numbers it has. */
const standing = (config: Pick<RoomMapConfig, "hueChannels">) => config.hueChannels.map(({ label, x, channelIndex, channelId }) => [label, x, channelIndex, channelId]);

describe("a light removed from the area on the phone", () => {
  // Matched by number, the right one took the left one's place and name, and the lamp the right one's.
  it("leaves the others their own places and names", () => {
    const { room: now, moved } = readLights(room(), read("right", "lamp"));
    expect(standing(now)).toEqual([["right", 0.8, 0, 0], ["lamp", 0.1, 1, 1]]);
    expect(moved).toBe(true);
  });

  it("is set aside with everything the user gave it, and comes back to it", () => {
    const { room: without } = readLights(room(), read("right", "lamp"));
    expect(without.hueLightsAside).toEqual([LEFT]);

    // Added again it is the last one, whatever it was before.
    const { room: again, moved } = readLights(without, read("right", "lamp", "left"));
    expect(again.hueChannels).toContainEqual({ ...LEFT, channelIndex: 2, channelId: 2 });
    expect(standing(again).slice(0, 2)).toEqual([["right", 0.8, 0, 0], ["lamp", 0.1, 1, 1]]);
    expect(again.hueLightsAside).toBeUndefined();
    expect(moved).toBe(true);
  });

  it("leaves its number to the next light, which starts where the bridge has it", () => {
    const { room: now } = readLights(room(), read("new", "right", "lamp"));
    expect(now.hueChannels.find((light) => light.channelIndex === 0)).toMatchObject({ lightKey: "new:0", x: 0, y: 0, zOrigin: "bridge" });
    expect(now.hueChannels.find((light) => light.channelIndex === 0)?.label).toBeUndefined();
    expect(now.hueLightsAside).toEqual([LEFT]);
  });

  it("is matched under gapped ids and a gapped order too", () => {
    const start = room({ hueChannels: [LEFT, { ...RIGHT, channelIndex: 1, channelId: 4 }, { ...LAMP, channelIndex: 2, channelId: 7 }] });
    const { room: now } = readLights(start, read(["lamp", 7], ["right", 4]));
    expect(standing(now)).toEqual([["right", 0.8, 1, 4], ["lamp", 0.1, 0, 7]]);
  });

  it("goes with all of them when the area is empty, and they all come back", () => {
    const { room: none } = readLights(room(), read());
    expect(none.hueChannels).toEqual([]);
    const { room: back } = readLights(none, read("left", "right", "lamp"));
    expect(back.hueChannels).toEqual([LEFT, RIGHT, LAMP]);
  });

  it("changes nothing, not even the object, when the area is as it was", () => {
    const start = room();
    expect(readLights(start, read("left", "right", "lamp"))).toEqual({ room: start, moved: false });
    expect(readLights(start, read("left", "right", "lamp")).room).toBe(start);
  });

  it("does not touch another area's lights, zones or lights set aside", () => {
    const other = placed("left", 0, 0.3, { entertainmentAreaId: "area-2" });
    const aside = placed("lamp", 1, 0.2, { entertainmentAreaId: "area-2" });
    const far = zone([0, 1], { id: "far", entertainmentAreaId: "area-2" });
    const { room: now } = readLights(room({ hueChannels: [other, LEFT, RIGHT, LAMP], hueLightsAside: [aside], zones: [far] }), read("right", "lamp"));
    expect(now.hueChannels).toContain(other);
    expect(now.zones[0]).toBe(far);
    expect(now.hueLightsAside).toEqual([aside, LEFT]);
  });
});

describe("where a light stands, against the cases the stream is held to", () => {
  interface Case {
    name: string;
    roomMap: Pick<RoomMapConfig, "hueChannels" | "zones" | "hueLightsAside">;
    channels: { channelId: number; lightKey?: string; x: number; y: number; bridge?: [number, number] }[];
    expected: number[];
  }
  it.each(places as unknown as Case[])("$name", ({ roomMap, channels, expected }) => {
    const [plain] = area("any");
    const listed = channels.map(({ channelId, lightKey, x, y, bridge }, index): HueAreaChannelInfo => {
      const { lightKey: _any, ...ch } = plain!;
      return { ...ch, index, channelId, positionX: x, positionY: y, ...(lightKey ? { lightKey } : {}), ...(bridge ? { bridgePositionX: bridge[0], bridgePositionY: bridge[1] } : {}) };
    });
    const { room: now } = readLights({ ...DEFAULT_ROOM_MAP, ...roomMap }, { areaId: AREA, channels: listed });
    const own = now.hueChannels.filter((light) => light.entertainmentAreaId === AREA);
    expect(listed.map((ch) => resolveHueChannelWorld(own.find((light) => light.channelIndex === ch.index)!, now.zones).x)).toEqual(expected);
  });
});

describe("a channel with two lamps", () => {
  const PAIR = placed("pair", 0, -0.6, { lightKey: "a:0+b:0", locked: true, ...inZone });
  const start = room({ hueChannels: [PAIR, { ...RIGHT, channelIndex: 1 }], zones: [zone([0])] });
  const named = (...keys: string[]) => ({ areaId: AREA, channels: area(...keys).map((ch) => ({ ...ch, lightKey: ch.lightKey!.replace("pair:0", "a:0+b:0") })) });

  it("keeps everything when one leaves it, and again when it is back", () => {
    const { room: one, moved } = readLights(start, named("a", "right"));
    expect(one.hueChannels[0]).toEqual({ ...PAIR, lightKey: "a:0" });
    expect(one).not.toHaveProperty("hueLightsAside");
    expect(one.zones).toEqual(start.zones);
    expect(moved).toBe(false);
    expect(readLights(one, named("pair", "right")).room.hueChannels[0]).toEqual(PAIR);
  });

  it("keeps an edit of it that was under way", () => {
    const file = readLights(start, named("right", "a")).room;
    const next = { ...start, hueChannels: start.hueChannels.map((light) => (light.label === "pair" ? { ...light, label: "Shelf" } : light)) };
    expect(standing(mergeEditorSave(file, start, next))).toEqual([["Shelf", -0.6, 1, 1], ["right", 0.8, 0, 0]]);
    expect(mergeEditorSave(file, start, next).hueChannels[0]!.lightKey).toBe("a:0");
  });

  // Both share a lamp with it by then, and it has one place to give.
  it("keeps an edit of it that was under way as it parted, on the one the read gave it to", () => {
    for (const [order, one, other] of [[["right", "a", "b"], "a:0", "b:0"], [["right", "b", "a"], "b:0", "a:0"]] as const) {
      const file = readLights(start, named(...order)).room;
      const next = { ...start, hueChannels: start.hueChannels.map((light) => (light.label === "pair" ? { ...light, zoneRelativePosition: { x: -0.5, y: 0, z: 0 } } : light)) };
      const saved = mergeEditorSave(file, start, next);
      const of = (key: string) => saved.hueChannels.find((light) => light.lightKey === key);
      expect(of(one)).toMatchObject({ label: "pair", locked: true, channelIndex: 1, zoneRelativePosition: { x: -0.5, y: 0, z: 0 } });
      expect(of("right:0")).toEqual(file.hueChannels.find((light) => light.lightKey === "right:0"));
      expect(of(other)).toEqual(file.hueChannels.find((light) => light.lightKey === other));
      expect(saved.hueChannels).toHaveLength(3);
      expect(saved.zones[0]!.channelIndices).toEqual([1]);
    }
  });

  it("finds its place in a room that knew it with another", () => {
    const { room: current } = readLights(start, named("right", "a"));
    const opened = reconcileRoomSwitch(current, { ...start, hueChannels: [{ ...PAIR, x: 0.1, zoneId: undefined }, RIGHT] }, [], () => "new");
    expect(standing(opened)).toEqual([["pair", 0.1, 1, 1], ["right", 0.8, 0, 0]]);
  });
});

describe("its zone", () => {
  const start = room({ hueChannels: [{ ...LEFT, ...inZone }, { ...RIGHT, ...inZone }, LAMP], zones: [zone([0, 1])] });

  it("lists the others by their new numbers, and it again once it is back", () => {
    const { room: without } = readLights(start, read("right", "lamp"));
    expect(without.zones[0]!.channelIndices).toEqual([0]);
    const { room: back } = readLights(without, read("right", "lamp", "left"));
    expect(back.zones[0]!.channelIndices).toEqual([0, 2]);
    expect(back.hueChannels.find((light) => light.label === "left")).toMatchObject(inZone);
  });

  it("deleted meanwhile, leaves it where the zone had it", () => {
    const { room: without } = readLights(start, read("right", "lamp"));
    const edit = deleteZone(without, "z");
    if (!edit.ok) throw new Error(edit.refusal);
    const { room: back } = readLights({ ...without, ...edit.patch }, read("right", "lamp", "left"));
    const left = back.hueChannels.find((light) => light.label === "left")!;
    expect(left.zoneId).toBeUndefined();
    expect(left.x).toBeCloseTo(0.6, 6);
  });

  it("full by then, takes no eleventh", () => {
    const { room: without } = readLights(start, read("right", "lamp"));
    const full = { ...without, zones: [zone([0, 10, 11, 12, 13, 14, 15, 16, 17, 18])] };
    const { room: back } = readLights(full, read("right", "lamp", "left"));
    expect(back.zones[0]!.channelIndices).toHaveLength(10);
    expect(back.hueChannels.find((light) => light.label === "left")).toMatchObject({ x: expect.closeTo(0.6, 6) });
    expect(back.hueChannels.find((light) => light.label === "left")!.zoneId).toBeUndefined();
  });
});

describe("a light set aside, while the room changes", () => {
  const stood = { ...room(), furniture: [], hueChannels: [placed("left", 0, -0.6, { y: -0.4 }), { ...RIGHT, ...inZone }, LAMP], zones: [zone([1])] };
  const where = (config: RoomMapConfig, light: HueChannelPlacement) => ({ ...resolveHueChannelWorld(light, config.zones), z: resolveHueChannelWorldZ(light, config.zones) });

  // Both ways to the same end: the light away while the room was resized, or in it all along.
  it.each(["left", "right"])("comes back where %s would stand had it never left", (light) => {
    const size = { widthMeters: 7, depthMeters: 6, heightMeters: 2.4 };
    const names = ["left", "right", "lamp"].filter((name) => name !== light);
    const { room: without } = readLights(stood, read(...names));
    const away = { ...without, ...resizeRoom(without, size, 80) };
    const { room: back } = readLights(away, read(...names, light));
    const there = { ...stood, ...resizeRoom(stood, size, 80) };
    const [is, was] = [back, there].map((config) => where(config, config.hueChannels.find((one) => one.label === light)!)) as [ReturnType<typeof where>, ReturnType<typeof where>];
    expect(is.x).toBeCloseTo(was.x, 6);
    expect(is.y).toBeCloseTo(was.y, 6);
    expect(is.z).toBeCloseTo(was.z, 6);
  });

  it("goes along into a room laid out from a template", () => {
    const { room: without } = readLights(room(), read("right", "lamp"));
    expect(applyRoomTemplate(without, DEFAULT_ROOM_MAP).hueLightsAside).toEqual([LEFT]);
    expect(applyRoomTemplate(room(), DEFAULT_ROOM_MAP)).not.toHaveProperty("hueLightsAside");
  });
});

describe("a record from before keys were kept", () => {
  it("is matched by its number and has its light's key from then on", () => {
    const { room: now, moved } = readLights(room({ hueChannels: [LEFT, RIGHT, LAMP].map(withoutKey) }), read("left", "right", "lamp"));
    expect(now.hueChannels).toEqual([LEFT, RIGHT, LAMP]);
    expect(moved).toBe(false);
  });

  it("with no area is taken in by the one read, one copy of each", () => {
    const loose = { ...withoutKey(LEFT), entertainmentAreaId: null };
    const { room: now } = readLights(room({ hueChannels: [{ ...loose, x: 0.9 }, withoutKey(LEFT)] }), read("left"));
    expect(now.hueChannels).toEqual([LEFT]);
    expect(now.hueLightsAside).toBeUndefined();
    expect(readLights(room({ hueChannels: [loose] }), read("left")).room.hueChannels).toEqual([LEFT]);
  });

  it("the area has no light for stays, until its number is another's", () => {
    const old = withoutKey(LAMP);
    const { room: now, moved } = readLights(room({ hueChannels: [LEFT, RIGHT, old] }), read("left", "right"));
    expect(now.hueChannels).toEqual([LEFT, RIGHT, { ...old, lightKey: "" }]);
    expect(moved).toBe(false);
    expect(readLights(now, read("left", "right")).room).toBe(now);
  });

  // Every install that ever took a light out has one: the next light to join took over its place and name.
  it("the area has no light for goes to none that joins later", () => {
    const old = withoutKey({ ...LAMP, ...inZone });
    const { room: read1 } = readLights(room({ hueChannels: [withoutKey(LEFT), withoutKey(RIGHT), old], zones: [zone([2])] }), read("left", "right"));
    const { room: now, moved } = readLights(read1, read("left", "right", "floor"));
    const floor = now.hueChannels.find((light) => light.channelIndex === 2)!;
    expect(floor).toMatchObject({ lightKey: "floor:0", x: 0, y: 0, zOrigin: "bridge" });
    expect(floor).not.toHaveProperty("label");
    expect(floor).not.toHaveProperty("zoneId");
    expect(now.zones[0]!.channelIndices).toEqual([]);
    expect(now.hueChannels).toHaveLength(3);
    // The number is another light's now, so no undo step may hold it.
    expect(moved).toBe(true);
  });

  it("the area has no light for stays as it is while the area reads as empty or names not every light", () => {
    const start = room({ hueChannels: [withoutKey(LEFT), withoutKey(RIGHT)] });
    expect(readLights(start, read()).room).toBe(start);
    const [left, twice] = area("left", "twice") as [HueAreaChannelInfo, HueAreaChannelInfo];
    const { room: now } = readLights(room({ hueChannels: [LEFT, withoutKey(LAMP)] }), { areaId: AREA, channels: [left, ...unkeyed([twice])] });
    expect(now.hueChannels).toContainEqual(withoutKey(LAMP));
  });

  it("goes without a word once its number is a known light's: nothing could bring it back", () => {
    const start = room({ hueChannels: [LEFT, RIGHT, withoutKey(LAMP)] });
    const { room: now } = readLights(start, read("new", "left", "right"));
    expect(now.hueChannels.map((light) => light.lightKey)).toEqual(["new:0", "left:0", "right:0"]);
    expect(now).not.toHaveProperty("hueLightsAside");
    const { room: swept } = readLights({ ...start, hueLightsAside: [withoutKey(LAMP), LAMP] }, read("left", "right"));
    expect(swept.hueLightsAside).toEqual([LAMP]);
  });

  it("in another room is known there too, and no light of this one takes it as that room opens", () => {
    const kept = room({ hueChannels: [LEFT, withoutKey({ ...LAMP, channelIndex: 1, channelId: 1 })] });
    const { room: b } = numberLights(kept, read("left"));
    const current = room({ hueChannels: [LEFT, RIGHT] });
    const opened = reconcileRoomSwitch(current, b, [], () => "new");
    expect(standing(opened)).toEqual([["left", -0.8, 0, 0], ["right", 0.8, 1, 1]]);
  });

  it("stays as good as ever with a bridge that names no lights", () => {
    const start = room();
    const { room: now } = readLights(start, { areaId: AREA, channels: unkeyed(area("left", "right")) });
    expect(now).toBe(start);
    expect(readLights(room({ hueChannels: [withoutKey(LEFT)] }), { areaId: AREA, channels: unkeyed(area("left")) }).room.hueChannels).toEqual([withoutKey(LEFT)]);
  });

  it("in a kept room is matched by the bridge's id first", () => {
    const kept = room({ hueChannels: [withoutKey(LEFT), { ...withoutKey(RIGHT), channelIndex: 1, channelId: 5 }] });
    const { room: now } = numberLights(kept, read(["right", 5]));
    expect(standing(now)).toEqual([["right", 0.8, 0, 5]]);
  });

  // This read comes once: matched by the number, the lamp took the right one's place, name and lock for good,
  // and its own record was marked nobody's.
  it("follows the bridge's id when a light before it is gone, with its zone and what the bridge holds", () => {
    const old = room({ hueChannels: [LEFT, { ...RIGHT, locked: true }, { ...LAMP, ...inZone }].map(withoutKey), zones: [zone([1, 2])] });
    const held = [0, 1, 2].map((channelId) => ({ channelId, positionX: channelId / 10, positionY: 0 }));
    const area = read(["left", 0], ["lamp", 2]);
    const write = readLightsInRooms({ roomMap: old, hueBridgeSyncedPositions: { [AREA]: held } }, area)!;
    expect(write.roomMap!.hueChannels).toEqual([LEFT, { ...LAMP, ...inZone, channelIndex: 1 }]);
    expect(write.roomMap!.zones[0]!.channelIndices).toEqual([1]);
    expect(write.hueBridgeSyncedPositions![AREA]).toEqual([held[0], held[2]]);
    expect(readLights(old, area).moved).toBe(true);
  });

  it("goes by its number when it has no id, and never when it has another", () => {
    const { channelId: _none, ...early } = withoutKey(RIGHT);
    expect(standing(readLights(room({ hueChannels: [early] }), read(["left", 3], ["right", 5])).room)).toContainEqual(["right", 0.8, 1, 5]);
    const { room: now } = readLights(room({ hueChannels: [withoutKey(LEFT), withoutKey(RIGHT)] }), read(["left", 0], ["new", 2]));
    expect(now.hueChannels.find((light) => light.lightKey === "new:0")).toMatchObject({ x: 0, y: 0, zOrigin: "bridge" });
    expect(now.hueChannels).toHaveLength(2);
  });

  // An older build gives the light behind each number the bridge's id for it and leaves the last one's behind.
  it("of two with one id is the one the light was last shown at, in whatever order they are on file", () => {
    const shown = { ...withoutKey(RIGHT), channelId: 2 };
    for (const hueChannels of [[withoutKey(LEFT), shown, withoutKey(LAMP)], [withoutKey(LAMP), withoutKey(LEFT), shown]]) {
      const { room: now } = readLights(room({ hueChannels }), read(["left", 0], ["lamp", 2]));
      expect(now.hueChannels.find((light) => light.lightKey === "lamp:0")).toMatchObject({ label: "right", x: 0.8, channelIndex: 1 });
      // The other stays on the map, where the user can still see what it was.
      expect(now.hueChannels).toContainEqual({ ...LAMP, lightKey: "" });
    }
  });
});

describe("every room, in one write", () => {
  const layouts: StoredRoomLayouts = {
    activeId: "a",
    rooms: [
      { id: "a" },
      { id: "b", name: "Bedroom", config: room({ hueChannels: [{ ...LEFT, x: -0.2 }, { ...RIGHT, x: 0.3, ...inZone }, { ...LAMP, x: 0.6 }], zones: [zone([1])] }) },
      { id: "c", config: room({ hueChannels: [] }) },
    ],
  };
  const stored = {
    roomMap: room(),
    roomLayouts: layouts,
    hueBridgeSyncedPositions: { [AREA]: [LEFT, RIGHT, LAMP].map(({ channelId, x, y }) => ({ channelId: channelId!, positionX: x, positionY: y })) },
  } satisfies Partial<ShellState>;

  it("renumbers the kept ones, their zones and what the bridge is known to hold", () => {
    const write = readLightsInRooms(stored, read("right", "lamp"))!;
    expect(standing(write.roomMap!)).toEqual([["right", 0.8, 0, 0], ["lamp", 0.1, 1, 1]]);
    const second = write.roomLayouts!.rooms[1]!;
    expect(second.name).toBe("Bedroom");
    expect(standing(second.config!)).toEqual([["right", 0.3, 0, 0], ["lamp", 0.6, 1, 1]]);
    expect(second.config!.zones[0]!.channelIndices).toEqual([0]);
    expect(second.config!.hueLightsAside).toEqual([{ ...LEFT, x: -0.2 }]);
    expect(write.hueBridgeSyncedPositions![AREA]).toEqual([
      { channelId: 0, positionX: 0.8, positionY: 0.5 },
      { channelId: 1, positionX: 0.1, positionY: 0.5 },
    ]);

    // Each room gives the light back its own place.
    const again = readLightsInRooms({ ...stored, ...write }, read("right", "lamp", "left"))!;
    expect(again.roomMap!.hueChannels.find((light) => light.label === "left")!.x).toBe(-0.8);
    expect(again.roomLayouts!.rooms[1]!.config!.hueChannels.find((light) => light.label === "left")!.x).toBe(-0.2);
  });

  // The page compares each light with the bridge's place for its id.
  it("follows the ids of what the bridge is known to hold when the order stays", () => {
    const ids = { ...stored, roomMap: room({ hueChannels: [LEFT, RIGHT, LAMP].map((light, i) => ({ ...light, channelId: i + 1 })) }) };
    const held = ids.roomMap.hueChannels.map(({ channelId, x }) => ({ channelId: channelId!, positionX: x, positionY: 0.5 }));
    const write = readLightsInRooms({ ...ids, hueBridgeSyncedPositions: { [AREA]: held } }, read("left", "right", "lamp"))!;
    expect(write.hueBridgeSyncedPositions![AREA]).toEqual(held.map((entry, channelId) => ({ ...entry, channelId })));
  });

  it("gives a light nobody has placed to the open room alone, and leaves an untouched one as it is", () => {
    const write = readLightsInRooms(stored, read("left", "right", "lamp", "new"))!;
    expect(write.roomMap!.hueChannels).toHaveLength(4);
    expect(write.roomLayouts).toBeUndefined();
    expect(write.hueBridgeSyncedPositions).toBeUndefined();
  });

  it("writes nothing when nothing changed", () => {
    expect(readLightsInRooms(stored, read("left", "right", "lamp"))).toBeNull();
    expect(readLightsInRooms({}, read())).toBeNull();
  });

  it("passes over a list of rooms it cannot read", () => {
    for (const roomLayouts of [{ activeId: "a", rooms: "x" }, { activeId: "a", rooms: [null, { id: "b", config: 3 }] }]) {
      const write = readLightsInRooms({ ...stored, roomLayouts: roomLayouts as unknown as StoredRoomLayouts }, read("right", "lamp"))!;
      expect(write.roomLayouts).toBeUndefined();
      expect(write.roomMap!.hueChannels).toHaveLength(2);
    }
  });

  it("opens a kept room with each light in its own place there, by its key", () => {
    // Numbered apart, as when one of the two was last read by a build that keeps no keys.
    const current = room({ hueChannels: [{ ...RIGHT, channelIndex: 0, channelId: 0 }, { ...LAMP, channelIndex: 1, channelId: 1 }] });
    const opened = reconcileRoomSwitch(current, layouts.rooms[1]!.config!, [], () => "new");
    expect(standing(opened).slice(0, 2)).toEqual([["right", 0.3, 0, 0], ["lamp", 0.6, 1, 1]]);
    // The left one's number is the right one's now: kept by its key, not dropped.
    expect(opened.hueChannels).toHaveLength(2);
    expect(opened.hueLightsAside).toEqual([{ ...LEFT, x: -0.2 }]);
    expect(opened.zones[0]!.channelIndices).toEqual([0]);
  });
});

describe("the editor's save, with the file renumbered since", () => {
  const start = room({ hueChannels: [LEFT, { ...RIGHT, ...inZone }, LAMP], zones: [zone([1])] });
  const file = readLights(start, read("right", "lamp")).room;

  it("puts a drag of a light on that light", () => {
    const next = { ...start, hueChannels: start.hueChannels.map((light) => (light.label === "lamp" ? { ...light, x: 0.7 } : light)) };
    const saved = mergeEditorSave(file, start, next);
    expect(standing(saved)).toEqual([["right", 0.8, 0, 0], ["lamp", 0.7, 1, 1]]);
    expect(saved.hueLightsAside).toEqual([LEFT]);
    expect(saved.zones).toBe(file.zones);
  });

  it("writes a zone's lights under the file's numbers", () => {
    const next = { ...start, zones: [zone([0, 1], { name: "Sofa" })] };
    const saved = mergeEditorSave(file, start, next);
    expect(saved.zones).toEqual([zone([0], { name: "Sofa" })]);
  });

  it("does not bring back the light that left, nor lose the one that came back", () => {
    const moved = { ...start, hueChannels: start.hueChannels.map((light) => (light.label === "left" ? { ...light, x: 0 } : light)) };
    expect(mergeEditorSave(file, start, moved).hueChannels.map((light) => light.label)).toEqual(["right", "lamp"]);

    const back = readLights(file, read("right", "lamp", "left")).room;
    const edited = { ...file, furniture: [{ id: "f", type: "sofa" as const, x: 1, y: 1, width: 1, height: 1 }] };
    expect(mergeEditorSave(back, file, edited).hueChannels).toHaveLength(3);
    expect(mergeEditorSave(back, file, edited).hueLightsAside).toBeUndefined();
  });

  it("puts an edit made before the first read with keys on its own light, and none on a light with its number", () => {
    const old = room({ hueChannels: [LEFT, RIGHT, { ...LAMP, ...inZone }].map(withoutKey), zones: [zone([1, 2])] });
    const now = readLights(old, read(["left", 0], ["lamp", 2])).room;
    const edited = (label: string) => ({ ...old, hueChannels: old.hueChannels.map((light) => (light.label === label ? { ...light, label: "Shelf" } : light)) });
    expect(standing(mergeEditorSave(now, old, edited("lamp")))).toEqual([["left", -0.8, 0, 0], ["Shelf", 0.1, 1, 2]]);
    // The right one left in that read, and its number is the lamp's.
    expect(mergeEditorSave(now, old, edited("right")).hueChannels).toEqual(now.hueChannels);
    const zoned = { ...old, zones: [zone([1, 2], { name: "Sofa" })] };
    expect(mergeEditorSave(now, old, zoned).zones).toEqual([zone([1], { name: "Sofa" })]);
  });

  it("puts no edit of a record that is no light's on the light that has its number by then", () => {
    const old = room({ hueChannels: [LEFT, RIGHT, { ...LAMP, lightKey: "" }] });
    const now = readLights(old, read("left", "right", "new")).room;
    const next = { ...old, hueChannels: [LEFT, RIGHT, { ...LAMP, lightKey: "", x: 0.7 }] };
    expect(mergeEditorSave(now, old, next).hueChannels).toEqual(now.hueChannels);
  });

  it("carries what a deleted zone did to a light set aside, and to it alone", () => {
    const zoned = readLights(room({ hueChannels: [{ ...LEFT, ...inZone }, RIGHT, LAMP], zones: [zone([0])] }), read("right", "lamp")).room;
    const edit = deleteZone(zoned, "z");
    if (!edit.ok) throw new Error(edit.refusal);
    const saved = mergeEditorSave(zoned, zoned, { ...zoned, ...edit.patch });
    expect(saved.hueLightsAside).toEqual([detachHueChannel({ ...LEFT, ...inZone }, zoned.zones)]);
  });

  it("finds nothing edited on a screen that took the same read", () => {
    const reader = lightReader(read("right", "lamp"));
    const shown = { ...start, imageLayers: [] };
    const [base, next] = [reader(start).room, reader(shown).room];
    expect(next.hueChannels).toBe(base.hueChannels);
    expect(next.zones).toBe(base.zones);
    expect(next.hueLightsAside).toBe(base.hueLightsAside);
    expect(standing(next)).toEqual(standing(file));
  });

  it("undoes nothing of the renumbering: a step back never puts a light under another's number", () => {
    let state = roomMapReducer(initialRoomMapState(), { type: "hydrate", roomId: "room-1", config: start });
    state = roomMapReducer(state, { type: "apply", patch: { hueChannels: start.hueChannels.map((light) => ({ ...light, y: 0 })) } });
    state = roomMapReducer(state, { type: "readLights", read: lightReader(read("right", "lamp")), resave: false });
    expect(state.past).toEqual([]);
    expect(roomMapReducer(state, { type: "undo" })).toBe(state);
  });
});

/**
 * The file in the hands of the last build that kept no keys, and back. Its own functions, as they were:
 * `fixtures/huePlacesBeforeKeys.ts`.
 */
describe("a build that knows no keys, on the same file", () => {
  /** What its room map and its Hue page do with a read, and its save. */
  const reads = (config: RoomMapConfig, channels: HueAreaChannelInfo[]): RoomMapConfig => {
    const { resolved, needsWrite } = before.seedChannelPlacements(unkeyed(channels), before.hueChannelsForArea(config.hueChannels, AREA), config.zones);
    if (!needsWrite) return config;
    const next = { ...config, hueChannels: before.mergeHueChannels(config.hueChannels, resolved.map((light) => ({ ...light, entertainmentAreaId: AREA }))) };
    return before.mergeEditorSave(config, config, next);
  };
  const file = readLights(room({ hueChannels: [LEFT, { ...RIGHT, ...inZone }, LAMP], zones: [zone([1])] }), read("right", "lamp")).room;

  it("keeps the keys and the lights set aside through a read, an edit and a change of rooms", () => {
    const opened = reads(file, area("right", "lamp"));
    expect(opened).toBe(file);
    const edited = before.mergeEditorSave(file, file, { ...file, hueChannels: file.hueChannels.map((light) => (light.label === "lamp" ? { ...light, x: 0.4 } : light)) });
    expect(edited.hueLightsAside).toEqual([LEFT]);
    expect(edited.hueChannels.map(({ label, lightKey, x }) => [label, lightKey, x])).toEqual([["right", "right:0", 0.8], ["lamp", "lamp:0", 0.4]]);
    const switched = { ...file, ...before.reconcileLights(file, file) };
    expect(switched.hueChannels.map((light) => light.lightKey)).toEqual(["right:0", "lamp:0"]);
    expect(switched.hueLightsAside).toEqual([LEFT]);
  });

  it("still shifts every place when a light goes, and the next read here puts them back", () => {
    const start = room();
    const shifted = reads(start, area("right", "lamp"));
    // As it always did: the right one's channel has the left one's place and name.
    expect(before.seedChannelPlacements(unkeyed(area("right", "lamp")), shifted.hueChannels, []).resolved.map((light) => light.label)).toEqual(["left", "right"]);
    // But each record still says whose it is.
    const { room: now } = readLights(shifted, read("right", "lamp"));
    expect(standing(now)).toEqual([["right", 0.8, 0, 0], ["lamp", 0.1, 1, 1]]);
    expect(now.hueLightsAside).toEqual([expect.objectContaining({ label: "left", x: -0.8, locked: true, fixture: "playBar", facing: 90 })]);
  });

  it("seeds a light it finds again, which here goes back to the place that waited", () => {
    const seeded = reads(file, area("right", "lamp", "left"));
    expect(seeded.hueChannels.find((light) => light.channelIndex === 2)).toMatchObject({ x: 0, y: 0, zOrigin: "bridge" });
    const { room: now } = readLights(seeded, read("right", "lamp", "left"));
    expect(now.hueChannels.find((light) => light.channelIndex === 2)).toEqual({ ...LEFT, channelIndex: 2, channelId: 2 });
    expect(now.hueChannels).toHaveLength(3);
    expect(now.hueLightsAside).toBeUndefined();
  });

  // A running stream lists its channels where the app has put them, not where the bridge has them.
  it("seeds a light it finds again, which goes back while Hue is lit too", () => {
    const seeded = reads(file, area("right", "lamp", "left"));
    const lit = read("right", "lamp", "left");
    lit.channels[2] = { ...lit.channels[2]!, positionX: -0.8, positionY: 0.5, bridgePositionX: 0, bridgePositionY: 0 };
    const { room: now } = readLights(seeded, lit);
    expect(now.hueChannels.find((light) => light.channelIndex === 2)).toEqual({ ...LEFT, channelIndex: 2, channelId: 2 });
    expect(now.hueLightsAside).toBeUndefined();
  });

  it("has the last word on a light the user placed in it", () => {
    const seeded = reads(file, area("right", "lamp", "left"));
    const dragged = { ...seeded, hueChannels: seeded.hueChannels.map((light) => (light.channelIndex === 2 ? { ...light, x: -0.4 } : light)) };
    const { room: now } = readLights(dragged, read("right", "lamp", "left"));
    expect(now.hueChannels.find((light) => light.channelIndex === 2)).toMatchObject({ x: -0.4, lightKey: "left:0" });
    expect(now.hueLightsAside).toBeUndefined();
  });

  /** A place given in it to the light it shows under `channelIndex`. */
  const placedIn = (config: RoomMapConfig, channelIndex: number, x: number): RoomMapConfig =>
    before.mergeEditorSave(config, config, { ...config, hueChannels: config.hueChannels.map((light) => (light.channelIndex === channelIndex ? { ...light, x } : light)) });

  it("cannot place a light under a record that is no light's: the next read here gives it the bridge's", () => {
    const file = room({ hueChannels: [LEFT, RIGHT, { ...LAMP, lightKey: "" }] });
    const area = read("left", "right", "new");
    const dragged = placedIn(reads(file, area.channels), 2, -0.4);
    expect(dragged.hueChannels.find((light) => light.channelIndex === 2)).toMatchObject({ x: -0.4, lightKey: "" });
    const { room: now } = readLights(dragged, area);
    expect(now.hueChannels.find((light) => light.channelIndex === 2)).toMatchObject({ x: 0, lightKey: "new:0", zOrigin: "bridge" });
    expect(now.hueChannels).toHaveLength(3);
  });

  it("cannot place a light under another's record: the place goes with the light whose record it is", () => {
    const area = read("right", "lamp");
    // The right one, shown under the left one's record since the left one is gone.
    const dragged = placedIn(reads(room(), area.channels), 0, -0.4);
    const { room: now } = readLights(dragged, area);
    expect(standing(now)).toEqual([["right", 0.8, 0, 0], ["lamp", 0.1, 1, 1]]);
    expect(now.hueLightsAside).toEqual([expect.objectContaining({ label: "left", x: -0.4 })]);
  });
});
