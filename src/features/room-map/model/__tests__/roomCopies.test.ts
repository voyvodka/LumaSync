import type { TFunction } from "i18next";
import { describe, expect, it } from "vitest";

import { REMOVED_ROOMS_MAX, type StoredChangedRoom, type StoredRemovedRoom, type StoredRoomCopies } from "@/shared/contracts/roomCopies";
import { ROOM_LAYOUTS_MAX, type StoredRoomLayouts } from "@/shared/contracts/roomLayouts";
import { DEFAULT_ROOM_MAP, type HueChannelPlacement, type RoomMapConfig, type UsbStripPlacement } from "@/shared/contracts/roomMap";
import type { SavedStrip } from "@/features/strips/model/placementStrip";

import { readLightsInRooms } from "../hueLightNumbers";
import { underArea } from "../movedArea";
import { copiesAfterList, copiesWrite, copyAfterOutside, copyOfNow, putBackKept, putBackOpen, roomCopiesOf, setRoomAside, takeRoomIn, withCopy } from "../roomCopies";
import { switchRoom } from "../roomLayouts";
import { removedRoomName, roomNames } from "../roomNames";
import { roomVersion } from "../roomVersion";
import { mapStoredRooms, normalizeRoomCopies } from "../storedRooms";
import parity from "./fixtures/roomCopies.parity.json";
import { EVERY_ROOM } from "./fixtures/showroom";

const t = ((key: string, words?: { N?: string }) => (key === "roomMap:rooms.defaultName" ? `Room ${words?.N}` : key)) as unknown as TFunction;
const piece = (id: string) => ({ id, type: "sofa" as const, x: 1, y: 2, width: 2, height: 1 });
const room = (patch: Partial<RoomMapConfig> = {}): RoomMapConfig => ({ ...DEFAULT_ROOM_MAP, ...patch });
const furnished = (...ids: string[]) => room({ furniture: ids.map(piece) });
const NONE: StoredRoomCopies = { changed: [], removed: [] };
const copyOf = (roomId: string, config: RoomMapConfig, left = config): StoredChangedRoom => ({ roomId, config, at: 1, left: roomVersion(left) });
const removedRoom = (id: string, patch: Partial<StoredRemovedRoom> = {}): StoredRemovedRoom => ({ id, place: 0, at: 1, config: furnished(id), ...patch });
const strip = (stripId: string, portName: string | undefined, patch: Partial<UsbStripPlacement> = {}): UsbStripPlacement => ({
  stripId, startX: 1, startY: 0, endX: 3, endY: 0, ledCount: 60, ...(portName ? { portName } : {}), ...patch,
});
const saved = (id: string, portName: string): SavedStrip => ({ id, transport: { kind: "serial", portName } }) as SavedStrip;
const never = () => {
  throw new Error("no id was to be made");
};

describe("the copy of a room", () => {
  const [was, first, second, mine] = [furnished("a"), furnished("a", "out"), furnished("a", "out", "out-2"), furnished("a", "out", "mine")];
  const copy = { config: was, at: 5, left: roomVersion(first) };

  it("is of before the first change from outside, and stays that through more of them", () => {
    expect(copyAfterOutside(undefined, was, first, 5)).toEqual(copy);
    expect(copyAfterOutside(copy, first, second, 9)).toEqual({ ...copy, left: roomVersion(second) });
  });

  it("still tells the user's edits after another change from outside came on top of them", () => {
    expect(copyAfterOutside(copy, mine, furnished("a", "out", "mine", "out-2"), 9)).toEqual(copy);
  });

  it("is none once the room is as it was, and the next change starts from there", () => {
    expect(copyAfterOutside(copy, first, was, 9)).toBeUndefined();
    expect(copyOfNow(copy, was)).toBeUndefined();
    expect(copyOfNow(copy, mine)).toBe(copy);
    expect(copyAfterOutside(copy, was, second, 9)).toEqual({ config: was, at: 9, left: roomVersion(second) });
  });

  it("goes with its room out of the list, and the key with the last of them", () => {
    const copies = { changed: [copyOf("a", was), copyOf("b", was)], removed: [] };
    const both = { activeId: "b", rooms: [{ id: "a", config: was }, { id: "b" }] };
    expect(copiesAfterList(copies, both, { activeId: "b", rooms: [{ id: "b" }] }, was).changed.map((one) => one.roomId)).toEqual(["b"]);
    expect(copiesAfterList(copies, both, both, was)).toBe(copies);
    expect(copiesWrite(copies, NONE)).toEqual({ roomCopies: undefined });
    expect(copiesWrite(copies, copies)).toEqual({});
  });

  it("does not take a room that opens for an edited one", () => {
    const opened = { ...first, usbStrips: [strip("s", "COM3")] };
    const copies = { changed: [copyOf("a", was, first)], removed: [] };
    const from = (config: RoomMapConfig) => ({ activeId: "b", rooms: [{ id: "a", config }, { id: "b" }] });
    const to = { activeId: "a", rooms: [{ id: "a" }, { id: "b", config: was }] };
    expect(copiesAfterList(copies, from(first), to, opened).changed[0]!.left).toBe(roomVersion(opened));
    expect(copiesAfterList(copies, from(mine), to, opened)).toBe(copies);
  });
});

