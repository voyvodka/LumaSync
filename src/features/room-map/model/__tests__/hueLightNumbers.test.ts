import { describe, expect, it } from "vitest";

import type { HueAreaChannelInfo } from "@/shared/contracts/hue";
import { DEFAULT_ROOM_MAP, type HueChannelPlacement, type HueZone, type RoomMapConfig } from "@/shared/contracts/roomMap";
import type { StoredRoomLayouts } from "@/shared/contracts/roomLayouts";
import type { ShellState } from "@/shared/contracts/shell";

import { roomMapReducer, initialRoomMapState } from "../../state/roomMapReducer";
import { resolveHueChannelWorld } from "../hueChannelPosition";
import { lightReader, readLights, readLightsInRooms } from "../hueLightNumbers";
import { deleteZone } from "../hueZoneRules";
import { mergeEditorSave } from "../roomMapMerge";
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
});

describe("a record from before keys were kept", () => {
  it("is matched by its number and has its light's key from then on", () => {
    const { room: now, moved } = readLights(room({ hueChannels: [LEFT, RIGHT, LAMP].map(withoutKey) }), read("left", "right", "lamp"));
    expect(now.hueChannels).toEqual([LEFT, RIGHT, LAMP]);
    expect(moved).toBe(false);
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
});
