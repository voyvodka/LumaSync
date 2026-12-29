import { describe, expect, it } from "vitest";

import { DEFAULT_ROOM_MAP, type HueFixture, type LampStructure, type RoomMapConfig, STRUCTURE_LAMP, type UsbStripPlacement } from "@/shared/contracts/roomMap";

import { brandLampsOf, brandOf, withLooks } from "../brandLamps";
import { inLamps, withSegments } from "../hueLamps";
import { hueChannelObjectId, parseObjectId } from "../objectId";
import { lightPlaced } from "../placeLight";
import { mergeEditorSave } from "../roomMapMerge";
import { reconcileRoomSwitch } from "../roomLayouts";
import { resizeRoom } from "../roomResize";
import { roomObjectAdapter } from "../roomObjectKinds";
import { settledLights } from "../settledLights";

const panels = { id: "p", kind: STRUCTURE_LAMP, lightId: "panels", x: 1, y: 0.5, mountHeightMeters: 1.5, fixture: "hexPanels", later: { kept: true } } as unknown as LampStructure;
const door = { id: "d", kind: "door", x: 2, y: 0, width: 0.9, heightMeters: 2, hinge: "left", swing: "in" };
const unread = { kind: "of a build to come" };
const hue = { channelIndex: 0, channelId: 0, entertainmentAreaId: "a", x: 0.2, y: 0.3, z: 0 };
const stored = { ...DEFAULT_ROOM_MAP, hueChannels: [hue], structures: [unread, panels, door] } as unknown as RoomMapConfig;

const edited = (room: RoomMapConfig, edit: (shown: RoomMapConfig) => Partial<RoomMapConfig> | null): RoomMapConfig => ({ ...room, ...withSegments(room, edit(inLamps(room)) ?? {}) });
const lampIn = (room: RoomMapConfig) => inLamps(room).hueChannels.find((light) => brandOf(light))!;
const refOf = (room: RoomMapConfig) => parseObjectId(hueChannelObjectId(lampIn(room).channelIndex))!;

describe("a lamp of another brand in the stored room", () => {
  it("is moved as a Hue lamp and written in its own record alone, whatever else that holds", () => {
    const ref = refOf(stored);
    const moved = edited(stored, (shown) => roomObjectAdapter(ref).moveTo(shown, ref, 0, 0, { hueAreaId: "a" }));
    expect(moved.hueChannels).toBe(stored.hueChannels);
    const { widthMeters, depthMeters } = DEFAULT_ROOM_MAP.dimensions;
    expect(moved.structures).toEqual([unread, { ...panels, x: widthMeters / 2, y: depthMeters / 2 }, door]);
  });

  it("stays when what the room is built with is edited, and goes when it is taken out", () => {
    const doorless = edited(stored, ({ structures }) => ({ structures: structures!.filter(({ id }) => id !== "d") }));
    expect(doorless.structures).toEqual([unread, panels]);
    const ref = refOf(stored);
    const without = edited(stored, (shown) => roomObjectAdapter(ref).remove!(shown, ref));
    expect(without.structures).toEqual([unread, door]);
    expect(without.hueChannels).toEqual([hue]);
  });

  it("keeps what it was put there as, whatever its light is shown as while it is moved", () => {
    const ref = refOf(stored);
    const shown = inLamps(withLooks(stored, () => "keyboard"));
    expect(shown.hueChannels.find(brandOf)?.fixture).toBe("keyboard");
    const moved = withSegments(stored, roomObjectAdapter(ref).moveTo(shown, ref, 0, 0, { hueAreaId: "a" })!);
    expect(brandLampsOf({ structures: moved.structures })[0]).toMatchObject({ fixture: "hexPanels", lightId: "panels" });
  });

  it("keeps the look that was set on the screen while the editor held an older room", () => {
    const lookAt = { dx: 0.2, dy: 0 };
    const onFile = { ...stored, structures: [unread, { ...panels, lookAt }, door] } as unknown as RoomMapConfig;
    const next = { ...stored, structures: [unread, { ...panels, x: 3 }, door] } as unknown as RoomMapConfig;
    expect(brandLampsOf(mergeEditorSave(onFile, stored, next))).toEqual([{ ...panels, x: 3, lookAt }]);
  });
});

