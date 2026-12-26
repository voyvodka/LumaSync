// Connecting a controller is the one way a strip joins the roster. It must add
// exactly one entry per port, and leave a map the user already drew alone.

import { beforeEach, describe, expect, it, vi } from "vitest";

import type { LedCalibrationConfig } from "@/features/calibration/model/contracts";
import type { ShellState } from "@/shared/contracts/shell";
import type { LedStrip } from "@/shared/contracts/strips";
import { backlightOf } from "@/features/room-map/model/backlight";
import { roomVersion } from "@/features/room-map/model/roomVersion";
import { DEFAULT_ROOM_MAP, type RoomMapConfig, type UsbStripPlacement } from "@/shared/contracts/roomMap";

import {
  ensureStripForPort,
  FALLBACK_STRIP_LED_COUNT,
  moveStripOffPort,
  moveStripToPort,
  stripLedCount,
  syncStripCopy,
  withStripForPort,
  withStripCopy,
} from "../usbStripRoster";

const { stateRef, saveMock } = vi.hoisted(() => ({
  stateRef: { current: {} as Partial<ShellState> },
  saveMock: vi.fn<(partial: Partial<ShellState>) => void>(),
}));

vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: {
    load: () => Promise.resolve(stateRef.current),
    save: (partial: Partial<ShellState>) => {
      saveMock(partial);
      stateRef.current = { ...stateRef.current, ...partial };
      return Promise.resolve();
    },
    // The revision-guarded write, minus the guard: one writer here.
    update: (fn: (current: ShellState) => Partial<ShellState> | null) => {
      const partial = fn(stateRef.current as ShellState);
      if (partial) {
        saveMock(partial);
        stateRef.current = { ...stateRef.current, ...partial };
      }
      return Promise.resolve(stateRef.current as ShellState);
    },
  },
}));

const PORT = "/dev/cu.usbserial-1420";

function strip(overrides: Partial<UsbStripPlacement> = {}): UsbStripPlacement {
  return { stripId: "usb-a", startX: 0.5, startY: 0.5, endX: 3, endY: 0.5, ledCount: 42, ...overrides };
}

function roomMap(usbStrips: UsbStripPlacement[]): RoomMapConfig {
  return { ...DEFAULT_ROOM_MAP, usbStrips };
}

const LAYOUT = { totalLeds: 118 } as LedCalibrationConfig;