describe("the strips of a room that is put back", () => {
  const laid = { startX: 0.4, ledsPerMeter: 60 };
  const back = (now: UsbStripPlacement, copy: UsbStripPlacement) => putBackKept(room({ usbStrips: [now] }), room({ usbStrips: [copy] })).usbStrips[0];

  it("are of the lights they are of by now, in the places the copy has", () => {
    const now = strip("s", "COM9", { lightId: "desk", ledCount: 90 });
    expect(back(now, strip("s", "COM3", laid))).toEqual({ ...strip("s", "COM9", laid), lightId: "desk", ledCount: 90 });
    // The id alone is news: the count is the copy's.
    const same = strip("s", "COM9", { ...laid, ledCount: 30 });
    expect(back(now, same)).toEqual({ ...same, lightId: "desk" });
    // An older build moved it, which kept the id.
    const older = strip("s", "COM9", laid);
    expect(back(strip("s", "COM9"), { ...older, lightId: "desk" })).toEqual({ ...older, lightId: "desk" });
  });

  it("are left alone where nothing says another light", () => {
    const own = strip("s", "COM3", { lightId: "desk" });
    expect(back(own, own)).toBe(own);
    expect(back(strip("other", "COM9"), own)).toBe(own);
  });
});

describe("roomVersion", () => {
  const light: HueChannelPlacement = { channelIndex: 0, channelId: 4, lightKey: "a:0", entertainmentAreaId: "area-1", x: 0.1, y: 0.2, z: 0.3 };
  const zone = { id: "z", name: "Desk", entertainmentAreaId: "area-1", centerX: 0, centerY: 0, centerZ: 0, scaleX: 0.4, scaleY: 0.5, scaleZ: 0.8, channelIndices: [0], borderColor: "#fff" };
  const full = room({ hueChannels: [light, { ...light, channelIndex: 1, channelId: 5, lightKey: "b:0", x: 0.5 }], zones: [zone], usbStrips: [strip("s", "COM3")], furniture: [piece("sofa")] });

  it("is the same for what the bridge and a device say", () => {
    const said = room({
      ...full,
      hueChannels: [{ ...full.hueChannels[1]!, channelIndex: 0, channelId: 7 }, { ...light, channelIndex: 1, channelId: 9, entertainmentAreaId: "area-2" }],
      hueLightsAside: [light],
      zones: [{ ...zone, entertainmentAreaId: "area-2", channelIndices: [7] }],
      usbStrips: [strip("s", "COM9", { lightId: "desk", ledCount: 90 })],
      laidOut: { template: "bedroom", edited: true },
    });
    expect(roomVersion(said)).toBe(roomVersion(full));
  });

  it("is another for whatever a person can change", () => {
    const edits: Partial<RoomMapConfig>[] = [
      { hueChannels: [{ ...light, x: 0.11 }, full.hueChannels[1]!] },
      { hueChannels: [{ ...light, label: "Lamp" }, full.hueChannels[1]!] },
      // Two lamps in each other's places.
      { hueChannels: [{ ...light, x: 0.5 }, { ...full.hueChannels[1]!, x: 0.1 }] },
      { hueChannels: full.hueChannels.map(({ lightKey: _key, ...one }) => one) },
      { hueChannels: [{ ...light, lightKey: null, x: 0.5 }, { ...full.hueChannels[1]!, lightKey: null, x: 0.1 }] },
      { zones: [{ ...zone, scaleX: 0.5 }] },
      { usbStrips: [strip("s", "COM3", { endX: 2.9 })] },
      { furniture: [{ ...piece("sofa"), rotation: 15 }] },
      { furniture: [] },
      { dimensions: { ...full.dimensions, widthMeters: 5.1 } },
      { surfaces: { floor: "oak" } },
      { imageLayers: [{ id: "i", path: "p", label: "Plan", offsetX: 0, offsetY: 0, scale: 1 }] },
    ];
    expect(new Set([full, ...edits.map((edit) => ({ ...full, ...edit }))].map(roomVersion)).size).toBe(edits.length + 1);
  });

  it("survives the file: other key order, the last digit of a number, null for nothing", () => {
    const { dimensions, ...rest } = room({ ...full, hueChannels: full.hueChannels.map((one) => ({ zoneId: null, ...one, x: one.x + Number.EPSILON / 4 })), furniture: [{ ...piece("sofa"), rotation: 0 }] });
    expect(roomVersion({ ...rest, zones: rest.zones, dimensions })).toBe(roomVersion(full));
  });
});

