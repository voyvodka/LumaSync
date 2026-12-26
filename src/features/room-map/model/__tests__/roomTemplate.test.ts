// Connecting a controller on Devices → USB writes a port-linked strip into the
// room map. That strip made the map "not empty", so a USB user never saw the
// template picker; and a template replaced the whole map, strip included.

import { describe, expect, it } from "vitest";

import {
  DEFAULT_ROOM_MAP,
  type HueChannelPlacement,
  type RoomMapConfig,
  translateStrip,
  type UsbStripPlacement,
} from "@/shared/contracts/roomMap";

import { resolveHueChannelWorld } from "../hueChannelPosition";
import { newStripPlace } from "../newStripPlace";
import { keepStripInside } from "../pieceGeometry";
import { resizeRoom } from "../roomResize";
import { applyRoomTemplate, isRoomMapEmpty, isRoomWorkedOn } from "../roomTemplate";
import { isCubeZone, zoneEdge } from "../zoneCube";
import { EVERY_ROOM } from "./fixtures/showroom";

const PORT = "/dev/cu.usbserial-1420";

function strip(overrides: Partial<UsbStripPlacement> = {}): UsbStripPlacement {
  return { stripId: "usb-a", startX: 1, startY: 1, endX: 4, endY: 1, ledCount: 118, ...overrides };
}

function map(overrides: Partial<RoomMapConfig> = {}): RoomMapConfig {
  return { ...DEFAULT_ROOM_MAP, ...overrides };
}

const TV_TEMPLATE = map({
  tvAnchor: { x: 1.75, y: 0.2, width: 1.2, height: 0.08 },
  usbStrips: [{ stripId: "usb-tv", startX: 1.85, startY: 0.15, endX: 2.85, endY: 0.15, ledCount: 60 }],
  furniture: [{ id: "sofa-1", type: "sofa", x: 1.5, y: 2.8, width: 2, height: 0.8, label: "Sofa" }],
});