describe("withStripForPort", () => {
  const tv = { x: 2, y: 0.1, width: 1.2, height: 0.1 };

  it("puts a new strip behind a screen that has none, and where it always went otherwise", () => {
    const placed = (over: Partial<RoomMapConfig>, strips: UsbStripPlacement[] = []) =>
      withStripForPort({ ...roomMap(strips), ...over }, PORT, 90, () => "usb-new").roomMap;
    const behind = placed({ tvAnchor: tv });
    expect(behind.usbStrips[0]).toMatchObject({ startX: 2, endX: 3.2, startY: expect.closeTo(0.15), endY: expect.closeTo(0.15) });
    expect(backlightOf(behind)).toMatchObject({ strip: { stripId: "usb-new" }, named: false });
    // A drawn one a template put there is not the tape: the new one is, wherever the drawing lies.
    const drawn = strip({ startX: 2, startY: 0.1, endX: 3.2, endY: 0.1 });
    const beside = placed({ tvAnchor: tv }, [drawn, strip({ stripId: "usb-b", startY: 3, endY: 3 })]);
    expect(backlightOf(beside)).toMatchObject({ strip: { stripId: "usb-new", startX: 2 }, named: false });
    // One is there already, or the user said the screen has none.
    const there = strip({ startX: 2, startY: 0.1, endX: 3.2, endY: 0.1, portName: "COM9" });
    expect(placed({ tvAnchor: tv }, [there]).usbStrips[1]).toMatchObject({ startX: 1, startY: 1 });
    expect(placed({ tvAnchor: { ...tv, backlightStripId: null } }).usbStrips[0]).toMatchObject({ startX: 1, startY: 1 });
    const named = strip({ stripId: "own", startY: 3, endY: 3, portName: "COM9" });
    expect(placed({ tvAnchor: { ...tv, backlightStripId: "own" } }, [named]).usbStrips[1]).toMatchObject({ startX: 1, startY: 1 });
  });

  it("adds one strip for a port the roster has never seen", () => {
    const { roomMap: next, changed } = withStripForPort(roomMap([]), PORT, 90, () => "usb-new");
    expect(changed).toBe(true);
    expect(next.usbStrips).toEqual([
      expect.objectContaining({ stripId: "usb-new", portName: PORT, ledCount: 90 }),
    ]);
  });

  it("changes nothing when a strip already names the port", () => {
    const existing = roomMap([strip({ portName: PORT })]);
    const result = withStripForPort(existing, PORT, 90, () => "usb-new");
    expect(result.changed).toBe(false);
    expect(result.roomMap).toBe(existing);
  });

  // Linked, it read as one a connect had left loose, and went behind the screen at the next open.
  it("keeps a strip drawn along the desk there once its controller is linked", () => {
    const drawn = strip({ startX: 1.6, endX: 3, startY: 0.75, endY: 0.75 });
    const room = { ...roomMap([drawn]), tvAnchor: { x: 2, y: 0.1, width: 1.2, height: 0.1 } };
    const { roomMap: next } = withStripForPort(room, PORT, 90, () => "usb-new");
    expect(backlightOf(next)).toBeNull();
    // One already behind the screen is its light, and needs no word on that.
    const behind = { ...room, usbStrips: [strip({ startX: 2, endX: 3.2, startY: 0.12, endY: 0.12 })] };
    const lit = withStripForPort(behind, PORT, 90, () => "usb-new").roomMap;
    expect(backlightOf(lit)?.strip.portName).toBe(PORT);
    expect(lit.usbStrips[0]!.ledsPerMeter).toBeUndefined();
    // A density of its own stays.
    expect(withStripForPort({ ...room, usbStrips: [{ ...drawn, ledsPerMeter: 60 }] }, PORT, 90, () => "usb-new").roomMap.usbStrips[0]!.ledsPerMeter).toBe(60);
  });

  // A map drawn before strips carried a port keeps its one strip, now linked,
  // with its geometry and LED count as the user left them.
  it("adopts an unlinked strip rather than adding a second one", () => {
    const drawn = strip();
    const { roomMap: next, changed } = withStripForPort(roomMap([drawn]), PORT, 90, () => "usb-new");
    expect(changed).toBe(true);
    expect(next.usbStrips).toEqual([{ ...drawn, portName: PORT, ledsPerMeter: null }]);
  });

  // A legacy drawn strip came back on COM3 (nothing written); the user
  // then connected COM4, and the COM3 strip was relabelled COM4.
  it("leaves an unlinked strip to the light that was there before", () => {
    const drawn = strip();
    const { roomMap: next } = withStripForPort(roomMap([drawn]), PORT, 90, () => "usb-new", false);
    expect(next.usbStrips).toEqual([drawn, expect.objectContaining({ stripId: "usb-new", portName: PORT })]);
  });

  it("adopts none when two unlinked strips could each be this one", () => {
    const a = strip({ stripId: "usb-a" });
    const b = strip({ stripId: "usb-b" });
    const { roomMap: next } = withStripForPort(roomMap([a, b]), PORT, 90, () => "usb-new");
    expect(next.usbStrips).toEqual([a, b, expect.objectContaining({ stripId: "usb-new", portName: PORT })]);
  });

  it("adds a strip for a second controller beside one on another port", () => {
    const other = strip({ portName: "/dev/cu.usbserial-9" });
    const { roomMap: next } = withStripForPort(roomMap([other]), PORT, 90, () => "usb-new");
    expect(next.usbStrips.map((s) => s.portName)).toEqual(["/dev/cu.usbserial-9", PORT]);
  });
});

