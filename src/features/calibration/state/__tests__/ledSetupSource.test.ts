import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DisplayInfo } from "@/shared/contracts/display";
import type { LedStrip } from "@/shared/contracts/strips";

const listDisplaysMock = vi.hoisted(() => vi.fn<() => Promise<DisplayInfo[]>>());
const loadMock = vi.hoisted(() => vi.fn<() => Promise<Record<string, unknown>>>());

vi.mock("../../calibrationApi", () => ({ listDisplays: () => listDisplaysMock() }));
const saveMock = vi.hoisted(() => vi.fn<(partial: unknown) => Promise<void>>(() => Promise.resolve()));
vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: { load: () => loadMock(), save: (partial: unknown) => saveMock(partial) },
}));

import {
  __resetLedSetupSourceForTests,
  editedStripFacts,
  peekLedSetupSource,
  readLedSetupSource,
  type LedSetupSource,
} from "../ledSetupSource";

const DISPLAY: DisplayInfo = { id: "d1", label: "Display 1", width: 1920, height: 1080, x: 0, y: 0, scaleFactor: 1, isPrimary: true };

describe("ledSetupSource", () => {
  afterEach(() => {
    __resetLedSetupSourceForTests();
    vi.clearAllMocks();
  });

  it("has nothing to open on until the first read lands, then keeps it for the session", async () => {
    listDisplaysMock.mockResolvedValue([DISPLAY]);
    loadMock.mockResolvedValue({ selectedDisplayId: "d1", selectedChipType: "sk6812-rgbw", lastWledSink: { ledCount: 150 } });

    expect(peekLedSetupSource()).toBeNull();
    const read = readLedSetupSource();
    expect(peekLedSetupSource()).toBeNull();
    await read;

    const source = peekLedSetupSource();
    expect(source?.displays).toEqual([DISPLAY]);
    expect(source?.selectedDisplayId).toBe("d1");
    expect(source && editedStripFacts(source)).toEqual({ chipType: "sk6812-rgbw", wledLedCount: 150 });
  });

  // Edited from its own page, a strip's layout reads its own chip and count, not the primary strip's.
  it("reads the chip and the WLED count of the strip being laid out", () => {
    const source: LedSetupSource = {
      displays: [DISPLAY],
      selectedDisplayId: null,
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

  // 1.5.4 put physical pixels in the id, and any build's id changes when the display is moved.
  describe("a saved display whose id no display has", () => {
    const at = (id: string, isPrimary = false): DisplayInfo => ({ ...DISPLAY, id, label: id, isPrimary });
    const MAIN = at("\\\\.\\DISPLAY1:0:0", true);
    const SECOND = at("\\\\.\\DISPLAY2:1707:0");

    async function read(displays: DisplayInfo[], selectedDisplayId: string) {
      listDisplaysMock.mockResolvedValue(displays);
      loadMock.mockResolvedValue({ selectedDisplayId });
      return (await readLedSetupSource()).selectedDisplayId;
    }

    it("is the one display with its name, and its new id is saved", async () => {
      expect(await read([MAIN, SECOND], "\\\\.\\DISPLAY2:2560:0")).toBe(SECOND.id);
      expect(saveMock).toHaveBeenCalledExactlyOnceWith({ selectedDisplayId: SECOND.id });
    });

    it("stays as saved when two displays share the name, or none has it", async () => {
      const twin = "\\\\.\\DISPLAY2:3414:0";
      expect(await read([MAIN, SECOND, at(twin)], "\\\\.\\DISPLAY2:2560:0")).toBe("\\\\.\\DISPLAY2:2560:0");
      expect(await read([MAIN, SECOND], "\\\\.\\DISPLAY3:0:0")).toBe("\\\\.\\DISPLAY3:0:0");
      expect(saveMock).not.toHaveBeenCalled();
    });

    // macOS names a display after its model, so the missing one's twin carries the same name.
    describe("on macOS", () => {
      const NAME = "Monitor #41042";
      /** A 4K monitor at 2x, 1920 points wide, whose left edge is at `left` points. */
      const twin = (left: number): DisplayInfo =>
        ({ ...DISPLAY, id: `${NAME}:${left}:0`, label: NAME, x: left * 2, width: 3840, height: 2160, scaleFactor: 2, isPrimary: false });
      beforeEach(() => {
        vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Macintosh)");
      });
      afterEach(() => vi.restoreAllMocks());

      it("does not become its twin while it is unplugged", async () => {
        // Right of a 1512 point screen, then right and left of a 1920 point one, where the twin that
        // is there stands at the physical position the missing one has in points.
        for (const [here, gone] of [[1512, 3432], [1920, 3840], [-1920, -3840]] as const) {
          expect(await read([MAIN, twin(here)], twin(gone).id)).toBe(twin(gone).id);
        }
        expect(saveMock).not.toHaveBeenCalled();
      });

      it("is found by the physical position 1.5.4 saved, beside its twin too", async () => {
        expect(await read([MAIN, twin(1512), twin(3432)], `${NAME}:3024:0`)).toBe(twin(1512).id);
        expect(saveMock).toHaveBeenCalledExactlyOnceWith({ selectedDisplayId: twin(1512).id });
      });
    });

    it("writes nothing when the saved id is there", async () => {
      expect(await read([MAIN, SECOND], SECOND.id)).toBe(SECOND.id);
      expect(saveMock).not.toHaveBeenCalled();
    });
  });

  it("shares one read between visits that overlap, and reads again once it has landed", async () => {
    listDisplaysMock.mockResolvedValue([DISPLAY]);
    loadMock.mockResolvedValue({});

    const first = readLedSetupSource();
    const second = readLedSetupSource();
    expect(second).toBe(first);
    await first;
    expect(listDisplaysMock).toHaveBeenCalledTimes(1);

    await readLedSetupSource();
    expect(listDisplaysMock).toHaveBeenCalledTimes(2);
  });

  it("keeps the last good answer when a later read fails", async () => {
    listDisplaysMock.mockResolvedValueOnce([DISPLAY]);
    loadMock.mockResolvedValue({});
    await readLedSetupSource();

    listDisplaysMock.mockRejectedValueOnce(new Error("display list unavailable"));
    await expect(readLedSetupSource()).rejects.toThrow("display list unavailable");
    expect(peekLedSetupSource()?.displays).toEqual([DISPLAY]);
  });
});