describe("isRoomMapEmpty", () => {
  it("still offers templates when the only strip is the one a connect added", () => {
    expect(isRoomMapEmpty(map({ usbStrips: [strip({ portName: PORT })] }))).toBe(true);
  });

  it("still offers them with the Hue channels the bridge seeded, which a template keeps", () => {
    const channel = { channelIndex: 0, x: 1, y: 1, z: 0 } as HueChannelPlacement;
    expect(isRoomMapEmpty(map({ hueChannels: [channel] }))).toBe(true);
  });

  it.each<[string, Partial<UsbStripPlacement>]>([
    ["with corners", { corners: [{ x: 4, y: 2 }] }],
    ["at a height", { mountHeightMeters: 1.2 }],
    ["locked", { locked: true }],
    ["put down by hand near a screen", { ledsPerMeter: null }],
    ["dragged to a wall", { startX: 0.1, startY: 3.9, endX: 3.1, endY: 3.9 }],
    ["made longer", { endX: 4.5 }],
  ])("does not once the connected strip is %s, which a template would undo", (_how, placed) => {
    expect(isRoomMapEmpty(map({ usbStrips: [strip({ portName: PORT, ...placed })] }))).toBe(false);
  });

  it("still does with two connected, each where its connect left it", () => {
    const first = { stripId: "usb-a", ledCount: 60, portName: PORT, ...newStripPlace(map()) };
    const second = { stripId: "usb-b", ledCount: 60, portName: "COM9", ...newStripPlace(map({ usbStrips: [first] })) };
    expect(second.startY).not.toBe(first.startY);
    expect(isRoomMapEmpty(map({ usbStrips: [first, second] }))).toBe(true);
  });

  // An older build laid every one on the first line, and one left alone stays on the line it was given.
  it.each<[string, Partial<UsbStripPlacement>[]]>([
    ["two an older build laid on one line", [{}, {}]],
    ["the second, left alone once the first was removed", [{ startY: 1.3, endY: 1.3 }]],
    ["the third, with the first still there", [{}, { startY: 1.6, endY: 1.6 }]],
  ])("still does with %s", (_what, places) => {
    const strips = places.map((place, i) => strip({ stripId: `usb-${i}`, portName: `COM${i + 3}`, ...place }));
    const connected = map({ usbStrips: strips });
    expect(isRoomMapEmpty(connected)).toBe(true);
    const sized = map(resizeRoom(connected, { widthMeters: 3.2, depthMeters: 4.4, heightMeters: 2.5 }, 100));
    expect(isRoomWorkedOn(sized, undefined, [])).toBe(false);
  });

  it.each<[string, Partial<UsbStripPlacement>]>([
    ["between two of those lines", { startY: 1.45, endY: 1.45 }],
    ["on one of them but shorter", { startY: 1.3, endY: 1.3, endX: 3 }],
    ["before the first", { startY: 0.7, endY: 0.7 }],
    // Six and nine presses of an arrow key in an older build, which marked nothing.
    ["on the third line, alone", { startY: 1.6, endY: 1.6 }],
    ["on the fourth, alone", { startY: 1.9, endY: 1.9 }],
  ])("does not with one %s", (_where, place) => {
    expect(isRoomMapEmpty(map({ usbStrips: [strip({ portName: PORT, ...place })] }))).toBe(false);
  });

  it("does not when the user drew a strip, placed a TV or furniture", () => {
    expect(isRoomMapEmpty(map({ usbStrips: [strip()] }))).toBe(false);
    expect(isRoomMapEmpty(map({ usbStrips: [strip({ lightId: "wall", ...newStripPlace(map()) })] }))).toBe(true);
    expect(isRoomMapEmpty(map({ tvAnchor: TV_TEMPLATE.tvAnchor }))).toBe(false);
    expect(isRoomMapEmpty(map({ furniture: TV_TEMPLATE.furniture }))).toBe(false);
    expect(isRoomMapEmpty(map({ structures: [{ id: "c", kind: "column", x: 1, y: 1, width: 0.3, depth: 0.3 }] }))).toBe(false);
  });

  // The picker has no way back to the room, and every card in it lays out its own size and no images.
  it("does not when the user laid a floor plan under it, or gave the room a size", () => {
    expect(isRoomMapEmpty(map({ imageLayers: [{ id: "i", path: "/plan.png", label: "Plan", offsetX: 0, offsetY: 0, scale: 1 }] }))).toBe(false);
    for (const side of ["widthMeters", "depthMeters", "heightMeters"] as const) {
      expect(isRoomMapEmpty(map({ dimensions: { ...DEFAULT_ROOM_MAP.dimensions, [side]: 3.3 } }))).toBe(false);
    }
  });

  it("still offers them for what a template keeps: a Hue zone and the room's finish", () => {
    const zone = { id: "z", name: "Sofa", entertainmentAreaId: "a", centerX: 0, centerY: 0, centerZ: 0, scaleX: 0.4, scaleY: 0.5, scaleZ: 0.8, channelIndices: [] };
    expect(isRoomMapEmpty(map({ zones: [zone], surfaces: { walls: "sage" } }))).toBe(true);
    expect(isRoomMapEmpty(applyRoomTemplate(map({ furniture: TV_TEMPLATE.furniture, dimensions: { widthMeters: 8, depthMeters: 6, heightMeters: 3 } }), DEFAULT_ROOM_MAP))).toBe(true);
  });

  it("lays out the template's structures, and clears the room's own when it has none", () => {
    const column = { id: "c", kind: "column" as const, x: 1, y: 1, width: 0.3, depth: 0.3 };
    expect(applyRoomTemplate(map({ structures: [column] }), map({})).structures).toBeUndefined();
    expect(applyRoomTemplate(map({}), map({ structures: [column] })).structures).toEqual([column]);
  });

  it("does not once the room is drawn into another shape, and does for a footprint it cannot read", () => {
    const base = map({});
    const { widthMeters: w, depthMeters: d } = base.dimensions;
    const L = [
      { x: 0, y: 0 },
      { x: w, y: 0 },
      { x: w, y: d / 2 },
      { x: w / 2, y: d / 2 },
      { x: w / 2, y: d },
      { x: 0, y: d },
    ];
    expect(isRoomMapEmpty({ ...base, footprint: L })).toBe(false);
    expect(isRoomMapEmpty({ ...base, footprint: L.slice(0, 5) })).toBe(true);
  });
});