describe("stripLedCount", () => {
  it("uses the saved LED layout, and a fallback before there is one", () => {
    expect(stripLedCount(LAYOUT)).toBe(118);
    expect(stripLedCount(undefined)).toBe(FALLBACK_STRIP_LED_COUNT);
    expect(stripLedCount({ totalLeds: 0 } as LedCalibrationConfig)).toBe(FALLBACK_STRIP_LED_COUNT);
    expect(stripLedCount({ totalLeds: 5000 } as LedCalibrationConfig)).toBe(1000);
    expect(stripLedCount(LAYOUT, { leds: 180 })).toBe(180);
  });
});

describe("ensureStripForPort", () => {
  beforeEach(() => {
    stateRef.current = {};
    saveMock.mockClear();
  });

  // The first strip's count was taken for every strip that came after it.
  it("writes one entry however often it is asked, with the LED count of the strip on that port", async () => {
    const on = (id: string, portName: string, layout?: LedCalibrationConfig) =>
      ({ id, enabled: true, transport: { kind: "serial", portName }, hardware: {}, layout }) as LedStrip;
    stateRef.current = { ledStrips: [on("strip-1", "COM9", { totalLeds: 30 } as LedCalibrationConfig), on("strip-2", PORT, LAYOUT)] };

    const first = await ensureStripForPort(PORT);
    const second = await ensureStripForPort(PORT);

    expect(saveMock).toHaveBeenCalledTimes(1);
    expect(first).toEqual([expect.objectContaining({ portName: PORT, ledCount: 118 })]);
    expect(second).toEqual(first);
  });

  it("never writes when a strip already covers the port", async () => {
    const drawn = strip({ portName: PORT });
    stateRef.current = { roomMap: roomMap([drawn]) };

    await expect(ensureStripForPort(PORT)).resolves.toEqual([drawn]);
    expect(saveMock).not.toHaveBeenCalled();
  });
});

describe("moveStripToPort", () => {
  beforeEach(() => {
    saveMock.mockClear();
  });

  it("takes the strip's place in the room along to its new port, and leaves the others", async () => {
    const [desk, shelf] = [strip({ stripId: "a", portName: PORT }), strip({ stripId: "b", portName: "COM4" })];
    stateRef.current = { roomMap: roomMap([desk, shelf]) };
    await moveStripToPort(PORT, "COM9");
    expect(stateRef.current.roomMap!.usbStrips).toEqual([{ ...desk, portName: "COM9" }, shelf]);
  });

  it.each([null, "COM7"])("gives one that had no place there (%s) one, as an added strip gets", async (from) => {
    const other = strip({ portName: "COM4" });
    stateRef.current = { roomMap: roomMap([other]) };
    await moveStripToPort(from, PORT);
    expect(stateRef.current.roomMap!.usbStrips).toEqual([other, expect.objectContaining({ portName: PORT })]);
  });

  it("takes a drawing without a port for its own only when it is the one strip light", async () => {
    const drawn = strip();
    for (const from of [null, "COM7"]) {
      stateRef.current = { roomMap: roomMap([drawn]) };
      await moveStripToPort(from, PORT, false);
      expect(stateRef.current.roomMap!.usbStrips).toEqual([drawn, expect.objectContaining({ portName: PORT })]);
      stateRef.current = { roomMap: roomMap([drawn]) };
      await moveStripToPort(from, PORT, true);
      expect(stateRef.current.roomMap!.usbStrips).toEqual([expect.objectContaining({ stripId: drawn.stripId, portName: PORT })]);
    }
  });

  // Everybody who updates has rooms that say the port alone.
  it.each([undefined, "forgotten"])("moves onto a port that a strip which is gone left behind in a room (%s)", async (lightId) => {
    const [own, dead] = [strip({ stripId: "a", portName: PORT }), strip({ stripId: "b", portName: "COM9", lightId })];
    const room = roomMap([own, dead]);
    stateRef.current = {
      ledStrips: [{ id: "desk", enabled: true, transport: { kind: "serial", portName: "COM9" }, hardware: {} } as LedStrip],
      roomMap: room,
      roomLayouts: { activeId: "a", rooms: [{ id: "a" }, { id: "b", config: room }, { id: "c", config: roomMap([dead]) }] },
    };
    await moveStripToPort(PORT, "COM9");
    const moved = [{ ...own, lightId: "desk", portName: "COM9" }, strip({ stripId: "b" })];
    expect(stateRef.current.roomMap!.usbStrips).toEqual(moved);
    const [, kept, without] = stateRef.current.roomLayouts!.rooms;
    expect(kept!.config!.usbStrips).toEqual(moved);
    // It has no place there, and the one on its port is as good as its own.
    expect(without!.config!.usbStrips).toEqual([dead]);
    expect(saveMock).toHaveBeenCalledTimes(1);
  });

  it("takes no place from a strip that is there", async () => {
    const other = strip({ stripId: "b", lightId: "shelf", portName: "COM9" });
    stateRef.current = {
      ledStrips: [["desk", "COM9"], ["shelf", "COM4"]].map(([id, portName]) => ({ id, enabled: true, transport: { kind: "serial", portName }, hardware: {} }) as LedStrip),
      roomMap: roomMap([strip({ stripId: "a", portName: PORT }), other]),
    };
    await moveStripToPort(PORT, "COM9");
    expect(stateRef.current.roomMap!.usbStrips).toEqual([strip({ stripId: "a", lightId: "desk", portName: "COM9" }), other]);
  });
});