describe("a room removed from outside", () => {
  const layouts: StoredRoomLayouts = {
    activeId: "a",
    rooms: [{ id: "a" }, { id: "b", config: furnished("b-sofa") }, { id: "c", name: "Salon", config: furnished("c-sofa") }],
  };
  const now = (copies = NONE, list = layouts) => ({ layouts: list, open: furnished("a-sofa"), copies });

  it("is kept aside whole with its own copy, and comes back to its place and name without being opened", () => {
    const own = copyOf("b", furnished("b-before"), furnished("b-sofa"));
    const gone = setRoomAside(now({ changed: [own], removed: [] }), "b", 7, [], never, t);
    if (typeof gone === "string") throw new Error(gone);
    expect(gone.roomMap.furniture).toEqual([piece("a-sofa")]);
    expect(gone.roomLayouts.rooms.map((one) => one.id)).toEqual(["a", "c"]);
    const { roomId: _id, ...before } = own;
    expect(gone.roomCopies).toEqual({ changed: [], removed: [{ id: "b", number: { of: "room", n: 2 }, place: 1, at: 7, config: furnished("b-sofa"), before }] });
    expect(removedRoomName(gone.roomCopies.removed[0]!, t)).toBe("Room 2");

    const back = takeRoomIn({ ...now(gone.roomCopies), layouts: gone.roomLayouts }, "b", never, t);
    if (typeof back === "string") throw new Error(back);
    expect(back.roomLayouts).toEqual(layouts);
    expect(back.roomCopies).toEqual({ changed: [own], removed: [] });
  });

  it("leaves the open room for its neighbour, and what was open is what is kept", () => {
    const gone = setRoomAside(now(), "a", 7, [], never, t);
    if (typeof gone === "string") throw new Error(gone);
    expect(gone.roomLayouts.activeId).toBe("b");
    expect(gone.roomMap.furniture).toEqual([piece("b-sofa")]);
    expect(gone.roomCopies.removed[0]).toMatchObject({ id: "a", place: 0, config: { furniture: [piece("a-sofa")] } });
    expect(roomNames(gone.roomLayouts, gone.roomMap, t).get("b")).toBe("Room 2");
  });

  it("is refused as the last one, as one that is gone, and as the seventh", () => {
    const six = { changed: [], removed: Array.from({ length: REMOVED_ROOMS_MAX }, (_, i) => removedRoom(`r${i}`)) };
    expect(setRoomAside(now(six), "b", 7, [], never, t)).toBe("full");
    expect(setRoomAside(now(six), "nowhere", 7, [], never, t)).toBe("gone");
    expect(setRoomAside(now(NONE, { activeId: "a", rooms: [{ id: "a" }] }), "a", 7, [], never, t)).toBe("last");
  });

  it("takes no other room's name when it comes back, nor its id", () => {
    const list: StoredRoomLayouts = { activeId: "a", rooms: [{ id: "a" }, { id: "b", config: room() }, { id: "c", config: room() }] };
    const copies = { changed: [], removed: [removedRoom("c", { number: { of: "room", n: 3 }, place: 1 })] };
    const back = takeRoomIn({ layouts: list, open: room(), copies }, "c", () => "c2", t);
    if (typeof back === "string") throw new Error(back);
    expect(back.roomLayouts.rooms.map((one) => one.id)).toEqual(["a", "c2", "b", "c"]);
    expect([...roomNames(back.roomLayouts, {}, t)].sort()).toEqual([["a", "Room 1"], ["b", "Room 2"], ["c", "Room 3"], ["c2", "Room 4"]]);
  });

  it("stays aside while there are twelve rooms, and six wait beside them", () => {
    const rooms = Array.from({ length: ROOM_LAYOUTS_MAX }, (_, i) => (i === 0 ? { id: "r0" } : { id: `r${i}`, config: room() }));
    const copies = { changed: [], removed: Array.from({ length: REMOVED_ROOMS_MAX }, (_, i) => removedRoom(`gone-${i}`)) };
    const twelve = { layouts: { activeId: "r0", rooms }, open: room(), copies };
    expect(takeRoomIn(twelve, "gone-3", never, t)).toBe("full");
    const eleven = { ...twelve, layouts: { activeId: "r0", rooms: rooms.slice(0, -1) } };
    const back = takeRoomIn(eleven, "gone-3", never, t);
    if (typeof back === "string") throw new Error(back);
    expect(back.roomLayouts.rooms).toHaveLength(ROOM_LAYOUTS_MAX);
    expect(back.roomCopies.removed.map((one) => one.id)).toEqual(["gone-0", "gone-1", "gone-2", "gone-4", "gone-5"]);
    expect(setRoomAside({ ...eleven, copies: back.roomCopies, layouts: back.roomLayouts }, "r5", 8, [], never, t)).not.toBe("full");
  });
});

