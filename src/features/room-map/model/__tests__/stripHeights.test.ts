// A strip's points keep their heights through everything the room does to it, and a build that knows
// none of them keeps the strip.
import { describe, expect, it } from "vitest";

import { DEFAULT_ROOM_MAP, type RoomMapConfig, resolveStripRises, stripPath, stripRunLength, type UsbStripPlacement } from "@/shared/contracts/roomMap";

import { initialRoomMapState, roomMapReducer, type RoomMapPatch } from "../../state/roomMapReducer";
import { backlightOf } from "../backlight";
import { landCarried } from "../carryLanding";
import { moveGroup } from "../groupMove";
import { liesAsConnected, liesAsHeld, newStripPlace } from "../newStripPlace";
import { usbStripObjectId } from "../objectId";
import { reconcileRoomSwitch } from "../roomLayouts";
import { mergeEditorSave } from "../roomMapMerge";
import { ROOM_OBJECT_KINDS } from "../roomObjectKinds";
import { resizeRoom, resizeRoomFromSide, shiftedContents } from "../roomResize";
import { applyRoomTemplate } from "../roomTemplate";
import { addStripCorner, removeStripCorner } from "../stripCorners";
import { withPointAt, withPointHeight } from "../stripPath";
import * as before from "./fixtures/stripsBeforeHeights";

/** Up the left of a door, over it and down its right. */
const door: UsbStripPlacement = {
  stripId: "door",
  portName: "COM3",
  startX: 2,
  startY: 0.01,
  corners: [
    { x: 2, y: 0.01 },
    { x: 3, y: 0.01 },
  ],
  endX: 3,
  endY: 0.01,
  mountHeightMeters: 0,
  rises: [2.1, 2.1, 0],
  ledCount: 150,
  ledsPerMeter: 30,
};
const HEIGHTS = [0, 2.1, 2.1, 0];
const ref = { kind: "usb", stripId: "door" } as const;
const room = (over: Partial<RoomMapConfig> = {}): RoomMapConfig => ({ ...DEFAULT_ROOM_MAP, dimensions: { widthMeters: 5, depthMeters: 4, heightMeters: 2.6 }, tvAnchor: undefined, usbStrips: [door], ...over });
const heights = (strip: UsbStripPlacement | undefined) => strip && stripPath(strip).map((p) => p.z + (strip.mountHeightMeters ?? 0));
const kept = (patch: Partial<RoomMapConfig> | null, id = "door") => {
  const strip = patch?.usbStrips?.find((s) => s.stripId === id);
  expect(heights(strip)).toEqual(HEIGHTS);
  expect(stripRunLength(strip!)).toBeCloseTo(5.2, 6);
  return strip!;
};