describe("moveStripOffPort", () => {
  it("keeps the strip's places by its id in every room, and leaves the port to the next one", async () => {
    const shelf = { id: "shelf", enabled: true, transport: { kind: "serial", portName: "COM4" }, hardware: {} } as LedStrip;
    const others = strip({ stripId: "c", lightId: "shelf", portName: PORT });
    stateRef.current = {
      ledStrips: [{ id: "desk", enabled: true, transport: null, hardware: {} } as LedStrip, shelf],
      roomMap: roomMap([strip({ portName: PORT }), others]),
      roomLayouts: { activeId: "a", rooms: [{ id: "a" }, { id: "b", config: roomMap([strip({ lightId: "desk", portName: "COM1" })]) }] },
    };
    saveMock.mockClear();
    await moveStripOffPort(PORT, "desk");
    expect(stateRef.current.roomMap!.usbStrips).toEqual([strip({ lightId: "desk" }), others]);
    expect(stateRef.current.roomLayouts!.rooms[1]!.config!.usbStrips).toEqual([strip({ lightId: "desk" })]);
    await moveStripOffPort(PORT, "desk");
    expect(saveMock).toHaveBeenCalledTimes(1);
  });
});

/** The strips on file, each with its port. */
const onPorts = (ports: Record<string, string>): LedStrip[] =>
  Object.entries(ports).map(([id, portName]) => ({ id, enabled: true, transport: { kind: "serial", portName }, hardware: {} }) as LedStrip);

