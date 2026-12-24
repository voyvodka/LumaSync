import { describe, expect, it } from "vitest";

import { DEFAULT_ROOM_MAP, type RoomMapConfig, stripCentre, type TvAnchorPlacement, type UsbStripPlacement } from "@/shared/contracts/roomMap";

import fixture from "../../../persistence/__tests__/fixtures/v1.5.5-rc.6/upgraded-full-room.json";
import { backlightCandidates, backlightOf, isBacklightStrip, seatBacklight, tvEdited } from "../backlight";

const tv: TvAnchorPlacement = { x: 2, y: 0, width: 1.2, height: 0.1 };
const behind: UsbStripPlacement = { stripId: "bl", startX: 2, startY: 0.1, endX: 3.2, endY: 0.1, ledCount: 40 };
const across: UsbStripPlacement = { stripId: "far", startX: 0, startY: 3, endX: 1, endY: 3, ledCount: 60 };
const strips = [behind, across];
const same = (s: UsbStripPlacement) => s;
const room = (over: Partial<RoomMapConfig> = {}): RoomMapConfig => ({ ...DEFAULT_ROOM_MAP, tvAnchor: tv, usbStrips: strips, ...over });
const lights = (strip: Partial<UsbStripPlacement>, screen: Partial<TvAnchorPlacement> = {}) =>
  backlightOf(room({ tvAnchor: { ...tv, ...screen }, usbStrips: [{ ...behind, ...strip }] }))?.strip.stripId === "bl";

describe("backlightOf — a strip the screen names", () => {
  it("is that one, none for null, and a guess again once the strip is gone", () => {
    const named = (backlightStripId: string | null) => backlightOf(room({ tvAnchor: { ...tv, backlightStripId } }));
    expect(named("far")).toEqual({ strip: across, named: true });
    expect(named(null)).toBeNull();
    expect(named("gone")).toEqual({ strip: behind, named: false });
  });

  it("is none in a room with no screen", () => {
    expect(backlightOf(room({ tvAnchor: undefined }))).toBeNull();
    expect(isBacklightStrip(behind, room({ tvAnchor: undefined }))).toBe(false);
  });
});

describe("backlightOf — a guess", () => {
  it("takes the one strip lying behind the screen", () => {
    expect(backlightOf(room())).toEqual({ strip: behind, named: false });
    expect(isBacklightStrip(behind, room())).toBe(true);
    expect(isBacklightStrip(across, room())).toBe(false);
  });

  it("takes a tape longer or shorter than the screen, and not one that mostly runs past it", () => {
    // 3 m behind a 27-inch monitor.
    expect(lights({ startX: 0.8, endX: 3.8 }, { x: 2, width: 0.6 })).toBe(true);
    // Half a metre behind a 55-inch TV.
    expect(lights({ startX: 2.1, endX: 2.6 })).toBe(true);
    expect(lights({ startX: 2.9, endX: 4.1 })).toBe(false);
  });

  // It vanished from the desk's front edge and lit the monitor instead.
  it("leaves a strip along the desk's edge, in front of the screen, where it lies", () => {
    const monitor = { x: 2, y: 0.16, width: 0.6, height: 0.05 };
    const edge = { startX: 1.6, startY: 0.76, endX: 3, endY: 0.76 };
    expect(lights({ ...edge, mountHeightMeters: 0.72 }, monitor)).toBe(false);
    expect(lights({ ...edge, ledsPerMeter: 60 }, monitor)).toBe(false);
    expect(lights(edge, monitor)).toBe(false);
    // The monitor pulled forward on its desk: near enough to its back to count, but before its glass.
    expect(lights({ ...edge, ledsPerMeter: 60 }, { ...monitor, y: 0.45 })).toBe(false);
  });

  it("leaves one with a height of its own, a corner, or a turn", () => {
    expect(lights({ mountHeightMeters: 0.7 })).toBe(false);
    expect(lights({ corners: [{ x: 2.6, y: 0.4 }] })).toBe(false);
    expect(lights({ startX: 2.5, startY: 0, endX: 2.5, endY: 0.3 })).toBe(false);
    expect(lights({ endY: 0.15 })).toBe(true);
  });

  it("takes one still lying loose where a connect left it, and lets it go once something is said of it", () => {
    const left = { portName: "COM3", startX: 1, startY: 1, endX: 4, endY: 1 };
    expect(lights(left)).toBe(true);
    expect(lights({ ...left, portName: undefined })).toBe(false);
    expect(lights({ ...left, ledsPerMeter: 60 })).toBe(false);
    expect(lights({ ...left, mountHeightMeters: 0.3 })).toBe(false);
    expect(lights({ ...left, startY: 1.2, endY: 1.2 })).toBe(false);
    // Along a wall it was put there, a metre from the screen or not.
    expect(lights({ ...left, startX: 0.02, startY: 0, endX: 0.02, endY: 1 }, { x: 0.1, width: 0.6 })).toBe(false);
  });

  it("guesses nothing between several, unless one sits on the screen's own middle", () => {
    const second = { ...behind, stripId: "b2", startY: 0.02, endY: 0.02 };
    const two = room({ usbStrips: [behind, second] });
    expect(backlightOf(two)).toBeNull();
    expect(backlightCandidates(two)).toEqual([behind, second]);
    const seated = { ...second, startY: 0.05, endY: 0.05 };
    expect(backlightOf(room({ usbStrips: [behind, seated] }))).toEqual({ strip: seated, named: false });
  });

  // The one with a port is the tape there is; a drawing of one lies behind most templates' screens.
  it("takes the one on a port before the drawn ones", () => {
    const drawn = { ...behind, stripId: "b2", startY: 0.02, endY: 0.02 };
    const linked = { ...behind, portName: "COM3" };
    expect(backlightOf(room({ usbStrips: [drawn, linked] }))).toEqual({ strip: linked, named: false });
    const left = { ...linked, startX: 1, startY: 1, endX: 4, endY: 1 };
    expect(backlightOf(room({ usbStrips: [drawn, left] }))).toEqual({ strip: left, named: false });
    // Two of them: the one behind the screen before one lying loose, and none of two behind it.
    const other = { ...left, stripId: "b3", portName: "COM4" };
    expect(backlightOf(room({ usbStrips: [other, linked] }))).toEqual({ strip: linked, named: false });
    expect(backlightOf(room({ usbStrips: [{ ...drawn, portName: "COM4" }, linked] }))).toBeNull();
  });

  // A template's strip drawn behind the screen, and the real one a connect added loose on the floor before it.
  it("keeps the light of a room stored before the rule, and gives it to the real strip", () => {
    const stored = fixture["shell-state"].roomMap as unknown as RoomMapConfig;
    expect(stored.usbStrips).toHaveLength(2);
    expect(backlightOf(stored)).toEqual({ strip: stored.usbStrips[1], named: false });
    const seated = seatBacklight(stored, null, same)!;
    expect(seated[0]).toBe(stored.usbStrips[0]);
    expect(stripCentre(seated[1]!)).toEqual({ x: 4, y: expect.closeTo(1.24) });
    expect(backlightOf({ ...stored, usbStrips: seated })?.strip).toBe(seated[1]);
    expect(backlightOf({ ...stored, usbStrips: [stored.usbStrips[0]!] })?.strip).toBe(stored.usbStrips[0]);
  });
});

