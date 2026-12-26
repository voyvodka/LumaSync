import { afterEach, describe, expect, it, vi } from "vitest";

import type { DisplayInfo, DisplaySnapshot } from "@/shared/contracts/display";
import type { LightsSnapshot } from "@/shared/contracts/lights";
import { __resetShellStateWriteHealthForTests, isShellStateWriteFailing } from "@/features/persistence/writeHealth";
import { displaySnapshot } from "@/test/displays";
import { DEFAULT_ROOM_MAP, type RoomMapConfig, type UsbStripPlacement } from "@/shared/contracts/roomMap";
import type { ShellState } from "@/shared/contracts/shell";
import { lightsNow, stripRow } from "@/test/lights";

const getDisplaysMock = vi.hoisted(() => vi.fn<() => Promise<DisplaySnapshot>>());
const lightsMock = vi.hoisted(() => vi.fn<() => Promise<LightsSnapshot>>());
const loadMock = vi.hoisted(() => vi.fn<() => Promise<ShellState>>(async () => ({}) as ShellState));

vi.mock("../../calibrationApi", () => ({ getDisplays: () => getDisplaysMock() }));
vi.mock("@/features/persistence/shellStore", () => ({ shellStore: { load: () => loadMock() } }));
vi.mock("@/features/lights/lightsApi", () => ({ getLights: () => lightsMock() }));

import {
  __resetLedSetupSourceForTests,
  editedStripFacts,
  noteDisplays,
  peekLedSetupSource,
  readLedSetupSource,
  roomScreen,
  type LedSetupSource,
} from "../ledSetupSource";

const DISPLAY: DisplayInfo = { id: "d1", label: "Display 1", builtIn: false, width: 1920, height: 1080, x: 0, y: 0, scaleFactor: 1, isPrimary: true };
const placed = (portName: string, ledsPerMeter: number): UsbStripPlacement => ({ stripId: portName, portName, ledsPerMeter, startX: 1, startY: 1, endX: 2, endY: 1, ledCount: 60 });