describe("a place that names its strip", () => {
  beforeEach(() => {
    saveMock.mockClear();
  });
  const places = () => stateRef.current.roomMap!.usbStrips;

  it("is written with the id and the port, new or adopted", async () => {
    const ledStrips = onPorts({ desk: PORT });
    stateRef.current = { ledStrips, roomMap: roomMap([]) };
    await ensureStripForPort(PORT);
    expect(places()).toEqual([expect.objectContaining({ lightId: "desk", portName: PORT })]);
    stateRef.current = { ledStrips, roomMap: roomMap([strip()]) };
    await ensureStripForPort(PORT);
    expect(places()).toEqual([expect.objectContaining({ stripId: "usb-a", lightId: "desk", portName: PORT })]);
  });

  it("gets the id where an older build wrote the port alone, and where the strip it named is gone", async () => {
    for (const lightId of [undefined, "forgotten"]) {
      const drawn = strip({ portName: PORT, lightId });
      stateRef.current = { ledStrips: onPorts({ desk: PORT }), roomMap: roomMap([drawn, strip({ stripId: "piece", portName: PORT })]) };
      await ensureStripForPort(PORT);
      expect(places()).toEqual([{ ...drawn, lightId: "desk" }, strip({ stripId: "piece", lightId: "desk", portName: PORT })]);
      saveMock.mockClear();
      await ensureStripForPort(PORT);
      expect(saveMock).not.toHaveBeenCalled();
    }
  });

  // The strip that was on the port is on another by now, or on the network.
  it("is not taken for the port it still has", async () => {
    const other = strip({ lightId: "shelf", portName: PORT });
    stateRef.current = { ledStrips: onPorts({ shelf: "COM9", desk: PORT }), roomMap: roomMap([other]) };
    await ensureStripForPort(PORT, false);
    expect(places()).toEqual([other, expect.objectContaining({ lightId: "desk", portName: PORT })]);
  });

  it("goes to the new port in every room and copy, by its id or by the port it had", async () => {
    const named = strip({ lightId: "desk", portName: "COM3" });
    const older = strip({ stripId: "usb-b", portName: "COM3" });
    const others = strip({ stripId: "usb-c", lightId: "shelf", portName: "COM3" });
    const kept = (config: RoomMapConfig) => ({ config, at: 1, left: roomVersion(config) });
    stateRef.current = {
      ledStrips: onPorts({ desk: PORT, shelf: "COM8" }),
      roomMap: roomMap([named]),
      roomLayouts: { activeId: "a", rooms: [{ id: "a" }, { id: "b", config: roomMap([older, others]) }] },
      roomCopies: { changed: [{ roomId: "b", ...kept(roomMap([older])) }], removed: [] },
    };
    await moveStripToPort("COM3", PORT);
    const moved = { lightId: "desk", portName: PORT };
    expect(places()).toEqual([{ ...named, ...moved }]);
    const { roomLayouts, roomCopies } = stateRef.current;
    expect(roomLayouts!.rooms[1]!.config!.usbStrips).toEqual([{ ...older, ...moved }, others]);
    expect(roomCopies!.changed[0]!.config.usbStrips).toEqual([{ ...older, ...moved }]);
    expect(roomCopies!.changed[0]!.left).toBe(roomVersion(roomMap([older])));
    expect(saveMock).toHaveBeenCalledTimes(1);
  });

  it("follows a strip that had no port, as one from the network", async () => {
    stateRef.current = { ledStrips: onPorts({ desk: PORT }), roomMap: roomMap([strip({ lightId: "desk" })]) };
    await moveStripToPort(null, PORT, false);
    expect(places()).toEqual([strip({ lightId: "desk", portName: PORT })]);
  });

  it("takes LED Setup's count whatever port it says, unless it is a piece", () => {
    const saved = onPorts({ desk: PORT, shelf: "COM9" });
    const map = roomMap([strip({ lightId: "desk", portName: "COM1" })]);
    expect(withStripCopy(map, { leds: 90 }, { port: PORT }, saved).roomMap.usbStrips[0]!.ledCount).toBe(90);
    expect(withStripCopy(map, { leds: 90 }, { port: "COM9" }, saved).changed).toBe(false);
    const wled = [...saved, { id: "wall", enabled: true, transport: null, hardware: {} } as LedStrip];
    const wall = roomMap([strip({ lightId: "wall" }), strip({ stripId: "b" })]);
    expect(withStripCopy(wall, { leds: 90 }, { port: null, id: "wall" }, wled).roomMap.usbStrips[0]!.ledCount).toBe(90);
    const pieces = roomMap([strip({ lightId: "desk" }), strip({ stripId: "b", portName: PORT })]);
    expect(withStripCopy(pieces, { leds: 90 }, { port: PORT }, saved).changed).toBe(false);
  });
});