describe("tvEdited", () => {
  it("names the strips where they stand, for a drag that comes back", () => {
    expect(tvEdited(room(), { x: 3 })).toEqual({ tvAnchor: { ...tv, x: 3 }, usbStrips: strips });
  });

  it("keeps the screen's middle at another width, inside the walls, unless it is given a place", () => {
    expect(tvEdited(room(), { width: 2 }).tvAnchor).toEqual({ ...tv, x: 1.6, width: 2 });
    expect(tvEdited(room(), { x: 2, width: 2 }).tvAnchor).toEqual({ ...tv, width: 2 });
    expect(tvEdited(room({ tvAnchor: { ...tv, x: 3.7 } }), { width: 2 }).tvAnchor).toMatchObject({ x: 3, width: 2 });
  });

  it("changes nothing in a room with no screen", () => {
    expect(tvEdited(room({ tvAnchor: undefined }), { x: 1 })).toEqual({});
  });
});

describe("seatBacklight — a named strip", () => {
  const named = (usbStrips = strips) => room({ tvAnchor: { ...tv, backlightStripId: "far" }, usbStrips });

  it("puts its middle on the screen's, its shape kept, whatever the edit was", () => {
    const seated = seatBacklight(named(), null, same);
    const far = seated?.find((s) => s.stripId === "far");
    expect(stripCentre(far!)).toEqual({ x: 2.6, y: 0.05 });
    expect(far!.endX - far!.startX).toBeCloseTo(1);
    expect(seated?.[0]).toBe(behind);
  });

  it("seats a locked strip too, since it would still be drawn as the backlight", () => {
    const seated = seatBacklight(named([{ ...across, locked: true }]), null, same);
    expect(stripCentre(seated![0]!)).toEqual({ x: 2.6, y: 0.05 });
  });

  it("writes nothing when it already sits there", () => {
    const sitting = { ...across, startX: 2.1, startY: 0.05, endX: 3.1, endY: 0.05 };
    expect(seatBacklight(named([sitting]), null, same)).toBeNull();
  });
});

describe("seatBacklight — a guessed strip", () => {
  const seat = (to: Partial<RoomMapConfig>, from: RoomMapConfig | null = room()) => seatBacklight({ ...room(), ...to }, from, same);

  it("follows the screen, and the room's size, and nothing else", () => {
    expect(stripCentre(seat({ tvAnchor: { ...tv, x: 3 } })![0]!)).toEqual({ x: 3.6, y: 0.05 });
    expect(stripCentre(seat({ tvAnchor: { ...tv, width: 1 } })![0]!)).toEqual({ x: 2.5, y: 0.05 });
    expect(stripCentre(seat({ dimensions: { ...DEFAULT_ROOM_MAP.dimensions, widthMeters: 6 } })![0]!)).toEqual({ x: 2.6, y: 0.05 });
    expect(seat({})).toBeNull();
    expect(seat({ tvAnchor: { ...tv, mountHeightMeters: 1.2 } })).toBeNull();
    // Dragged off on its own, it stops being the guess.
    expect(seat({ usbStrips: [{ ...behind, startY: 2, endY: 2 }, across] })).toBeNull();
  });

  it("stays where it is when the screen says none, or another room is put in its place", () => {
    expect(seat({ tvAnchor: { ...tv, x: 3, backlightStripId: null } })).toBeNull();
    expect(seat({ tvAnchor: { ...tv, x: 3 } }, null)).toBeNull();
    expect(seat({ tvAnchor: { ...tv, x: 3 }, usbStrips: [across] })).toBeNull();
  });
});
