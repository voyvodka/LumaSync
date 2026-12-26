import { describe, expect, it } from "vitest";

import { FIRST_ROOM_ID, ROOM_LAYOUTS_MAX, type StoredRoomLayouts } from "@/shared/contracts/roomLayouts";
import { DEFAULT_ROOM_MAP, type HueChannelPlacement, type HueZone, resolveRoomFootprint, type RoomMapConfig, type UsbStripPlacement } from "@/shared/contracts/roomMap";
import type { LedStrip } from "@/shared/contracts/strips";
import { sameSnapshot, toSyncSnapshot } from "@/features/hue/model/hueSyncState";

import { backlightOf } from "../backlight";
import { isRoomMapEmpty } from "../roomTemplate";
import { buildFootprint, outsideOutline } from "../roomFootprint";
import { addRoom, copyRoom, deleteOpenRoom, deleteRoom, goBack, normalizeRoomLayouts, reconcileRoomSwitch, renameRoom, switchRoom } from "../roomLayouts";

const room = (patch: Partial<RoomMapConfig> = {}): RoomMapConfig => ({ ...DEFAULT_ROOM_MAP, ...patch });
const light = (channelIndex: number, patch: Partial<HueChannelPlacement> = {}): HueChannelPlacement => ({
  channelIndex,
  entertainmentAreaId: "area-1",
  channelId: channelIndex + 10,
  x: 0,
  y: 0,
  z: 0,
  ...patch,
});
const zone = (id: string, channelIndices: number[], patch: Partial<HueZone> = {}): HueZone => ({
  id,
  name: id,
  entertainmentAreaId: "area-1",
  centerX: 0,
  centerY: 0,
  centerZ: 0,
  // A 2 m cube in the 5 × 4 × 2.5 m default room.
  scaleX: 0.4,
  scaleY: 0.5,
  scaleZ: 0.8,
  channelIndices,
  borderColor: "#fff",
  ...patch,
});
let minted = 0;
const newStripId = () => `minted-${++minted}`;

describe("normalizeRoomLayouts", () => {
  it("reads a file from before layouts as its one room", () => {
    expect(normalizeRoomLayouts(undefined)).toEqual({ activeId: FIRST_ROOM_ID, rooms: [{ id: FIRST_ROOM_ID }] });
    expect(normalizeRoomLayouts({ activeId: 3, rooms: "x" })).toEqual({ activeId: FIRST_ROOM_ID, rooms: [{ id: FIRST_ROOM_ID }] });
  });

  it("keeps roomMap as the active room and drops what cannot be read", () => {
    const stored = {
      activeId: "a",
      rooms: [
        { id: "a", name: "  Salon  ", config: room() },
        { id: "b", name: "", config: room() },
        { id: "c" },
        { id: "b", config: room({ furniture: [] }) },
        { id: 4 },
      ],
    };
    expect(normalizeRoomLayouts(stored)).toEqual({ activeId: "a", rooms: [{ id: "a", name: "Salon" }, { id: "b", config: room() }] });
  });

  it("keeps the number a room is shown with, and none it cannot read", () => {
    const [a, b] = [{ of: "room", n: 3 }, { of: "name:Salon", n: 2 }];
    const bad = [{ of: "room", n: 0 }, { of: "room", n: 1.5 }, { n: 2 }, 2, null].map((number, i) => ({ id: `x${i}`, number, config: room() }));
    const read = normalizeRoomLayouts({ activeId: "a", rooms: [{ id: "a", number: a }, { id: "b", name: "Salon", number: b, config: room() }, ...bad] });
    expect(read.rooms.map((entry) => entry.number)).toEqual([a, b, undefined, undefined, undefined, undefined, undefined]);
  });

  it("brings back an active room the list lost, and keeps it when cutting to the limit", () => {
    const many = Array.from({ length: ROOM_LAYOUTS_MAX + 3 }, (_, i) => ({ id: `r${i}`, config: room() }));
    const read = normalizeRoomLayouts({ activeId: "lost", rooms: many });
    expect(read.rooms).toHaveLength(ROOM_LAYOUTS_MAX);
    expect(read.rooms[0]).toEqual({ id: "lost" });
  });
});