describe("a strip's heights", () => {
  it("stay through a move, a step, a typed place and a group's move", () => {
    expect(kept(ROOM_OBJECT_KINDS.usb.moveTo(room(), ref, 1, 1)).endX).toBe(2);
    expect(kept(ROOM_OBJECT_KINDS.usb.nudge(room(), ref, { x: 1, y: 0, coarse: false })).startX).toBe(2.1);
    expect(kept(moveGroup(room(), new Set([usbStripObjectId("door")]), null, -0.5, 1)).corners?.[0]).toEqual({ x: 1.5, y: 1.01 });
    expect(kept(landCarried(room(), usbStripObjectId("door"), 1.5, 2, 0, { hueAreaId: null })).startX).toBe(1);
  });

  it("rise and sink together when the strip is carried up in the 3D room, none of them out of it", () => {
    const at = (rise: number, over: Partial<UsbStripPlacement> = {}) => landCarried(room({ usbStrips: [{ ...door, ...over }] }), usbStripObjectId("door"), 2.5, 0.01, 0, { hueAreaId: null }, { rise, centreY: 0 })!.usbStrips![0]!;
    expect(heights(at(0.3))).toEqual([0.3, 2.4, 2.4, 0.3].map((z) => expect.closeTo(z, 9)));
    expect(at(2).mountHeightMeters).toBe(0.488);
    expect(at(-1).mountHeightMeters).toBe(0);
    // One with no height of its own is raised from where it was drawn: the skirting here.
    expect(at(0.4, { mountHeightMeters: undefined, rises: undefined })).toMatchObject({ mountHeightMeters: 0.48, startX: 2 });
  });

  it("stay when a point is put elsewhere, which turns the strip", () => {
    const loaded = roomMapReducer(initialRoomMapState(), { type: "hydrate", roomId: "here", config: room() });
    const at = { x: 2, y: 1.01 };
    const turned = roomMapReducer(loaded, { type: "apply", patch: (cfg) => ({ usbStrips: cfg.usbStrips.map((s) => withPointAt(withPointAt(s, 2, at), 3, at)) }) });
    expect(kept(turned.config)).toMatchObject({ startX: 2, corners: [door.corners![0]!, at], endX: 2, endY: 1.01 });
  });

  it("stay through both ways the room changes size", () => {
    expect(kept(resizeRoom(room(), { widthMeters: 6, depthMeters: 4, heightMeters: 2.6 }, 100)).startX).toBe(2.5);
    const side = resizeRoomFromSide(room().dimensions, undefined, "left", 1)!;
    expect(kept(shiftedContents(room(), side.shift.x, side.shift.y, side, 100)).startX).toBe(3);
  });

  it("go with the room they were set in when the lights move to another", () => {
    const flat: UsbStripPlacement = { stripId: "now", portName: "COM3", startX: 1, startY: 1, endX: 3, endY: 1, ledCount: 90, ledsPerMeter: null };
    const back = kept(reconcileRoomSwitch(room({ usbStrips: [flat] }), room(), [], () => "new"), "now");
    // The count is the device's; `null` was the word on the place in the room just left.
    expect(back).toMatchObject({ ledCount: 90, ledsPerMeter: 30 });
    const away = reconcileRoomSwitch(room(), room({ usbStrips: [{ ...flat, ledsPerMeter: 60 }] }), [], () => "new").usbStrips[0]!;
    expect(resolveStripRises(away)).toBeNull();
    expect(stripRunLength(away)).toBe(2);
  });

  it("stay under a template that places no strip, and go with one that does", () => {
    kept(applyRoomTemplate(room(), room({ usbStrips: [] })));
    const placed = applyRoomTemplate(room(), room({ usbStrips: [{ stripId: "t", startX: 1, startY: 0.05, endX: 2, endY: 0.05, ledCount: 60 }] })).usbStrips[0]!;
    expect(placed).toMatchObject({ stripId: "door", ledCount: 150 });
    expect(resolveStripRises(placed)).toBeNull();
    kept(applyRoomTemplate(room({ usbStrips: [{ ...door, stripId: "mine", portName: undefined }] }), room()));
  });

  it("count as placed by the user, and tell a room that holds the strip from one that holds it flat", () => {
    const laid: UsbStripPlacement = { ...newStripPlace(room({ usbStrips: [] })), stripId: "own", portName: "COM3", ledCount: 60 };
    const raised = { ...laid, rises: [1.2] };
    expect(liesAsConnected(laid, room({ usbStrips: [laid] }))).toBe(true);
    expect(liesAsConnected(raised, room({ usbStrips: [raised] }))).toBe(false);
    expect(liesAsHeld(raised, raised, room())).toBe(true);
    expect(liesAsHeld(raised, laid, room())).toBe(false);
  });

  it("are the copy's too", () => {
    const { patch } = ROOM_OBJECT_KINDS.usb.duplicate(room(), ref, 0.2)!;
    const copy: UsbStripPlacement = patch.usbStrips![1]!;
    expect(copy.portName).toBeUndefined();
    expect(heights(copy)).toEqual(HEIGHTS);
  });

  it("are one undo step, and come back with a redo", () => {
    const loaded = roomMapReducer(initialRoomMapState(), { type: "hydrate", roomId: "here", config: room() });
    const patch: RoomMapPatch = (cfg) => ({ usbStrips: cfg.usbStrips.map((s) => withPointHeight(cfg, s, 1, 1.5)) });
    const edited = roomMapReducer(loaded, { type: "apply", patch });
    expect(heights(edited.config.usbStrips[0])).toEqual([0, 1.5, 2.1, 0]);
    const undone = roomMapReducer(edited, { type: "undo" });
    expect(heights(undone.config.usbStrips[0])).toEqual(HEIGHTS);
    expect(undone.past).toHaveLength(0);
    expect(heights(roomMapReducer(undone, { type: "redo" }).config.usbStrips[0])).toEqual([0, 1.5, 2.1, 0]);
  });

  it("come back from the file, beside what another writer stored meanwhile", () => {
    const flat = room({ usbStrips: [{ ...door, rises: undefined }] });
    const stored: RoomMapConfig = JSON.parse(JSON.stringify({ ...flat, usbStrips: [{ ...flat.usbStrips[0]!, ledCount: 160 }] }));
    const file: RoomMapConfig = JSON.parse(JSON.stringify(mergeEditorSave(stored, flat, { ...flat, usbStrips: [{ ...flat.usbStrips[0]!, rises: door.rises }] })));
    expect(kept(file).ledCount).toBe(160);
  });
});