it("gives a light the one place that waits for its kind, and else a new one: a row as a strip, the rest as a lamp", () => {
  const isThere = (id: string) => id !== "panels";
  const wiz = { id: "wiz", brand: "wiz", device: null, deviceZones: null } as const;
  const taken = edited(stored, (shown) => lightPlaced(shown, wiz, isThere, { look: "bulb", said: "bulb" }, () => "new").patch);
  expect(brandLampsOf(taken)).toEqual([{ ...panels, lightId: "wiz", fixture: "bulb" }]);
  const beside = edited(stored, (shown) => lightPlaced(shown, wiz, () => true, { look: "bulb", said: "bulb" }, () => "new").patch);
  expect(brandLampsOf(beside)[1]).toMatchObject({ id: "new", lightId: "wiz", fixture: "bulb" });
  const row = { ...wiz, id: "row", device: { shape: "chain" } as never, deviceZones: 15 };
  const { usbStrips } = edited(stored, (shown) => lightPlaced(shown, row, () => true, { look: "lightstrip", said: "lightstrip" }, () => "new").patch);
  expect(usbStrips).toMatchObject([{ lightId: "row", ledCount: 15, mountHeightMeters: expect.any(Number) }]);
});

describe("a light that is a device now", () => {
  const as = (look: HueFixture | null, isGuess = false) => (id: string) => (id === "panels" ? { look, isGuess } : null);
  const headset = as("headset");
  const change = (room: RoomMapConfig, more: object) => ({ ...room, structures: room.structures!.map((entry) => (entry.id === "p" ? { ...entry, ...more } : entry)) }) as RoomMapConfig;

  it("goes from the wall to where one lies, once, and never from a locked place or by a word nobody knows", () => {
    expect(settledLights(stored, as(null))).toBe(stored);
    const laid = settledLights(stored, headset);
    const [lamp] = brandLampsOf(laid);
    expect(lamp).toMatchObject({ id: "p", fixture: "hexPanels", laidAs: "device", later: { kept: true } });
    expect(lamp!.mountHeightMeters).toBeLessThan(0.1);
    const moved = change(laid, { x: 3 });
    expect(settledLights(moved, headset)).toBe(moved);
    const locked = settledLights(change(stored, { locked: true }), headset);
    expect(brandLampsOf(locked)).toEqual([{ ...panels, locked: true, laidAs: "device" }]);
    const unlocked = change(locked, { locked: undefined });
    expect(settledLights(unlocked, headset)).toBe(unlocked);
    const later = change(stored, { laidAs: "hologram" });
    expect(settledLights(later, headset)).toBe(later);
  });

  it("gives its strip back as it was laid out once it is none, and is guessed out of none", () => {
    const strip = { stripId: "s", startX: 0, startY: 0, endX: 1, endY: 2, corners: [{ x: 1, y: 0 }], rises: [0, 1], ledCount: 40, mountHeightMeters: 0.4, lightId: "panels" } as UsbStripPlacement;
    const row = { ...stored, structures: [door], usbStrips: [strip], tvAnchor: { x: 1, y: 0, width: 1, height: 0.1, backlightStripId: "s" } } as unknown as RoomMapConfig;
    expect(settledLights(row, as("deskDevice", true))).toBe(row);
    const laid = settledLights(row, as("keyboard"));
    expect(laid.usbStrips).toEqual([]);
    expect(brandLampsOf(laid)).toMatchObject([{ lightId: "panels", fixture: "keyboard" }]);
    expect(settledLights(laid, as("lightstrip"))).toEqual(row);
    expect(settledLights(laid, as("deskDevice", true))).toEqual(row);
    const locked = { ...row, usbStrips: [{ ...strip, locked: true }] };
    const kept = settledLights(locked, headset);
    expect(kept.usbStrips).toEqual([{ ...strip, locked: true, laidAs: "device" }]);
    const unlocked = { ...kept, usbStrips: [{ ...kept.usbStrips[0]!, locked: undefined }] };
    expect(settledLights(unlocked, headset)).toBe(unlocked);
  });

  it("keeps the strip of each room, and in it, through another room and through a smaller one", () => {
    const strip = { stripId: "s", startX: 1, startY: 3, endX: 4.5, endY: 3, ledCount: 40, mountHeightMeters: 0.4, lightId: "panels" } as UsbStripPlacement;
    const room = { ...stored, hueChannels: [], structures: [door], usbStrips: [strip] } as unknown as RoomMapConfig;
    const other = { ...room, usbStrips: [{ ...strip, startX: 0, startY: 0, endX: 0, endY: 2 }] };
    const saved = [{ id: "panels", transport: null }] as never;
    const laid = settledLights(room, as("keyboard"));
    const back = reconcileRoomSwitch(other, laid, saved, () => "new");
    expect(back.usbStrips).toEqual([strip]);
    expect(brandLampsOf(back)).toEqual([]);

    const small = { ...laid.dimensions, widthMeters: 3 };
    for (const change of [edited(laid, (shown) => resizeRoom(shown, small, 100)), { ...laid, ...resizeRoom(laid, small, 100) }]) {
      const [now] = settledLights(change, as("lightstrip")).usbStrips;
      expect(now).toMatchObject({ stripId: "s", ledCount: 40, mountHeightMeters: 0.4 });
      expect(Math.max(now!.startX, now!.endX)).toBeLessThanOrEqual(3);
    }
  });
});