describe("a room put back", () => {
  const light = (name: string, channelIndex: number, x: number, area = "area-1"): HueChannelPlacement => ({
    channelIndex, channelId: channelIndex, lightKey: `${name}:0`, entertainmentAreaId: area, x, y: 0.5, z: 0, label: name,
  });
  const plan = { id: "plan", path: "C:/data/room-map-backgrounds/plan.png", label: "Plan", offsetX: 1, offsetY: 2, scale: 1.5 };

  it("has its floor plan, and its strips where they lay, on the ports they have by now", () => {
    const copy = room({ imageLayers: [plan], usbStrips: [strip("s1", "COM3", { endX: 2.5, corners: [{ x: 2, y: 1 }] }), strip("s2", undefined, { startY: 3, endY: 3 })] });
    const current = room({ usbStrips: [strip("s1", "COM7", { ledCount: 90 }), strip("s2", "COM4", { ledCount: 30 })] });
    const back = putBackOpen(current, copy, [saved("one", "COM7"), saved("two", "COM4")], never);
    expect(back.imageLayers).toEqual([plan]);
    expect(back.usbStrips).toMatchObject([
      { stripId: "s1", portName: "COM7", ledCount: 90, endX: 2.5, corners: [{ x: 2, y: 1 }] },
      { stripId: "s2", portName: "COM4", ledCount: 30, startY: 3, endY: 3 },
    ]);
    expect(putBackKept(current, copy).usbStrips.map((one) => one.portName)).toEqual(["COM7", "COM4"]);
  });

  it("has each lamp in its own place after the area was made again, wherever its room was", () => {
    const zone = { id: "z", name: "Desk", entertainmentAreaId: "area-1", centerX: 0.4, centerY: 0.5, centerZ: 0, scaleX: 0.4, scaleY: 0.5, scaleZ: 0.8, channelIndices: [1], borderColor: "#fff" };
    const bound = { ...light("right", 1, 0.4), zoneId: "z", zoneRelativePosition: { x: 0, y: 0, z: 0 } };
    const copied = room({ hueChannels: [light("left", 0, -0.8), bound], zones: [zone] });
    const changed = room({ hueChannels: [light("left", 0, 0), light("right", 1, 0)] });
    const before = {
      roomMap: changed,
      roomLayouts: { activeId: "a", rooms: [{ id: "a" }, { id: "b", config: changed }] },
      roomCopies: { changed: [copyOf("a", copied, changed), copyOf("b", copied, changed)], removed: [removedRoom("c", { config: copied, before: copyOf("c", copied) })] },
    };
    // The bridge gives the new area another id, and its lights the other's numbers.
    const moved = { ...before, ...mapStoredRooms(before, (one) => underArea(one, "area-1", "area-2").room) };
    const channels = ["right", "left"].map((name, index) => ({ index, channelId: index, lightKey: `${name}:0`, lightIds: [], positionX: 0, positionY: 0, positionZ: 0, lightCount: 1, autoRegion: "center" as const }));
    const stored = { ...moved, ...readLightsInRooms(moved, { areaId: "area-2", channels }) };
    expect(JSON.stringify(stored)).not.toContain("area-1");
    // Nobody has edited a room by that.
    expect(roomCopiesOf(stored).changed.map((copy) => copy.edited)).toEqual([false, false]);

    const standing = (one: RoomMapConfig) => ({
      lights: Object.fromEntries(one.hueChannels.map((lamp) => [lamp.lightKey, [lamp.label, lamp.x, lamp.channelIndex, lamp.entertainmentAreaId, lamp.zoneId ?? null]])),
      zone: one.zones[0]?.channelIndices,
    });
    const whole = { lights: { "left:0": ["left", -0.8, 1, "area-2", null], "right:0": ["right", 0.4, 0, "area-2", "z"] }, zone: [0] };
    const { changed: copies, removed } = normalizeRoomCopies(stored.roomCopies);
    expect(standing(putBackOpen(stored.roomMap!, copies[0]!.config, [], never))).toEqual(whole);
    const kept = { activeId: "a", rooms: [{ id: "a" }, { id: "b", config: putBackKept(changed, copies[1]!.config) }] };
    expect(standing(switchRoom(kept, stored.roomMap!, "b", [], never)!.roomMap)).toEqual(whole);
    expect(standing(removed[0]!.config)).toEqual(whole);
    expect(standing(removed[0]!.before!.config)).toEqual(whole);
  });
});