describe("applyRoomTemplate", () => {
  it("keeps a Hue zone a cube of its edge in the template's room, its light where the bridge has it", () => {
    // A 2 m cube in the 5 × 4 × 2.5 m default room, its light half way to its east side.
    const zone = { id: "z", name: "Sofa", entertainmentAreaId: "a", centerX: 0, centerY: 0, centerZ: 0, scaleX: 0.4, scaleY: 0.5, scaleZ: 0.8, channelIndices: [0] };
    const channel: HueChannelPlacement = { channelIndex: 0, x: 0.2, y: 0, z: 0, zoneId: "z", zoneRelativePosition: { x: 0.5, y: 0, z: 0 } };
    const template = map({ dimensions: { widthMeters: 8, depthMeters: 6, heightMeters: 3 } });
    const out = applyRoomTemplate(map({ zones: [zone], hueChannels: [channel] }), template);
    expect(isCubeZone(out.zones[0]!, template.dimensions)).toBe(true);
    expect(zoneEdge(out.zones[0]!, template.dimensions)).toBeCloseTo(2);
    expect(resolveHueChannelWorld(out.hueChannels[0]!, out.zones).x).toBeCloseTo(0.2);
  });

  it("leaves the room's outline behind, as Reset does", () => {
    const L = [
      { x: 0, y: 0 },
      { x: 5, y: 0 },
      { x: 5, y: 2 },
      { x: 3, y: 2 },
      { x: 3, y: 4 },
      { x: 0, y: 4 },
    ];
    expect(applyRoomTemplate({ ...map({}), footprint: L }, TV_TEMPLATE).footprint).toBeUndefined();
  });

  // A template is furniture; the floor and walls the user chose are their room's, not the template's.
  it("keeps the room's floor and walls", () => {
    const surfaces = { floor: "walnut" as const, walls: "sage" as const };
    expect(applyRoomTemplate({ ...map({}), surfaces }, TV_TEMPLATE).surfaces).toEqual(surfaces);
    // Reset map is the empty template: it clears the layout and leaves the finish, as it leaves the
    // bridge's Hue lights.
    expect(applyRoomTemplate({ ...map({}), surfaces }, DEFAULT_ROOM_MAP).surfaces).toEqual(surfaces);
    // Even a template that named its own: the finish is the room's.
    expect(applyRoomTemplate({ ...map({}), surfaces }, { ...TV_TEMPLATE, surfaces: { floor: "carpet" } }).surfaces).toEqual(surfaces);
  });

  it("puts the connected strip where the template's strip goes, keeping its port and LED count", () => {
    const connected = strip({ stripId: "usb-conn", portName: PORT });
    const next = applyRoomTemplate(map({ usbStrips: [connected] }), TV_TEMPLATE);

    expect(next.tvAnchor).toEqual(TV_TEMPLATE.tvAnchor);
    expect(next.furniture).toEqual(TV_TEMPLATE.furniture);
    expect(next.usbStrips).toEqual([
      { stripId: "usb-conn", startX: 1.85, startY: 0.15, endX: 2.85, endY: 0.15, ledCount: 118, portName: PORT },
    ]);
  });

  it("keeps the connected tape's density with it", () => {
    const connected = strip({ stripId: "usb-conn", lightId: "desk", portName: PORT, ledsPerMeter: 60 });
    expect(applyRoomTemplate(map({ usbStrips: [connected] }), TV_TEMPLATE).usbStrips[0]).toMatchObject({ lightId: "desk", portName: PORT, ledsPerMeter: 60 });
  });

  it("keeps a strip that is of a light on the network, and drops a drawing", () => {
    const wall = strip({ stripId: "wall", lightId: "wall-light" });
    const next = applyRoomTemplate(map({ usbStrips: [strip({ stripId: "drawn" }), wall] }), TV_TEMPLATE).usbStrips;
    expect(next.map(({ stripId, lightId }) => [stripId, lightId])).toEqual([["wall", "wall-light"]]);
  });

  // `null` is the user's word on the place it had, and the template gives it another.
  it("leaves the word on its old place behind, unless it keeps that place", () => {
    const held = strip({ stripId: "usb-conn", portName: PORT, ledsPerMeter: null });
    expect(applyRoomTemplate(map({ usbStrips: [held] }), TV_TEMPLATE).usbStrips[0]).not.toHaveProperty("ledsPerMeter");
    expect(applyRoomTemplate(map({ usbStrips: [held] }), DEFAULT_ROOM_MAP).usbStrips).toEqual([held]);
  });

  it("keeps a second controller's strip beside it", () => {
    const first = strip({ stripId: "usb-1", portName: PORT });
    const second = strip({ stripId: "usb-2", portName: "/dev/cu.usbserial-9" });
    const next = applyRoomTemplate(map({ usbStrips: [first, second] }), TV_TEMPLATE);

    expect(next.usbStrips.map((s) => [s.stripId, s.portName])).toEqual([
      ["usb-1", PORT],
      ["usb-2", "/dev/cu.usbserial-9"],
    ]);
  });

  it("binds the template's screen to the connected strip that took its backlight's place", () => {
    const bound = map({ ...TV_TEMPLATE, tvAnchor: { ...TV_TEMPLATE.tvAnchor!, backlightStripId: "usb-tv" } });
    const next = applyRoomTemplate(map({ usbStrips: [strip({ stripId: "usb-conn", portName: PORT })] }), bound);
    expect(next.tvAnchor?.backlightStripId).toBe("usb-conn");
  });

  it("brings a second controller's strip inside a smaller template's walls", () => {
    const first = strip({ stripId: "usb-1", portName: PORT });
    const far = strip({ stripId: "usb-2", portName: "/dev/cu.usbserial-9", startX: 6, endX: 8 });
    const small = map({ ...TV_TEMPLATE, dimensions: { widthMeters: 4, depthMeters: 3, heightMeters: 2.5 } });
    const kept = applyRoomTemplate(map({ usbStrips: [first, far] }), small).usbStrips[1]!;
    expect(Math.max(kept.startX, kept.endX)).toBeLessThanOrEqual(4);
  });

  it("keeps connected strips under the empty template", () => {
    const connected = strip({ portName: PORT });
    expect(applyRoomTemplate(map({ usbStrips: [connected] }), DEFAULT_ROOM_MAP).usbStrips).toEqual([connected]);
  });

  it("lays the strip anew under the empty template when only a template had placed it, and no strip the user moved", () => {
    const laid = { ...applyRoomTemplate(map({ usbStrips: [strip({ portName: PORT })] }), TV_TEMPLATE), laidOut: { template: "tv55" } };
    const [own] = applyRoomTemplate(laid, DEFAULT_ROOM_MAP).usbStrips;
    expect(own).toEqual(strip({ portName: PORT }));
    const edited = { ...laid, laidOut: { template: "tv55", edited: true as const } };
    expect(applyRoomTemplate(edited, DEFAULT_ROOM_MAP).usbStrips).toEqual(laid.usbStrips);
  });

  it("is the template as-is when nothing is connected", () => {
    expect(applyRoomTemplate(map(), TV_TEMPLATE).usbStrips).toEqual(TV_TEMPLATE.usbStrips);
  });

  // Channels of another entertainment area are hidden, so the map reads empty.
  it("leaves the Hue data the bridge sync owns alone", () => {
    const channel = { channelIndex: 0, x: 1, y: 1, z: 0 } as HueChannelPlacement;
    const next = applyRoomTemplate(map({ hueChannels: [channel] }), TV_TEMPLATE);
    expect(next.hueChannels).toEqual([channel]);
  });
});