describe("a strip on a port given heights", () => {
  const screen = { x: 1, y: 0.5, width: 1.2, height: 0.1 };
  const loose: UsbStripPlacement = { stripId: "s", portName: "COM3", startX: 1, startY: 1, endX: 2.2, endY: 1, ledCount: 60 };

  it("is where the user put it, and no longer a light left loose before the screen", () => {
    const loaded = { ...initialRoomMapState(), config: room({ tvAnchor: screen, usbStrips: [{ ...loose, startY: 3.9, endY: 3.9 }] }) };
    const raised = roomMapReducer(loaded, { type: "apply", patch: (cfg) => ({ usbStrips: cfg.usbStrips.map((s) => withPointHeight(cfg, s, 1, 1)) }) });
    expect(raised.config.usbStrips[0]).toMatchObject({ ledsPerMeter: null });
    expect(raised.config.usbStrips[0]!.startY).toBe(3.9);
  });

  it("is never guessed as the screen's", () => {
    expect(backlightOf({ ...room({ tvAnchor: screen }), usbStrips: [loose] })).not.toBeNull();
    expect(backlightOf({ ...room({ tvAnchor: screen }), usbStrips: [{ ...loose, rises: [1] }] })).toBeNull();
  });
});

describe("a build that knows corners and no heights", () => {
  const file = () => JSON.parse(JSON.stringify(door)) as UsbStripPlacement;

  it("reads the strip flat at its start's height, with its LEDs, density and port", () => {
    expect(before.stripPoints(file())).toHaveLength(4);
    expect(before.stripRunLength(file())).toBe(1);
    expect(file()).toMatchObject({ portName: "COM3", ledCount: 150, ledsPerMeter: 30, mountHeightMeters: 0 });
  });

  it("moves it and hands the heights back whole", () => {
    const moved = JSON.parse(JSON.stringify(before.translateStrip(file(), -1, 2))) as UsbStripPlacement;
    expect(moved.startX).toBe(1);
    expect(heights(moved)).toEqual(HEIGHTS);
  });

  it("leaves it level where it took a corner out, and an edit here clears the heights that no longer fit", () => {
    const shorter = before.removeStripCorner(file(), 0);
    expect(resolveStripRises(shorter)).toBeNull();
    expect(stripRunLength(shorter)).toBe(1);
    // One corner more would make the stale list fit again, each height on the wrong point.
    const bent = addStripCorner(shorter)!;
    expect(bent.corners).toHaveLength(2);
    expect(resolveStripRises(bent)).toBeNull();
    expect(removeStripCorner(shorter, 0).rises).toBeNull();
  });
});