describe("damaged copies", () => {
  it("cost only themselves", () => {
    const good = copyOf("a", furnished("a"));
    const read = normalizeRoomCopies({
      changed: [null, good, { roomId: "b" }, { ...good, config: furnished("twice") }, { config: room() }, { roomId: "c", config: { furniture: "x", dimensions: room().dimensions } }],
      removed: [
        "x",
        { id: "r", config: { ...furnished("r"), hueChannels: [null, 3] }, before: { config: 7 }, place: "first", at: "noon", name: 5, number: { n: 0 } },
        { config: room() },
        { id: "r", config: room() },
        { id: "gone", config: null },
      ],
      by: "a newer build",
    });
    expect(read.changed).toEqual([good, { roomId: "c", config: { ...room(), furniture: [] }, at: 0, left: "" }]);
    expect(read.removed.map(({ id, place, at, ...rest }) => [id, place, at, Object.keys(rest)])).toEqual([
      ["r", Number.MAX_SAFE_INTEGER, 0, ["config"]],
      ["removed-2", Number.MAX_SAFE_INTEGER, 0, ["config"]],
      ["r-3", Number.MAX_SAFE_INTEGER, 0, ["config"]],
    ]);
    expect(read.removed[0]!.config).toEqual(furnished("r"));
    expect(read).toHaveProperty("by", "a newer build");
    for (const nothing of [undefined, null, 3, "x", [], { changed: {}, removed: 4 }]) expect(normalizeRoomCopies(nothing)).toEqual(NONE);
  });

  it("never lose a room for there being many", () => {
    const removed = Array.from({ length: REMOVED_ROOMS_MAX + 3 }, (_, i) => removedRoom(`r${i}`));
    expect(normalizeRoomCopies({ changed: [], removed }).removed).toHaveLength(REMOVED_ROOMS_MAX + 3);
  });

  it("do not hold back the numbers of the lights in the open room", () => {
    const open = room({ hueChannels: [{ channelIndex: 1, channelId: 1, lightKey: "a:0", entertainmentAreaId: "area", x: 0.3, y: 0, z: 0 }] });
    const channels = [{ index: 0, channelId: 0, lightKey: "a:0", lightIds: [], positionX: 0, positionY: 0, positionZ: 0, lightCount: 1, autoRegion: "center" as const }];
    const copies = { changed: [{ roomId: "x", config: { dimensions: {}, hueChannels: "broken" } }], removed: 4 } as unknown as StoredRoomCopies;
    expect(readLightsInRooms({ roomMap: open, roomCopies: copies }, { areaId: "area", channels })?.roomMap?.hueChannels[0]).toMatchObject({ channelIndex: 0, x: 0.3 });
  });
});