describe("ledSetupSource", () => {
  afterEach(() => {
    __resetLedSetupSourceForTests();
    __resetShellStateWriteHealthForTests();
    vi.clearAllMocks();
  });

  it("has nothing to open on until the first read lands, then keeps it for the session", async () => {
    getDisplaysMock.mockResolvedValue(displaySnapshot([DISPLAY], "d1"));
    lightsMock.mockResolvedValue(lightsNow(stripRow("lit", { id: "tv", hardware: { chipType: "sk6812-rgbw" }, deviceZones: 150 })));

    expect(peekLedSetupSource()).toBeNull();
    const read = readLedSetupSource();
    expect(peekLedSetupSource()).toBeNull();
    await read;

    const source = peekLedSetupSource();
    expect(source?.displays).toEqual([DISPLAY]);
    expect(source?.capture).toMatchObject({ state: "chosen", displayId: "d1" });
    expect(source && editedStripFacts(source, "tv")).toEqual({ chipType: "sk6812-rgbw", reportedLeds: 150, placedDensity: undefined });
  });

  // Edited from its own page, a strip's layout reads its own chip and count, not the primary strip's.
  it("reads the chip and the reported count of the strip being laid out, and nothing before one is saved", () => {
    const source: LedSetupSource = {
      displays: [DISPLAY],
      capture: displaySnapshot([DISPLAY]).capture,
      room: { ...DEFAULT_ROOM_MAP, tvAnchor: { x: 1, y: 0, width: 0.6, height: 0.05, screenAspect: "21:9" }, usbStrips: [placed("COM3", 60), placed("COM4", 30)] },
      lights: [
        stripRow("lit", { id: "a", address: "COM3", hardware: { chipType: "ws2812b-grb" } }),
        stripRow("ready", { id: "b", brand: "wled", hardware: { chipType: "sk6812-rgbw" }, deviceZones: 90 }),
      ],
    };
    expect(editedStripFacts(source, "a")).toEqual({ chipType: "ws2812b-grb", reportedLeds: null, placedDensity: 60 });
    expect(editedStripFacts(source, "b")).toEqual({ chipType: "sk6812-rgbw", reportedLeds: 90, placedDensity: undefined });
    const byId = { ...source, room: { ...source.room!, usbStrips: [{ ...placed("COM9", 30), lightId: "a" }, { ...placed("COM3", 60), lightId: "b" }] } };
    expect([editedStripFacts(byId, "a").placedDensity, editedStripFacts(byId, "b").placedDensity]).toEqual([30, 60]);
    expect(editedStripFacts(source)).toEqual({ chipType: null, reportedLeds: null, placedDensity: undefined });
  });

  it("knows the room's screen, and a density typed there for a strip that is all of its port", () => {
    const at = (room: RoomMapConfig | null): LedSetupSource => ({ displays: [DISPLAY], capture: displaySnapshot([DISPLAY]).capture, room, lights: [stripRow("lit", { id: "a" })] });
    const twice = { ...DEFAULT_ROOM_MAP, usbStrips: [placed("COM3", 60), placed("COM3", 60)] };
    expect(editedStripFacts(at(twice), "a").placedDensity).toBeUndefined();
    expect(roomScreen(at({ ...twice, tvAnchor: { x: 1, y: 0, width: 0.7, height: 0.05, screenAspect: "21:9" } }))).toEqual({ width: 0.7, height: expect.closeTo(0.3) });
    expect([roomScreen(at({ ...twice, tvAnchor: undefined })), roomScreen(at(null))]).toEqual([null, null]);
  });

  it("opens all the same on a room that cannot be read", async () => {
    getDisplaysMock.mockResolvedValue(displaySnapshot([DISPLAY]));
    lightsMock.mockResolvedValue(lightsNow());
    loadMock.mockRejectedValueOnce(new Error("SHELL_STATE_READ_FAILED"));
    await expect(readLedSetupSource()).resolves.toMatchObject({ room: null, displays: [DISPLAY] });
  });

  it("shares one read between visits that overlap, and reads again once it has landed", async () => {
    getDisplaysMock.mockResolvedValue(displaySnapshot([DISPLAY]));
    lightsMock.mockResolvedValue(lightsNow());

    const first = readLedSetupSource();
    const second = readLedSetupSource();
    expect(second).toBe(first);
    await first;
    expect(getDisplaysMock).toHaveBeenCalledTimes(1);

    await readLedSetupSource();
    expect(getDisplaysMock).toHaveBeenCalledTimes(2);
  });

  // Rust announces a change outside its lock, so it can arrive before the answer that preceded it.
  it("drops a snapshot that is older than the one it holds, answered or announced", async () => {
    const second: DisplayInfo = { ...DISPLAY, id: "d2", isPrimary: false };
    lightsMock.mockResolvedValue(lightsNow());
    getDisplaysMock.mockResolvedValue(displaySnapshot([DISPLAY], null, 3));

    const reading = readLedSetupSource();
    noteDisplays(displaySnapshot([DISPLAY, second], "d2", 4));
    await reading;
    expect(peekLedSetupSource()?.capture.displayId).toBe("d2");

    noteDisplays(displaySnapshot([DISPLAY], null, 2));
    expect(peekLedSetupSource()?.displays).toHaveLength(2);
    noteDisplays(displaySnapshot([DISPLAY], "d2", 5));
    expect(peekLedSetupSource()?.capture).toMatchObject({ state: "earlierMissing", displayId: "d1" });
  });

  // Rust writes a moved display's new id, so the window's own write queue never hears that it failed.
  it("reports a new id that could not be saved, answered or announced, but not from an outdated snapshot", async () => {
    lightsMock.mockResolvedValue(lightsNow());
    getDisplaysMock.mockResolvedValue({ ...displaySnapshot([DISPLAY], "d1", 2), saveFailed: true });
    await readLedSetupSource();
    expect(isShellStateWriteFailing()).toBe(true);

    __resetShellStateWriteHealthForTests();
    noteDisplays(displaySnapshot([DISPLAY], "d1", 3));
    noteDisplays({ ...displaySnapshot([DISPLAY], "d1", 2), saveFailed: true });
    expect(isShellStateWriteFailing()).toBe(false);

    noteDisplays({ ...displaySnapshot([DISPLAY], "d1", 4), saveFailed: true });
    expect(isShellStateWriteFailing()).toBe(true);
  });

  it("keeps the last good answer when a later read fails", async () => {
    getDisplaysMock.mockResolvedValueOnce(displaySnapshot([DISPLAY]));
    lightsMock.mockResolvedValue(lightsNow());
    await readLedSetupSource();

    getDisplaysMock.mockRejectedValueOnce(new Error("display list unavailable"));
    await expect(readLedSetupSource()).rejects.toThrow("display list unavailable");
    expect(peekLedSetupSource()?.displays).toEqual([DISPLAY]);
  });
});