describe("reconcileRoomSwitch", () => {
  it("takes the other room's layout and places the current lights where it placed them", () => {
    const current = room({ hueChannels: [light(0, { x: 0.1 }), light(1, { x: 0.2 })] });
    const target = room({
      dimensions: { widthMeters: 6, depthMeters: 5, heightMeters: 2.7 },
      furniture: [{ id: "bed", type: "bed", x: 1, y: 1, width: 1.6, height: 2 }],
      hueChannels: [light(0, { x: -0.7, y: 0.4, z: 0.3, label: "Lamp", fixture: "floorLamp" }), light(7, { x: 0.9 })],
    });
    const next = reconcileRoomSwitch(current, target, [], newStripId);
    expect(next.dimensions.widthMeters).toBe(6);
    expect(next.furniture.map((f) => f.id)).toEqual(["bed"]);
    // Channel 1 the other room never placed; channel 7 the bridge has not said to be gone, so it stays.
    expect(next.hueChannels.map((c) => c.channelIndex)).toEqual([0, 1, 7]);
    expect(next.hueChannels[2]!.x).toBe(0.9);
    expect(next.hueChannels[0]).toMatchObject({ x: -0.7, y: 0.4, z: 0.3, label: "Lamp", fixture: "floorLamp", channelId: 10 });
    expect(next.hueChannels[1]!.x).toBe(0.2);
  });

  it("takes where a light looks from the room it opens, as it takes its place", () => {
    const lookAt = { dx: 0.3, dy: 0 };
    const opened = (here: HueChannelPlacement, there: HueChannelPlacement) =>
      switchRoom({ activeId: "a", rooms: [{ id: "a" }, { id: "b", config: room({ hueChannels: [there] }) }] }, room({ hueChannels: [here] }), "b", [], newStripId)!.roomMap.hueChannels[0]!.lookAt;
    expect(opened(light(0), light(0, { lookAt }))).toEqual(lookAt);
    expect(opened(light(0, { lookAt }), light(0))).toBeUndefined();
  });

  it("matches a light by the bridge's id when its ordinal moved", () => {
    const current = room({ hueChannels: [light(0, { channelId: 20, x: 0 })] });
    const target = room({ hueChannels: [light(3, { channelId: 20, x: 0.6 }), light(0, { channelId: 99, x: -0.6 })] });
    expect(reconcileRoomSwitch(current, target, [], newStripId).hueChannels[0]!.x).toBe(0.6);
  });

  it("keeps another area's same-numbered light apart", () => {
    const current = room({ hueChannels: [light(0, { entertainmentAreaId: "area-2", channelId: null, x: 0.3 })] });
    const target = room({ hueChannels: [light(0, { channelId: null, x: -0.9 })] });
    expect(reconcileRoomSwitch(current, target, [], newStripId).hueChannels[0]!.x).toBe(0.3);
  });

  it("renumbers the other room's zones onto the current lights, and unbinds a light from a zone it lacks", () => {
    const currentZone = zone("z-old", [1], { centerX: 0.5, scaleX: 0.2 });
    const current = room({
      hueChannels: [light(4, { channelId: 30 }), light(1, { zoneId: "z-old", zoneRelativePosition: { x: 1, y: 0, z: 0 } })],
      zones: [currentZone],
    });
    const target = room({
      hueChannels: [light(2, { channelId: 30, zoneId: "z-new", zoneRelativePosition: { x: 0, y: 0, z: 0 } })],
      zones: [zone("z-new", [2, 5])],
    });
    const next = reconcileRoomSwitch(current, target, [], newStripId);
    expect(next.zones).toEqual([zone("z-new", [4])]);
    expect(next.hueChannels[0]).toMatchObject({ channelIndex: 4, zoneId: "z-new" });
    const loose = next.hueChannels[1]!;
    expect(loose.zoneId).toBeUndefined();
    expect(loose.zoneRelativePosition).toBeUndefined();
    // Where the zone had it: its right edge.
    expect(loose.x).toBeCloseTo(0.7);
  });

  it("makes a kept room's zone a cube in metres when an older build wrote it otherwise", () => {
    // 1.5 × 2.4 × 2.5 m: the middle side, 2.4 m, on every side.
    const target = room({ zones: [zone("z-old", [], { scaleX: 0.3, scaleY: 0.6, scaleZ: 1 })] });
    const [cubed] = reconcileRoomSwitch(room({}), target, [], newStripId).zones;
    expect([cubed!.scaleX, cubed!.scaleY, cubed!.scaleZ].map((v) => Number(v.toFixed(6)))).toEqual([0.48, 0.6, 0.96]);
  });

  it("keeps the plugged-in strip's identity and takes the other room's placement of its port", () => {
    const current = room({
      usbStrips: [{ stripId: "s-live", portName: "/dev/a", ledCount: 120, ledsPerMeter: 60, startX: 0, startY: 0, endX: 1, endY: 0 }],
    });
    const target = room({
      tvAnchor: { x: 1, y: 0, width: 1.2, height: 0.08, backlightStripId: "s-old" },
      usbStrips: [
        { stripId: "s-old", portName: "/dev/a", ledCount: 60, startX: 2, startY: 0.1, endX: 3, endY: 0.1, mountHeightMeters: 1 },
        { stripId: "s-live", startX: 0, startY: 2, endX: 1, endY: 2, ledCount: 30 },
        { stripId: "s-gone", portName: "/dev/b", startX: 0, startY: 3, endX: 1, endY: 3, ledCount: 30 },
      ],
    });
    const next = reconcileRoomSwitch(current, target, [], newStripId);
    expect(next.usbStrips[0]).toEqual({
      stripId: "s-live",
      portName: "/dev/a",
      ledCount: 120,
      ledsPerMeter: 60,
      startX: 2,
      startY: 0.1,
      endX: 3,
      endY: 0.1,
      mountHeightMeters: 1,
    });
    // A drawn strip whose id the live one holds takes a new one; a port no saved strip is on is let go.
    expect(next.usbStrips[1]!.stripId).toMatch(/^minted-/);
    expect(next.usbStrips[2]).not.toHaveProperty("portName");
    expect(next.tvAnchor?.backlightStripId).toBe("s-live");
  });

  const saved = (portName: string, patch: Partial<LedStrip> = {}): LedStrip => ({ id: `led-${portName}`, enabled: true, transport: { kind: "serial", portName }, hardware: {}, ...patch });
  const run = (stripId: string, patch: Partial<UsbStripPlacement> = {}): UsbStripPlacement => ({ stripId, startX: 0.5, startY: 2, endX: 2, endY: 2, ledCount: 60, ...patch });
  const small = { widthMeters: 3.2, depthMeters: 3, heightMeters: 2.5 };

  it("lays a strip the other room never knew inside that room", () => {
    const live = run("s-live", { portName: "/dev/a", ledCount: 120, ledsPerMeter: 60, startX: 1, endX: 4.5 });
    const [laid, ...others] = reconcileRoomSwitch(room({ usbStrips: [live] }), room({ dimensions: small }), [saved("/dev/a")], newStripId).usbStrips;
    expect(others).toEqual([]);
    expect(laid).toEqual({ stripId: "s-live", portName: "/dev/a", ledCount: 120, ledsPerMeter: 60, startX: 1, startY: 1, endX: 2.2, endY: 1 });
  });

  it("lays it behind the screen there when that has none, and the next one beside it", () => {
    const tv = { x: 1, y: 0.1, width: 1.2, height: 0.1 };
    const current = room({ usbStrips: [run("a", { portName: "/dev/a" }), run("b", { portName: "/dev/b" })] });
    const next = reconcileRoomSwitch(current, room({ dimensions: small, tvAnchor: tv }), [saved("/dev/a"), saved("/dev/b")], newStripId);
    expect(backlightOf(next)?.strip.stripId).toBe("a");
    expect(next.usbStrips[1]).toMatchObject({ stripId: "b", startY: 1, endX: 2.2 });
  });

  it("keeps the strip inside a room cut where strips usually go", () => {
    const L = buildFootprint({ kind: "L", corner: "topRight", width: 2.4, depth: 1.6 }, small);
    const target = room({ dimensions: small, footprint: L });
    const [laid] = reconcileRoomSwitch(room({ usbStrips: [run("a", { portName: "/dev/a" })] }), target, [], newStripId).usbStrips;
    for (const at of [0, 0.25, 0.5, 0.75, 1]) {
      expect(outsideOutline(laid!.startX + (laid!.endX - laid!.startX) * at, laid!.startY, resolveRoomFootprint(target))).toBe(false);
    }
    expect(laid!.endX - laid!.startX).toBeGreaterThan(0.5);
  });

  it("gives the connected strip the one the other room has drawn, where it was drawn", () => {
    const drawn = run("drawn", { startX: 1, endX: 2.2, startY: 0.15, endY: 0.15 });
    const current = room({ usbStrips: [run("s-live", { portName: "/dev/a", ledCount: 120 })] });
    const target = room({ tvAnchor: { x: 1, y: 0.1, width: 1.2, height: 0.1, backlightStripId: "drawn" }, usbStrips: [drawn] });
    const next = reconcileRoomSwitch(current, target, [saved("/dev/a")], newStripId);
    expect(next.usbStrips).toEqual([{ ...drawn, stripId: "s-live", portName: "/dev/a", ledCount: 120 }]);
    expect(next.tvAnchor?.backlightStripId).toBe("s-live");
  });

  // Linked with no word on its place it read as one a connect left loose, and went behind the screen at the next open.
  it("holds a strip drawn off the screen there as it takes the port, as a connect does", () => {
    const drawn = run("drawn", { startX: 1.6, endX: 3, startY: 0.75, endY: 0.75 });
    const target = room({ tvAnchor: { x: 2, y: 0.1, width: 1.2, height: 0.1 }, usbStrips: [drawn] });
    const adopt = (live: Partial<UsbStripPlacement>) =>
      reconcileRoomSwitch(room({ usbStrips: [run("s-live", { portName: "/dev/a", ...live })] }), target, [saved("/dev/a")], newStripId);
    expect(adopt({}).usbStrips).toEqual([{ ...drawn, stripId: "s-live", portName: "/dev/a", ledsPerMeter: null }]);
    expect(backlightOf(adopt({}))).toBeNull();
    expect(adopt({ ledsPerMeter: 60 }).usbStrips[0]!.ledsPerMeter).toBe(60);
  });

  // Marked for good, a screen added later did not take it as its light, and a bare room counted as worked on.
  it("does not hold a strip its connect laid there, whose controller came back on another port", () => {
    const laid = run("s-old", { portName: "/dev/a", startX: 1, endX: 4, startY: 1, endY: 1 });
    const live = run("s-live", { portName: "/dev/b" });
    const next = reconcileRoomSwitch(room({ usbStrips: [live] }), room({ usbStrips: [laid] }), [saved("/dev/b")], newStripId);
    expect(next.usbStrips).toEqual([{ ...laid, stripId: "s-live", portName: "/dev/b" }]);
    expect(isRoomMapEmpty(next)).toBe(true);
  });

  it.each([
    ["two drawn strips could each be it", [run("d1"), run("d2", { startY: 1.5, endY: 1.5 })], [run("s-live", { portName: "/dev/a" })]],
    ["two are connected", [run("d1")], [run("s-live", { portName: "/dev/a" }), run("s-b", { portName: "/dev/b" })]],
    ["another is on a port there", [run("d1"), run("s-c", { portName: "/dev/c" })], [run("s-live", { portName: "/dev/a" })]],
  ])("lays it new when %s", (_why, theirs, live) => {
    const next = reconcileRoomSwitch(room({ usbStrips: live }), room({ usbStrips: theirs }), [saved("/dev/c")], newStripId);
    expect(next.usbStrips.slice(0, theirs.length)).toEqual(theirs);
    expect(next.usbStrips.slice(theirs.length).map((s) => s.stripId)).toEqual(live.map((s) => s.stripId));
  });

  it("knows a strip by its light, whatever port each room has for it", () => {
    const strips = [saved("/dev/new", { id: "desk" }), { ...saved("-"), id: "wall", transport: null }];
    const live = [run("s-live", { lightId: "desk", portName: "/dev/new", ledCount: 120 }), run("s-wall", { lightId: "wall" })];
    const theirs = [run("s-old", { lightId: "desk", portName: "/dev/old", startX: 1 }), run("s-w", { lightId: "wall", startX: 3, endX: 4 })];
    const next = reconcileRoomSwitch(room({ usbStrips: live }), room({ usbStrips: theirs }), strips, newStripId);
    expect(next.usbStrips).toEqual([{ ...theirs[0], stripId: "s-live", portName: "/dev/new", ledCount: 120 }, { ...theirs[1], stripId: "s-wall" }]);
    // One room says it by the port alone, as an older build does.
    const older = [run("s-old", { portName: "/dev/new", startX: 1 })];
    const met = reconcileRoomSwitch(room({ usbStrips: live.slice(0, 1) }), room({ usbStrips: older }), strips, newStripId);
    expect(met.usbStrips).toEqual([{ ...older[0], stripId: "s-live", lightId: "desk", ledCount: 120 }]);
    // Of no strip there is any more: a drawing.
    const gone = reconcileRoomSwitch(room(), room({ usbStrips: [run("s", { lightId: "gone", portName: "/dev/x" })] }), strips, newStripId);
    expect(gone.usbStrips).toEqual([run("s")]);
  });

  it("keeps the other room's strip, port and place when the room being left had it deleted", () => {
    const theirs = run("s-old", { portName: "/dev/a", corners: [{ x: 1, y: 1 }], ledsPerMeter: 30, locked: true });
    const next = reconcileRoomSwitch(room(), room({ usbStrips: [theirs] }), [saved("/dev/a")], newStripId);
    expect(next.usbStrips).toEqual([theirs]);
  });

  it("counts that strip's LEDs as LED Setup has them", () => {
    const layout: LedStrip["layout"] = {
      counts: { top: 40, right: 20, bottom: 40, left: 20 },
      bottomMissing: 0,
      cornerOwnership: "horizontal",
      visualPreset: "subtle",
      startAnchor: "top-start",
      direction: "cw",
      totalLeds: 120,
    };
    const next = reconcileRoomSwitch(room(), room({ usbStrips: [run("s-old", { portName: "/dev/a" })] }), [saved("/dev/a", { layout })], newStripId);
    expect(next.usbStrips[0]).toEqual(run("s-old", { portName: "/dev/a", ledCount: 120 }));
  });

  it("carries a field of the place this build does not know, and leaves the left room's behind", () => {
    const newer = { bends: [{ at: 0.5, to: 1.2 }] } as Partial<UsbStripPlacement>;
    const live = run("s-live", { portName: "/dev/a", ...({ folds: 3 } as Partial<UsbStripPlacement>) });
    const theirs = room({ usbStrips: [run("s-old", { portName: "/dev/a", ...newer })] });
    const next = reconcileRoomSwitch(room({ usbStrips: [live] }), theirs, [], newStripId);
    expect(next.usbStrips).toEqual([run("s-live", { portName: "/dev/a", ...newer })]);
  });

  it("does not carry the left room's word on where its strip lies to the other's", () => {
    const live = run("s-live", { portName: "/dev/a", ledsPerMeter: null });
    const next = reconcileRoomSwitch(room({ usbStrips: [live] }), room({ usbStrips: [run("s-old", { portName: "/dev/a" })] }), [], newStripId);
    expect(next.usbStrips[0]).not.toHaveProperty("ledsPerMeter");
  });

  it("keeps each run of one controller apart", () => {
    const runs = (ids: [string, string]) => [run(ids[0], { portName: "/dev/a", startY: 1, endY: 1, ledCount: 30 }), run(ids[1], { portName: "/dev/a", startY: 3, endY: 3, ledCount: 90 })];
    const paired = reconcileRoomSwitch(room({ usbStrips: runs(["a1", "a2"]) }), room({ usbStrips: runs(["b1", "b2"]).reverse() }), [], newStripId);
    expect(paired.usbStrips.map((s) => [s.stripId, s.startY])).toEqual([["a1", 3], ["a2", 1]]);
    const split = room({ usbStrips: runs(["b1", "b2"]) });
    expect(reconcileRoomSwitch(room({ usbStrips: [run("a1", { portName: "/dev/a" })] }), split, [], newStripId).usbStrips).toEqual(split.usbStrips);
  });

  it("keeps lights, places and zones only the other room knows, whatever the area", () => {
    const hueChannels = [
      light(0, { x: 0.1, zoneId: "z", zoneRelativePosition: { x: 0, y: 0, z: 0 } }),
      light(1, { x: 0.2, label: "Shelf" }),
      light(0, { x: 0.3, entertainmentAreaId: "area-2" }),
      light(2, { x: 0.4, entertainmentAreaId: undefined }),
    ];
    const target = room({ hueChannels, zones: [zone("z", [0])] });
    // As an older build's reset leaves the open room: nothing in it.
    const next = reconcileRoomSwitch(room(), target, [], newStripId);
    expect(next.hueChannels).toEqual(hueChannels);
    expect(next.zones).toEqual(target.zones);
  });

  it("lets go of a light whose number the bridge has given to another", () => {
    const current = room({ hueChannels: [light(1, { channelId: 50, x: 0.5 })] });
    const target = room({ hueChannels: [light(1, { channelId: 40, x: -0.5 }), light(1, { entertainmentAreaId: "area-2", x: 0.7 }), light(2, { x: 0.8 })], zones: [zone("z", [1, 2])] });
    const next = reconcileRoomSwitch(current, target, [], newStripId);
    expect(next.hueChannels.map((c) => [c.entertainmentAreaId, c.channelIndex, c.x])).toEqual([["area-1", 1, 0.5], ["area-2", 1, 0.7], ["area-1", 2, 0.8]]);
    expect(next.zones[0]!.channelIndices).toEqual([2]);
  });

  it("finds a light stored without its area by its number, once", () => {
    const loose = light(0, { entertainmentAreaId: undefined, channelId: null, x: -0.7, zoneId: "z", zoneRelativePosition: { x: 0, y: 0, z: 0 } });
    const current = room({ hueChannels: [light(0, { x: 0.1 }), light(0, { entertainmentAreaId: "area-2", x: 0.2 })] });
    const next = reconcileRoomSwitch(current, room({ hueChannels: [loose], zones: [zone("z", [0])] }), [], newStripId);
    expect(next.hueChannels.map((c) => [c.entertainmentAreaId, c.channelId, c.x])).toEqual([["area-1", 10, -0.7], ["area-2", 10, 0.2]]);
    expect(next.zones[0]!.channelIndices).toEqual([0]);
  });
});