describe("roomCopies.parity.json", () => {
  // Rust finds the floor plans to keep in this very file (`background.rs`): under other names it would delete them.
  it("is what a changed room and a removed one leave", () => {
    const withPlan = (name: string) => ({ dimensions: {}, imageLayers: [{ id: "i", path: `/app/room-map-backgrounds/${name}.png` }] }) as unknown as RoomMapConfig;
    const now = furnished("out");
    const copies = withCopy(withCopy(NONE, "b", copyAfterOutside(undefined, withPlan("before"), now, 1)), "c", copyAfterOutside(undefined, withPlan("changed"), now, 1));
    const layouts = { activeId: "c", rooms: [{ id: "c" }, { id: "b", name: "Salon", config: withPlan("removed") }] };
    const gone = setRoomAside({ layouts, open: now, copies }, "b", 2, [], never, t);
    if (typeof gone === "string") throw new Error(gone);
    const asStored = JSON.stringify(gone.roomCopies).split(roomVersion(now)).join("LEFT");
    expect(JSON.parse(asStored)).toEqual(parity.roomCopies);
  });
});

describe("the size of the file", () => {
  it("stays under a megabyte with every room changed, six removed, and each as full as a room can be", () => {
    const fullest = EVERY_ROOM.map((one) => one.config()).reduce((a, b) => (JSON.stringify(a).length > JSON.stringify(b).length ? a : b));
    const config = { ...fullest, hueChannels: Array.from({ length: 20 }, (_, i): HueChannelPlacement => ({ channelIndex: i, channelId: i, lightKey: `${"0".repeat(36)}:${i}`, entertainmentAreaId: "0".repeat(36), x: 0.123456789, y: 0.2, z: 0.3, zOrigin: "user", label: `Lamp ${i}` })) };
    const ids = Array.from({ length: ROOM_LAYOUTS_MAX }, (_, i) => `r${i}`);
    const state = {
      roomMap: config,
      roomLayouts: { activeId: "r0", rooms: ids.map((id, i) => (i === 0 ? { id } : { id, config })) },
      roomCopies: {
        changed: ids.map((id) => copyOf(id, config)),
        removed: Array.from({ length: REMOVED_ROOMS_MAX }, (_, i) => removedRoom(`x${i}`, { config, before: copyOf("", config) })),
      },
    };
    const size = JSON.stringify({ "shell-state": state }, null, 2).length;
    expect(size).toBeGreaterThan(300_000);
    expect(size).toBeLessThan(1_000_000);
  });
});
