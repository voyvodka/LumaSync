// Connecting a controller is the one way a strip joins the roster. It must add
// exactly one entry per port, and leave a map the user already drew alone.

import { beforeEach, describe, expect, it, vi } from "vitest";

import type { LedCalibrationConfig } from "@/features/calibration/model/contracts";
import type { ShellState } from "@/shared/contracts/shell";
import type { LedStrip } from "@/shared/contracts/strips";
import { backlightOf } from "@/features/room-map/model/backlight";
import { roomVersion } from "@/features/room-map/model/roomVersion";
import { DEFAULT_ROOM_MAP, type RoomMapConfig, type UsbStripPlacement } from "@/shared/contracts/roomMap";

import { FALLBACK_STRIP_LED_COUNT, moveStripOffPort, moveStripToPort, stripLedCount, syncStripCopy, withStripForPort, withStripCopy } from "../usbStripRoster";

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

  // A map drawn before strips carried a port keeps its one strip, now linked,
  // with its geometry and LED count as the user left them.
  it("adopts an unlinked strip rather than adding a second one", () => {
    const drawn = strip();
    const { roomMap: next, changed } = withStripForPort(roomMap([drawn]), PORT, 90, () => "usb-new");
    expect(changed).toBe(true);
    expect(next.usbStrips).toEqual([{ ...drawn, portName: PORT, ledsPerMeter: null }]);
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

  it("writes nothing when the count already matches, or the strip is ambiguous", async () => {
    stateRef.current = { roomMap: roomMap([strip({ ledCount: 42 })]) };
    await syncStripCopy({ leds: 42 }, { port: null });
    stateRef.current = { roomMap: roomMap([strip({ stripId: "a" }), strip({ stripId: "b" })]) };
    await syncStripCopy({ leds: 90 }, { port: null });
    expect(saveMock).not.toHaveBeenCalled();
  });

  it("leaves two places on one port alone: each is a piece with a count of its own", () => {
    const map = roomMap([strip({ stripId: "a", portName: PORT }), strip({ stripId: "b", portName: PORT, ledCount: 12 })]);
    expect(withStripCopy(map, { leds: 180, ledsPerMeter: 60 }, { port: PORT })).toEqual({ roomMap: map, changed: false });
  });
});