describe("syncStripCopy", () => {
  beforeEach(() => {
    saveMock.mockClear();
  });

  it("sets the connected port's strip to the saved LED Setup total", async () => {
    stateRef.current = {
      roomMap: roomMap([strip({ stripId: "a", portName: "/dev/other" }), strip({ stripId: "b", portName: PORT })]),
    };

    await syncStripCopy({ leds: 164 }, { port: PORT });

    const strips = stateRef.current.roomMap!.usbStrips;
    expect(strips.find((s) => s.stripId === "b")!.ledCount).toBe(164);
    expect(strips.find((s) => s.stripId === "a")!.ledCount).toBe(42);
  });

  it("updates the only strip when no port says which one it is", async () => {
    stateRef.current = { roomMap: roomMap([strip()]) };
    await syncStripCopy({ leds: 90 }, { port: null });
    expect(stateRef.current.roomMap!.usbStrips[0].ledCount).toBe(90);
  });

  it("writes nothing when the count already matches, or the strip is ambiguous", async () => {
    stateRef.current = { roomMap: roomMap([strip({ ledCount: 42 })]) };
    await syncStripCopy({ leds: 42 }, { port: null });
    stateRef.current = { roomMap: roomMap([strip({ stripId: "a" }), strip({ stripId: "b" })]) };
    await syncStripCopy({ leds: 90 }, { port: null });
    expect(saveMock).not.toHaveBeenCalled();
  });

  it("copies the density over one that was typed in the room, and never where none was", () => {
    const copy = { leds: 180, ledsPerMeter: 60 };
    const placed = (over: Partial<UsbStripPlacement>) => withStripCopy(roomMap([strip({ portName: PORT, ...over })]), copy, { port: PORT }).roomMap.usbStrips[0];
    expect(placed({ ledsPerMeter: 30 })).toMatchObject({ ledCount: 180, ledsPerMeter: 60 });
    expect(placed({ ledsPerMeter: null })).toMatchObject({ ledCount: 180, ledsPerMeter: 60 });
    // A strip nobody placed by hand is the light of the screen a connect left it before.
    expect(placed({})).toEqual(strip({ portName: PORT, ledCount: 180 }));
  });

  it("leaves two places on one port alone: each is a piece with a count of its own", () => {
    const map = roomMap([strip({ stripId: "a", portName: PORT }), strip({ stripId: "b", portName: PORT, ledCount: 12 })]);
    expect(withStripCopy(map, { leds: 180, ledsPerMeter: 60 }, { port: PORT })).toEqual({ roomMap: map, changed: false });
  });

  // A new count from LED Setup is only a count: refitting the strip there would write the geometry
  // the editor writes.
  it("writes the count alone, leaving a bent strip's run and density as they were", () => {
    const corners = [{ x: 2, y: 1 }];
    const bent = strip({ portName: PORT, corners, ledsPerMeter: 60 });
    const next = withStripCopy(roomMap([bent]), { leds: 120 }, { port: PORT });
    const written = next.roomMap.usbStrips[0]!;
    expect(written).toEqual({ ...bent, ledCount: 120 });
    expect(written.corners).toBe(corners);
  });

  it("leaves the rest of the map, Hue channels included, as it was", () => {
    const map = {
      ...roomMap([strip({ portName: PORT })]),
      hueChannels: [{ channelIndex: 0, x: 0.2, y: 0.1, z: 0 }],
    };
    const next = withStripCopy(map, { leds: 120 }, { port: PORT });
    expect(next.changed).toBe(true);
    expect(next.roomMap.hueChannels).toBe(map.hueChannels);
  });
});