describe("isRoomWorkedOn", () => {
  const BED = { id: "b", type: "bed" as const, x: 0, y: 0, width: 1.6, height: 2 };
  const BLANK = map({ laidOut: { template: "empty" }, usbStrips: [strip({ portName: PORT })] });
  const sized = (config: RoomMapConfig, widthMeters: number, depthMeters: number) => ({ ...config, ...resizeRoom(config, { widthMeters, depthMeters, heightMeters: 2.5 }, 100) });
  const laid = (patch: Partial<RoomMapConfig> = {}) => map({ furniture: [BED], laidOut: { template: "bedroom" }, ...patch });

  it.each<[string, RoomMapConfig, string | undefined, boolean]>([
    ["the untouched first map", map(), undefined, false],
    ["one that holds only its size, a connected strip and the bridge's lights", map({ dimensions: { widthMeters: 7, depthMeters: 3, heightMeters: 2.5 }, usbStrips: [strip({ portName: PORT })], hueChannels: [{ channelIndex: 0, x: 1, y: 1, z: 0 }] }), undefined, false],
    ["a blank room with a light moved in it", map({ laidOut: { template: "empty", edited: true } }), undefined, false],
    ["a blank room with a light moved in it, sized after its strip was connected", { ...sized(BLANK, 3.2, 4.4), laidOut: { template: "empty", edited: true } }, undefined, false],
    ["a blank room with its strip put along the walls", { ...BLANK, usbStrips: [strip({ portName: PORT, corners: [{ x: 4, y: 2 }] })], laidOut: { template: "empty", edited: true } }, undefined, true],
    ["a blank room just made, whose strip came along raised and is in no other room", { ...BLANK, usbStrips: [strip({ portName: PORT, mountHeightMeters: 1 })] }, undefined, true],
    ["a template as it came", laid(), undefined, false],
    ["a template changed", laid({ laidOut: { template: "bedroom", edited: true } }), undefined, true],
    ["a furnished room from before the mark", map({ furniture: [BED] }), undefined, true],
    ["a mark that cannot be read", laid({ laidOut: { edited: true } as unknown as RoomMapConfig["laidOut"] }), undefined, true],
    ["an untouched room the user named", laid(), "Salon", true],
    ["a blank room the user named", map(), "Salon", true],
  ])("reads %s", (_what, config, name, worked) => {
    expect(isRoomWorkedOn(config, name, [])).toBe(worked);
  });

  // An older build moved every strip by half the growth, and its file is still read here.
  it("reads a blank room an older build gave its size as it reads one sized now", () => {
    const moved = (own: UsbStripPlacement) => ({ ...BLANK, dimensions: { widthMeters: 3.2, depthMeters: 4.4, heightMeters: 2.5 }, usbStrips: [keepStripInside(translateStrip(own, -0.9, 0.2), { width: 3.2, depth: 4.4 })] });
    const connected = BLANK.usbStrips[0]!;
    const bent = strip({ portName: PORT, startX: 2, startY: 2, endX: 3, endY: 3, corners: [{ x: 3, y: 2 }] });
    expect(isRoomWorkedOn(moved(connected), undefined, [])).toBe(false);
    expect(isRoomWorkedOn(moved(bent), undefined, [])).toBe(true);
    expect(isRoomWorkedOn(moved(bent), undefined, [map({ usbStrips: [bent] })])).toBe(false);
    expect(isRoomWorkedOn(sized({ ...BLANK, usbStrips: [bent] }, 3.2, 4.4), undefined, [map({ usbStrips: [bent] })])).toBe(false);
  });

  it("reads a blank room by whether another holds its strip on that port, at that height, bent and placed the same", () => {
    const mine = strip({ portName: PORT, mountHeightMeters: 1, corners: [{ x: 4, y: 3 }] });
    const blank = { ...BLANK, usbStrips: [mine] };
    const beside = (patch: Partial<UsbStripPlacement>) => isRoomWorkedOn(blank, undefined, [map(), map({ usbStrips: [{ ...mine, stripId: "theirs", ...patch }] })]);
    expect(beside({})).toBe(false);
    for (const patch of [{ portName: "COM9" }, { mountHeightMeters: 2 }, { corners: [{ x: 4, y: 2 }] }, { corners: undefined }, { startX: 1.2 }]) {
      expect(beside(patch)).toBe(true);
    }
  });

  it("reads every template as untouched, laid over a furnished room with lights and a strip", () => {
    const current = map({ furniture: [BED], usbStrips: [strip({ portName: PORT })], hueChannels: [{ channelIndex: 0, x: 1, y: 1, z: 0 }] });
    for (const template of EVERY_ROOM) {
      const next = applyRoomTemplate(current, template.config());
      expect(next.laidOut).toEqual({ template: template.id });
      expect(isRoomWorkedOn(next, undefined, [])).toBe(false);
    }
  });
});
