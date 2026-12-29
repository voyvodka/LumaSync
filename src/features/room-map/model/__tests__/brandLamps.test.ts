import { describe, expect, it } from "vitest";

import { DEFAULT_ROOM_MAP, type LampStructure, type RoomMapConfig, STRUCTURE_LAMP } from "@/shared/contracts/roomMap";

import { brandLampsOf, brandOf, withLooks } from "../brandLamps";
import { inLamps, withSegments } from "../hueLamps";
import { hueChannelObjectId, parseObjectId } from "../objectId";
import { lightPlaced } from "../placeLight";
import { mergeEditorSave } from "../roomMapMerge";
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

it("lays a lamp's light on the desk once it is a device, and leaves it where the user puts it after", () => {
  const isHeadset = (id: string) => (id === "panels" ? ("headset" as const) : null);
  expect(settledLights(stored, () => null)).toBe(stored);
  const laid = settledLights(stored, isHeadset);
  const [lamp] = brandLampsOf(laid);
  expect(lamp).toMatchObject({ id: "p", fixture: "hexPanels", laidAs: "device", later: { kept: true } });
  expect(lamp!.mountHeightMeters).toBeLessThan(0.1);
  const moved = { ...laid, structures: laid.structures!.map((entry) => (entry.id === "p" ? { ...entry, x: 3 } : entry)) } as RoomMapConfig;
  expect(settledLights(moved, isHeadset)).toBe(moved);
  const row = { ...stored, structures: [], usbStrips: [{ stripId: "s", startX: 0, startY: 0, endX: 1, endY: 0, ledCount: 2, lightId: "panels" }] } as RoomMapConfig;
  const { usbStrips, structures } = settledLights(row, isHeadset);
  expect([usbStrips, structures]).toMatchObject([[], [{ lightId: "panels", fixture: "headset" }]]);
});