describe("room operations", () => {
  const layouts: StoredRoomLayouts = { activeId: "a", rooms: [{ id: "a", name: "Salon" }, { id: "b", config: room({ furniture: [] }) }] };
  const current = room({ tvAnchor: { x: 1, y: 0, width: 1, height: 0.1 } });

  it("stores the room left behind and makes the other one roomMap", () => {
    const write = switchRoom(layouts, current, "b", [], newStripId)!;
    expect(write.roomLayouts).toEqual({ activeId: "b", rooms: [{ id: "a", name: "Salon", config: current }, { id: "b" }] });
    expect(write.roomMap.tvAnchor).toBeUndefined();
    expect(switchRoom(layouts, current, "a", [], newStripId)).toBeNull();
    expect(switchRoom(layouts, current, "nope", [], newStripId)).toBeNull();
  });

  it("adds a room as the active one, up to the limit", () => {
    const write = addRoom(layouts, current, { id: "c", name: "Ofis", config: room() })!;
    expect(write.roomLayouts.activeId).toBe("c");
    expect(write.roomLayouts.rooms.map((r) => r.id)).toEqual(["a", "b", "c"]);
    expect(write.roomLayouts.rooms[0]!.config).toBe(current);
    const full: StoredRoomLayouts = { activeId: "r0", rooms: Array.from({ length: ROOM_LAYOUTS_MAX }, (_, i) => ({ id: `r${i}`, config: room() })) };
    expect(addRoom(full, current, { id: "x", config: room() })).toBeNull();
  });

  it("renames, and a blank name goes back to the default", () => {
    expect(renameRoom(layouts, "a", "  Oturma odası ")!.rooms[0]).toEqual({ id: "a", name: "Oturma odası" });
    expect(renameRoom(layouts, "a", "   ").rooms[0]).toEqual({ id: "a" });
  });

  it("goes back to the room a new one was made beside, and drops the new one while nothing was done to it", () => {
    const made = room({ furniture: [{ id: "x", type: "bed", x: 0, y: 0, width: 1, height: 2 }], laidOut: { template: "bedroom" } });
    const beside = addRoom(layouts, current, { id: "c", config: made })!;
    const back = goBack(beside.roomLayouts, beside.roomMap, "a", [], newStripId)!;
    expect(back.roomMap).toEqual({ ...current, tvAnchor: current.tvAnchor });
    expect(back.roomLayouts).toEqual({ activeId: "a", rooms: [{ id: "a", name: "Salon" }, layouts.rooms[1]] });

    const worked = goBack(beside.roomLayouts, { ...made, laidOut: { template: "bedroom", edited: true } }, "a", [], newStripId)!;
    expect(worked.roomLayouts.rooms.map((r) => r.id)).toEqual(["a", "b", "c"]);
    // Setting where a lamp looks changes nothing of the template.
    const looking = goBack(beside.roomLayouts, { ...made, hueChannels: [light(0, { lookAt: { dx: 0.1, dy: 0 } })] }, "a", [], newStripId)!;
    expect(looking.roomLayouts.rooms.map((r) => r.id)).toEqual(["a", "b", "c"]);
    const named = goBack(renameRoom(beside.roomLayouts, "c", "Ofis"), made, "a", [], newStripId)!;
    expect(named.roomLayouts.rooms.map((r) => r.id)).toEqual(["a", "b", "c"]);
  });

  it("drops a copy on the way back unless something in it was moved, a light the bridge named since aside", () => {
    const lit = room({ ...current, hueChannels: [light(0)] });
    const copied = copyRoom(layouts, lit, "c")!;
    expect(copied.roomLayouts.rooms[2]).toEqual({ id: "c", name: "Salon" });
    const rooms = (now: RoomMapConfig) => goBack(copied.roomLayouts, now, "a", [], newStripId)!.roomLayouts.rooms.map((r) => r.id);
    expect(rooms(copied.roomMap)).toEqual(["a", "b"]);
    expect(rooms({ ...copied.roomMap, hueChannels: [light(0), light(1)] })).toEqual(["a", "b"]);
    expect(rooms({ ...copied.roomMap, hueChannels: [light(0, { x: 0.4 })] })).toEqual(["a", "b", "c"]);
    const lookAt = { dx: 0.1, dy: 0 };
    expect(rooms({ ...copied.roomMap, hueChannels: [light(0, { lookAt })] })).toEqual(["a", "b", "c"]);
    expect(rooms({ ...copied.roomMap, hueChannels: [light(0), light(1, { lookAt })] })).toEqual(["a", "b", "c"]);
    expect(rooms({ ...copied.roomMap, hueChannels: [light(0, { lookAt: null })] })).toEqual(["a", "b"]);
    expect(rooms({ ...copied.roomMap, zones: [zone("z", [])] })).toEqual(["a", "b", "c"]);
  });

  it("deletes the open room for the one before it, else the one after, and never the last", () => {
    const three: StoredRoomLayouts = { activeId: "b", rooms: [{ id: "a", config: room() }, { id: "b" }, { id: "c", config: room() }] };
    expect(deleteOpenRoom(three, current, [], newStripId)!.roomLayouts).toEqual({ activeId: "a", rooms: [{ id: "a" }, { id: "c", config: room() }] });
    expect(deleteOpenRoom({ activeId: "a", rooms: [{ id: "a" }, three.rooms[2]!] }, current, [], newStripId)!.roomLayouts).toEqual({ activeId: "c", rooms: [{ id: "c" }] });
    expect(deleteOpenRoom({ activeId: "a", rooms: [{ id: "a" }] }, current, [], newStripId)).toBeNull();
  });

  it("puts lights saved to the bridge back where it has them, so the bridge is up to date again", () => {
    const home = room({ hueChannels: [light(0, { x: 0.3 }), light(1, { x: -0.3 })] });
    const onBridge = toSyncSnapshot(home.hueChannels);
    const away = switchRoom({ activeId: "a", rooms: [{ id: "a" }, { id: "b", config: room({ hueChannels: [light(0, { x: 0.9 })] }) }] }, home, "b", [], newStripId)!;
    expect(sameSnapshot(toSyncSnapshot(away.roomMap.hueChannels), onBridge)).toBe(false);
    const again = switchRoom(away.roomLayouts, away.roomMap, "a", [], newStripId)!;
    expect(sameSnapshot(toSyncSnapshot(again.roomMap.hueChannels), onBridge)).toBe(true);
  });

  it("never deletes the active room or the last one", () => {
    expect(deleteRoom(layouts, "a")).toBeNull();
    expect(deleteRoom(layouts, "b")!.rooms).toEqual([{ id: "a", name: "Salon" }]);
    expect(deleteRoom({ activeId: "a", rooms: [{ id: "a" }] }, "a")).toBeNull();
  });
});
