import { afterEach, describe, expect, it, vi } from "vitest";

import type { DisplayInfo, DisplaySnapshot } from "@/shared/contracts/display";
import type { LedStrip } from "@/shared/contracts/strips";
import { __resetShellStateWriteHealthForTests, isShellStateWriteFailing } from "@/features/persistence/writeHealth";
import { displaySnapshot } from "@/test/displays";

const getDisplaysMock = vi.hoisted(() => vi.fn<() => Promise<DisplaySnapshot>>());
const loadMock = vi.hoisted(() => vi.fn<() => Promise<Record<string, unknown>>>());

vi.mock("../../calibrationApi", () => ({ getDisplays: () => getDisplaysMock() }));
vi.mock("@/features/persistence/shellStore", () => ({ shellStore: { load: () => loadMock() } }));

import {
  __resetLedSetupSourceForTests,
  editedStripFacts,
  noteDisplays,
  peekLedSetupSource,
  readLedSetupSource,
  type LedSetupSource,
} from "../ledSetupSource";

const DISPLAY: DisplayInfo = { id: "d1", label: "Display 1", builtIn: false, width: 1920, height: 1080, x: 0, y: 0, scaleFactor: 1, isPrimary: true };

describe("ledSetupSource", () => {
  afterEach(() => {
    __resetLedSetupSourceForTests();
    __resetShellStateWriteHealthForTests();
    vi.clearAllMocks();
  });

  it("has nothing to open on until the first read lands, then keeps it for the session", async () => {
    getDisplaysMock.mockResolvedValue(displaySnapshot([DISPLAY], "d1"));
    loadMock.mockResolvedValue({ selectedChipType: "sk6812-rgbw", lastWledSink: { ledCount: 150 } });

    expect(peekLedSetupSource()).toBeNull();
    const read = readLedSetupSource();
    expect(peekLedSetupSource()).toBeNull();
    await read;

    const source = peekLedSetupSource();
    expect(source?.displays).toEqual([DISPLAY]);
    expect(source?.capture).toMatchObject({ state: "chosen", displayId: "d1" });
    expect(source && editedStripFacts(source)).toEqual({ chipType: "sk6812-rgbw", wledLedCount: 150 });
  });

  // Edited from its own page, a strip's layout reads its own chip and count, not the primary strip's.
  it("reads the chip and the WLED count of the strip being laid out", () => {
    const source: LedSetupSource = {
      displays: [DISPLAY],
      capture: displaySnapshot([DISPLAY]).capture,
      strips: [
        { id: "a", enabled: true, transport: { kind: "serial", portName: "COM3" }, hardware: { chipType: "ws2812b-grb" } },
        { id: "b", enabled: false, transport: { kind: "wled", sink: { ip: "10.0.0.5", port: 4048, ledCount: 90, protocol: "ddp" } }, hardware: { chipType: "sk6812-rgbw" } },
      ] as unknown as LedStrip[],
    };
    expect(editedStripFacts(source)).toEqual({ chipType: "ws2812b-grb", wledLedCount: 90 });
    expect(editedStripFacts(source, "a")).toEqual({ chipType: "ws2812b-grb", wledLedCount: undefined });
    expect(editedStripFacts(source, "b")).toEqual({ chipType: "sk6812-rgbw", wledLedCount: 90 });
    expect(editedStripFacts(source, "gone")).toEqual({ chipType: null, wledLedCount: undefined });
  });

  it("shares one read between visits that overlap, and reads again once it has landed", async () => {
    getDisplaysMock.mockResolvedValue(displaySnapshot([DISPLAY]));
    loadMock.mockResolvedValue({});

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
    loadMock.mockResolvedValue({});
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
    loadMock.mockResolvedValue({});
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
    loadMock.mockResolvedValue({});
    await readLedSetupSource();

    getDisplaysMock.mockRejectedValueOnce(new Error("display list unavailable"));
    await expect(readLedSetupSource()).rejects.toThrow("display list unavailable");
    expect(peekLedSetupSource()?.displays).toEqual([DISPLAY]);
  });
});
