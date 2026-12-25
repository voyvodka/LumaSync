/**
 * windowAnimator — the UI mode resize: boot restore, work-area clamping, the
 * animation floor and first-run sizing. Doubles and mock strategy:
 * `./support/windowTestHarness`.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resizeToMode } from "../windowAnimator";
import { firstRunFullSize, fitSizeToWorkArea, noteFrame, schedulePersistWindowState } from "../windowGeometry";
import {
  availableMonitorsMock,
  backend,
  captureLastSavedState,
  innerSizeMock,
  isMaximizedMock,
  makePersistedState,
  outerPositionMock,
  scaleFactorMock,
  setMaximizableMock,
  setMinSizeMock,
  setPositionMock,
  setSizeMock,
  setupPersistedState,
  unmaximizeMock,
  type MonitorInfo,
} from "./support/windowTestHarness";

const harness = await vi.hoisted(() => import("./support/windowTestHarness"));

vi.mock("@tauri-apps/api/core", () => harness.tauriCoreModule);
vi.mock("@tauri-apps/api/window", () => harness.tauriWindowModule);
vi.mock("@tauri-apps/api/event", () => harness.tauriEventModule);
vi.mock("../launchApi", () => harness.launchApiModule);

beforeEach(() => {
  harness.resetWindowHarness();
  noteFrame("compact", 1);
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Scenario 11 — boot restores the persisted UI mode without animating
// ---------------------------------------------------------------------------

describe("Scenario 11 — boot restores the persisted UI mode", () => {
  it("un-animated resize lands the final rect in one setSize, not a frame sequence", async () => {
    setupPersistedState(
      makePersistedState({
        uiMode: "full",
        lastFullSize: { width: 900, height: 620 },
      }),
    );

    await resizeToMode("full", { animate: false });

    // `animateWindowRect` cannot take a zero duration — `t` would be NaN and the
    // loop would never exit — so the boot path must bypass it entirely.
    expect(setSizeMock).toHaveBeenCalledTimes(1);
    const size = setSizeMock.mock.calls[0][0] as { width: number; height: number };
    expect(size).toMatchObject({ width: 900, height: 620 });
  });

  it("restores the user's last full size rather than the default", async () => {
    setupPersistedState(
      makePersistedState({
        uiMode: "full",
        lastFullSize: { width: 1280, height: 800 },
      }),
    );

    await resizeToMode("full", { animate: false });

    const size = setSizeMock.mock.calls[0][0] as { width: number; height: number };
    expect(size).toMatchObject({ width: 1280, height: 800 });
  });

  it("grows around the current centre instead of jumping to monitor centre", async () => {
    // The "from" rect comes from innerSize, not outerSize: 320×452 at
    // (800, 300) ⇒ centre (960, 526). Growing to 900×620 about that centre
    // puts the top-left at (510, 216) — on-screen, so the clamp leaves it.
    setupPersistedState(
      makePersistedState({
        uiMode: "full",
        lastFullSize: { width: 900, height: 620 },
      }),
    );

    await resizeToMode("full", { animate: false });

    const position = setPositionMock.mock.calls[0][0] as { x: number; y: number };
    expect(position).toMatchObject({ x: 510, y: 216 });
  });

  it("a compact round trip brings an odd-sized full window back to the pixel it left", async () => {
    innerSizeMock.mockResolvedValue({ width: 1151, height: 753 });
    outerPositionMock.mockResolvedValue({ x: 400, y: 150 });
    setupPersistedState(makePersistedState({ uiMode: "full" }));
    await resizeToMode("compact", { animate: false });

    const compactAt = setPositionMock.mock.calls[setPositionMock.mock.calls.length - 1][0] as { x: number; y: number };
    innerSizeMock.mockResolvedValue({ width: 320, height: 480 });
    outerPositionMock.mockResolvedValue({ x: compactAt.x, y: compactAt.y });
    setupPersistedState(makePersistedState({ uiMode: "compact", lastFullSize: { width: 1151, height: 753 } }));
    await resizeToMode("full", { animate: false });

    const fullAt = setPositionMock.mock.calls[setPositionMock.mock.calls.length - 1][0] as { x: number; y: number };
    expect(fullAt).toMatchObject({ x: 400, y: 150 });
  });

  it("re-entering full does not overwrite the remembered full size", async () => {
    // The capture branch is guarded on *leaving* full. Boot calls this while
    // already in full, so a smaller live window must not become the memory.
    innerSizeMock.mockResolvedValue({ width: 320, height: 452 });
    setupPersistedState(
      makePersistedState({
        uiMode: "full",
        lastFullSize: { width: 900, height: 620 },
      }),
    );

    await resizeToMode("full", { animate: false });

    expect(captureLastSavedState().lastFullSize).toMatchObject({ width: 900, height: 620 });
  });
});

// ---------------------------------------------------------------------------
// Scenario 12 — a target size larger than the screen
// ---------------------------------------------------------------------------

describe("Scenario 12 — the target size is clamped to the work area", () => {
  /** A monitor whose usable height is shorter than its resolution. */
  function monitorWithWorkArea(
    size: { width: number; height: number },
    work: { width: number; height: number },
  ): MonitorInfo {
    return {
      position: { x: 0, y: 0 },
      size,
      workArea: { position: { x: 0, y: 0 }, size: work },
    };
  }

  it("shrinks the full default to fit a screen it is taller than", async () => {
    availableMonitorsMock.mockResolvedValue([
      monitorWithWorkArea({ width: 1024, height: 600 }, { width: 1024, height: 560 }),
    ]);
    setupPersistedState(makePersistedState({ uiMode: "compact" }));

    await resizeToMode("full", { animate: false });

    const size = setSizeMock.mock.calls[0][0] as { width: number; height: number };
    expect(size).toMatchObject({ width: 900, height: 560 });
  });

  it("reads the work area, not the resolution — a tall taskbar still clamps", async () => {
    // 620 fits inside 768 and does not fit inside 600, so a pass that only
    // looked at `size` would leave the window overlapping the taskbar.
    availableMonitorsMock.mockResolvedValue([
      monitorWithWorkArea({ width: 1366, height: 768 }, { width: 1366, height: 600 }),
    ]);
    setupPersistedState(makePersistedState({ uiMode: "compact" }));

    await resizeToMode("full", { animate: false });

    const size = setSizeMock.mock.calls[0][0] as { width: number; height: number };
    expect(size).toMatchObject({ width: 900, height: 600 });
  });

  it("clamps a full size remembered from a larger display", async () => {
    availableMonitorsMock.mockResolvedValue([
      monitorWithWorkArea({ width: 1280, height: 800 }, { width: 1280, height: 760 }),
    ]);
    setupPersistedState(
      makePersistedState({ uiMode: "compact", lastFullSize: { width: 1900, height: 1000 } }),
    );

    await resizeToMode("full", { animate: false });

    const size = setSizeMock.mock.calls[0][0] as { width: number; height: number };
    expect(size).toMatchObject({ width: 1280, height: 760 });
  });

  it("lowers the min-size too, or the OS would refuse every resize that fits", async () => {
    availableMonitorsMock.mockResolvedValue([
      monitorWithWorkArea({ width: 720, height: 600 }, { width: 700, height: 500 }),
    ]);
    setupPersistedState(makePersistedState({ uiMode: "compact" }));

    await resizeToMode("full", { animate: false });

    // The last call is the target mode's floor; earlier ones are the compact
    // floor the animator drops to.
    const calls = setMinSizeMock.mock.calls;
    expect(calls[calls.length - 1][0]).toMatchObject({ width: 700, height: 500 });
  });

  it("leaves a size that already fits alone", async () => {
    availableMonitorsMock.mockResolvedValue([
      monitorWithWorkArea({ width: 1920, height: 1080 }, { width: 1920, height: 1040 }),
    ]);
    setupPersistedState(
      makePersistedState({ uiMode: "compact", lastFullSize: { width: 900, height: 620 } }),
    );

    await resizeToMode("full", { animate: false });

    const size = setSizeMock.mock.calls[0][0] as { width: number; height: number };
    expect(size).toMatchObject({ width: 900, height: 620 });
  });

  it("never grows a size to fill the screen", () => {
    expect(fitSizeToWorkArea({ width: 900, height: 620 }, { width: 3840, height: 2100 }))
      .toEqual({ width: 900, height: 620 });
  });

  it("passes the size through when no work area is known", () => {
    expect(fitSizeToWorkArea({ width: 900, height: 620 }, null))
      .toEqual({ width: 900, height: 620 });
  });
});

describe("Scenario 15 — the animator drops the floor to compact", () => {
  it("lowers the min size to the compact floor before animating, whatever the target", async () => {
    // Intermediate frames pass through sizes smaller than the full floor, and
    // the OS rejects a setSize below the current minimum. Using the target
    // mode's floor here survived the suite because every other case animates
    // with `animate: false`.
    setupPersistedState(makePersistedState({ uiMode: "compact" }));

    await resizeToMode("full");

    const floors = setMinSizeMock.mock.calls.map((c) => c[0] as { width: number; height: number });
    expect(floors[0]).toMatchObject({ width: 320, height: 460 });
    expect(floors[floors.length - 1]).toMatchObject({ width: 800, height: 560 });
  });
});

describe("Scenario 15b — the animator finishes when animation frames stop", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reaches the target rect, floor and persisted mode with rAF never firing", async () => {
    // A hidden, occluded or screen-locked window gets no frames. The loop used
    // to await one unbounded and never return, holding `isAnimatingMode` and
    // the UI-mode transition lock behind it.
    const cancelSpy = vi.fn();
    vi.stubGlobal("requestAnimationFrame", () => 1);
    vi.stubGlobal("cancelAnimationFrame", cancelSpy);
    setupPersistedState(makePersistedState({ uiMode: "compact" }));

    const outcome = await Promise.race([
      resizeToMode("full").then(() => "done" as const),
      new Promise<"stuck">((resolve) => setTimeout(() => resolve("stuck"), 2000)),
    ]);

    expect(outcome).toBe("done");
    expect(cancelSpy).toHaveBeenCalled();
    const floors = setMinSizeMock.mock.calls.map((c) => c[0] as { width: number; height: number });
    expect(floors[floors.length - 1]).toMatchObject({ width: 800, height: 560 });
    const saved = backend.patches().map((p) => p.set.uiMode);
    expect(saved).toContain("full");
  });
});

describe("a failed write after the resize", () => {
  // The window was already compact-sized: throwing here left the full layout in a 320 px window.
  it("resolves and logs, so the caller still swaps the layout", async () => {
    setupPersistedState(makePersistedState({ uiMode: "full" }));
    backend.failNextWrite("SHELL_STATE_WRITE_FAILED");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(resizeToMode("compact", { animate: false })).resolves.toBeUndefined();
    expect(setSizeMock).toHaveBeenCalled();
    expect(error.mock.calls.some((call) => String(call[0]).startsWith("[LumaSync]"))).toBe(true);
  });
});

describe("Scenario 15c — failed intermediate frames are logged, once per animation", () => {
  it("logs the first frame rejection with the [LumaSync] prefix and stays quiet after", async () => {
    // Intermediate frames are fire-and-forget; their rejections used to be
    // swallowed by `.catch(() => {})`, so a window dying mid-resize left no trace.
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const frameError = new Error("window destroyed");
    setSizeMock
      .mockRejectedValueOnce(frameError)
      .mockRejectedValueOnce(frameError)
      .mockRejectedValueOnce(frameError);
    setPositionMock.mockRejectedValueOnce(frameError).mockRejectedValueOnce(frameError);
    setupPersistedState(makePersistedState({ uiMode: "compact" }));

    await resizeToMode("full");

    const frameWarnings = warnSpy.mock.calls.filter(
      ([message]) =>
        typeof message === "string" && message.startsWith("[LumaSync] window resize animation"),
    );
    expect(frameWarnings).toHaveLength(1);
    expect(frameWarnings[0][1]).toBe(frameError);
  });
});

// ---------------------------------------------------------------------------
// Scenario 16 — first run sizes full mode to the screen
// ---------------------------------------------------------------------------

describe("Scenario 16 — first-run full size follows the display", () => {
  function monitorAt(
    x: number,
    size: { width: number; height: number },
    work: { width: number; height: number },
  ): MonitorInfo {
    return {
      position: { x, y: 0 },
      size,
      workArea: { position: { x, y: 0 }, size: work },
    };
  }

  function lastSetSize(): { width: number; height: number } {
    const calls = setSizeMock.mock.calls;
    return calls[calls.length - 1][0] as { width: number; height: number };
  }

  it("scales up on a 1440p-logical Retina panel, converting physical px first", async () => {
    // 5120×2800 physical at 2× is 2560×1400 logical; 62% of 1400 is 868,
    // so the design size scales by 1.4 — height is the binding side.
    scaleFactorMock.mockResolvedValue(2);
    innerSizeMock.mockResolvedValue({ width: 640, height: 904 });
    outerPositionMock.mockResolvedValue({ x: 2000, y: 1000 });
    availableMonitorsMock.mockResolvedValue([
      monitorAt(0, { width: 5120, height: 2880 }, { width: 5120, height: 2800 }),
    ]);
    setupPersistedState(makePersistedState({ uiMode: "compact" }));

    await resizeToMode("full", { animate: false });

    expect(lastSetSize()).toMatchObject({ width: 1260, height: 868 });
  });

  it("caps the scale on a 4K display at 1×, keeping the full-mode aspect", async () => {
    availableMonitorsMock.mockResolvedValue([
      monitorAt(0, { width: 3840, height: 2160 }, { width: 3840, height: 2120 }),
    ]);
    setupPersistedState(makePersistedState({ uiMode: "compact" }));

    await resizeToMode("full", { animate: false });

    expect(lastSetSize()).toMatchObject({ width: 1440, height: 992 });
  });

  it("never goes below the 900×620 design size on a modest screen", () => {
    // 62% of a 1280×775 work area is smaller than the design size.
    expect(firstRunFullSize({ width: 1280, height: 775 })).toEqual({ width: 900, height: 620 });
  });

  it("lets a persisted full size win, even on a display that would grow it", async () => {
    availableMonitorsMock.mockResolvedValue([
      monitorAt(0, { width: 3840, height: 2160 }, { width: 3840, height: 2120 }),
    ]);
    setupPersistedState(
      makePersistedState({ uiMode: "compact", lastFullSize: { width: 1000, height: 700 } }),
    );

    await resizeToMode("full", { animate: false });

    expect(lastSetSize()).toMatchObject({ width: 1000, height: 700 });
  });

  it("still shrink-clamps on a HiDPI screen smaller than the design size", async () => {
    // 2048×1120 physical at 2× is 1024×560 logical: the floor is not allowed
    // to push the window past the work area.
    scaleFactorMock.mockResolvedValue(2);
    innerSizeMock.mockResolvedValue({ width: 640, height: 904 });
    outerPositionMock.mockResolvedValue({ x: 600, y: 100 });
    availableMonitorsMock.mockResolvedValue([
      monitorAt(0, { width: 2048, height: 1200 }, { width: 2048, height: 1120 }),
    ]);
    setupPersistedState(makePersistedState({ uiMode: "compact" }));

    await resizeToMode("full", { animate: false });

    expect(lastSetSize()).toMatchObject({ width: 900, height: 560 });
  });

  it("sizes against the monitor the window is on, not the first one listed", async () => {
    availableMonitorsMock.mockResolvedValue([
      monitorAt(0, { width: 1920, height: 1080 }, { width: 1920, height: 1040 }),
      monitorAt(1920, { width: 3840, height: 2160 }, { width: 3840, height: 2120 }),
    ]);
    outerPositionMock.mockResolvedValue({ x: 3500, y: 900 });
    setupPersistedState(makePersistedState({ uiMode: "compact" }));

    await resizeToMode("full", { animate: false });

    expect(lastSetSize()).toMatchObject({ width: 1440, height: 992 });
  });

  it("leaves compact at its fixed size on a large display", async () => {
    availableMonitorsMock.mockResolvedValue([
      monitorAt(0, { width: 3840, height: 2160 }, { width: 3840, height: 2120 }),
    ]);
    setupPersistedState(makePersistedState({ uiMode: "full" }));

    await resizeToMode("compact", { animate: false });

    expect(lastSetSize()).toMatchObject({ width: 320, height: 480 });
  });
});

// ---------------------------------------------------------------------------
// Scenario 18 — the animator's own frames are not persisted as the user's rect
// ---------------------------------------------------------------------------

describe("Scenario 18 — a resize event mid-animation is not persisted", () => {
  it("holds back the debounced persist a frame triggers", async () => {
    // The flag lives in windowGeometry and the animator raises it from another
    // module. The 180 ms debounce fires inside the 220 ms animation, so a flag
    // that never rises writes an intermediate frame to disk before `finally`
    // gets to cancel it.
    setSizeMock.mockImplementationOnce((_arg: unknown) => {
      schedulePersistWindowState();
      return Promise.resolve();
    });
    setupPersistedState(makePersistedState({ uiMode: "compact" }));

    await resizeToMode("full");
    await new Promise((resolve) => setTimeout(resolve, 250));

    // resizeToMode's own two writes: the mode, then the settled rect.
    expect(backend.patches()).toHaveLength(2);
  });
});


// ---------------------------------------------------------------------------
// Interface size
// ---------------------------------------------------------------------------

describe("Interface size", () => {
  const lastSize = () => setSizeMock.mock.calls[setSizeMock.mock.calls.length - 1]?.[0] as { width: number; height: number };
  const lastMin = () => setMinSizeMock.mock.calls[setMinSizeMock.mock.calls.length - 1]?.[0] as { width: number; height: number };

  it("scales the fixed compact window and its floor with the zoom", async () => {
    setupPersistedState(makePersistedState({ uiMode: "compact", uiZoom: 125 }));

    await resizeToMode("compact", { animate: false });

    expect(lastSize()).toMatchObject({ width: 400, height: 600 });
    expect(lastMin()).toMatchObject({ width: 400, height: 575 });
  });

  it("keeps a full window the user sized, and only grows one that falls under the zoomed floor", async () => {
    setupPersistedState(makePersistedState({ uiMode: "full", uiZoom: 125, lastFullSize: { width: 1200, height: 800 } }));
    await resizeToMode("full", { animate: false });
    expect(lastSize()).toMatchObject({ width: 1200, height: 800 });
    expect(lastMin()).toMatchObject({ width: 1000, height: 700 });

    setupPersistedState(makePersistedState({ uiMode: "full", uiZoom: 125, lastFullSize: { width: 900, height: 620 } }));
    await resizeToMode("full", { animate: false });
    expect(lastSize()).toMatchObject({ width: 1000, height: 700 });
  });

  it("a size change in full keeps the current frame unless the new floor is larger, and remembers it as the user's", async () => {
    innerSizeMock.mockResolvedValue({ width: 900, height: 620 });
    setupPersistedState(makePersistedState({ uiMode: "full", uiZoom: 100, lastFullSize: { width: 900, height: 620 } }));
    noteFrame("full", 1);

    await resizeToMode("full", { animate: false, zoom: 1.25, fromZoom: 1 });
    expect(lastSize()).toMatchObject({ width: 1000, height: 700 });

    innerSizeMock.mockResolvedValue({ width: 1000, height: 700 });
    await resizeToMode("full", { animate: false, zoom: 0.9, fromZoom: 1.25 });
    expect(lastSize()).toMatchObject({ width: 1000, height: 700 });
  });

  it("leaving full at a zoom stores the frame as it is", async () => {
    innerSizeMock.mockResolvedValue({ width: 1100, height: 760 });
    setupPersistedState(makePersistedState({ uiMode: "full", uiZoom: 110 }));
    noteFrame("full", 1);

    await resizeToMode("compact", { animate: false });

    expect(captureLastSavedState().lastFullSize).toMatchObject({ width: 1100, height: 760 });
    expect(lastSize()).toMatchObject({ width: 352, height: 528 });
  });
});

describe("an errand in the full window", () => {
  const lastSize = () => setSizeMock.mock.calls[setSizeMock.mock.calls.length - 1]?.[0] as { width: number; height: number };

  // Any link in compact opened the next launch in the full window.
  it("grows and shrinks the window, and leaves the saved mode alone", async () => {
    setupPersistedState(makePersistedState({ uiMode: "compact", lastFullSize: { width: 1200, height: 800 } }));

    await resizeToMode("full", { animate: false, remember: false });
    expect(lastSize()).toMatchObject({ width: 1200, height: 800 });
    expect(backend.state()).toMatchObject({ uiMode: "compact" });

    // Resized on the way: that size is the user's, for the next time the window is full.
    innerSizeMock.mockResolvedValue({ width: 1000, height: 700 });
    await resizeToMode("compact", { animate: false, remember: false });
    expect(lastSize()).toMatchObject({ width: 320, height: 480 });
    expect(backend.state()).toMatchObject({ uiMode: "compact", lastFullSize: { width: 1000, height: 700 } });
  });

  // The saved mode is not the one on screen: read for it, a size change brought the last full size back.
  it("keeps the window's own size through a change of interface size, and still saves no mode", async () => {
    setupPersistedState(makePersistedState({ uiMode: "compact", lastFullSize: { width: 1400, height: 900 } }));
    noteFrame("full", 1);
    innerSizeMock.mockResolvedValue({ width: 1100, height: 760 });

    await resizeToMode("full", { animate: false, zoom: 1.1, fromZoom: 1 });

    expect(lastSize()).toMatchObject({ width: 1100, height: 760 });
    expect(backend.state()).toMatchObject({ uiMode: "compact" });
  });

  // Full has to be pushed inwards to fit; compact then stood 280 px from the corner it was put in.
  describe("from a corner of the screen", () => {
    const lastPlace = () => setPositionMock.mock.calls[setPositionMock.mock.calls.length - 1]?.[0] as { x: number; y: number };
    const leave = async () => {
      setupPersistedState(makePersistedState({ uiMode: "compact", lastFullSize: { width: 900, height: 620 } }));
      innerSizeMock.mockResolvedValue({ width: 320, height: 480 });
      outerPositionMock.mockResolvedValue({ x: 1590, y: 590 });
      await resizeToMode("full", { animate: false, remember: false });
      expect(lastPlace()).toMatchObject({ x: 1020, y: 460 });
      innerSizeMock.mockResolvedValue({ width: 900, height: 620 });
      outerPositionMock.mockResolvedValue(lastPlace());
    };

    it("compact goes back to its corner", async () => {
      await leave();
      await resizeToMode("compact", { animate: false, remember: false });
      expect(lastPlace()).toMatchObject({ x: 1590, y: 590 });
    });

    it("also after a change of interface size on the way", async () => {
      await leave();
      await resizeToMode("full", { animate: false, zoom: 1.25, fromZoom: 1 });
      innerSizeMock.mockResolvedValue(lastSize());
      outerPositionMock.mockResolvedValue(lastPlace());
      await resizeToMode("full", { animate: false, zoom: 1, fromZoom: 1.25 });
      innerSizeMock.mockResolvedValue(lastSize());
      outerPositionMock.mockResolvedValue(lastPlace());
      await resizeToMode("compact", { animate: false, remember: false });
      expect(lastPlace()).toMatchObject({ x: 1590, y: 590 });
    });

    it("follows the full window where the user moved that", async () => {
      await leave();
      outerPositionMock.mockResolvedValue({ x: 100, y: 100 });
      await resizeToMode("compact", { animate: false, remember: false });
      expect(lastPlace()).toMatchObject({ x: 390, y: 170 });
    });
  });

  it("is what the window button is not: that choice is saved", async () => {
    setupPersistedState(makePersistedState({ uiMode: "compact" }));
    await resizeToMode("full", { animate: false });
    expect(backend.state()).toMatchObject({ uiMode: "full" });
  });
});

describe("a remembered full size", () => {
  it("smaller than any floor is a minimized frame, and the first-run size replaces it", async () => {
    setupPersistedState(makePersistedState({ uiMode: "compact", lastFullSize: { width: 144, height: 19 } }));

    await resizeToMode("full", { animate: false });

    const size = setSizeMock.mock.calls[0][0] as { width: number; height: number };
    expect(size).toMatchObject(firstRunFullSize({ width: 1920, height: 1080 }));
  });
});

describe("zoom and the modes", () => {
  it("compact cannot be zoomed and full can", async () => {
    setupPersistedState(makePersistedState({ uiMode: "full" }));
    noteFrame("full", 1);
    await resizeToMode("compact", { animate: false });
    expect(setMaximizableMock).toHaveBeenLastCalledWith(false);

    await resizeToMode("full", { animate: false });
    expect(setMaximizableMock).toHaveBeenLastCalledWith(true);
  });

  it("leaving a zoomed full window remembers the size it unzooms to, not the screen's", async () => {
    isMaximizedMock.mockResolvedValue(true);
    innerSizeMock.mockResolvedValue({ width: 1920, height: 1032 });
    unmaximizeMock.mockImplementation(async () => {
      innerSizeMock.mockResolvedValue({ width: 1000, height: 700 });
    });
    setupPersistedState(makePersistedState({ uiMode: "full" }));
    noteFrame("full", 1);

    await resizeToMode("compact", { animate: false });

    expect(unmaximizeMock).toHaveBeenCalledTimes(1);
    expect(captureLastSavedState().lastFullSize).toMatchObject({ width: 1000, height: 700 });
  });

  it("reads the size once the window reports the unzoom, not before", async () => {
    let unzoomed = false;
    let asked = 0;
    isMaximizedMock.mockImplementation(async () => {
      if (unzoomed && ++asked > 2) innerSizeMock.mockResolvedValue({ width: 1000, height: 700 });
      return !(unzoomed && asked > 2);
    });
    innerSizeMock.mockResolvedValue({ width: 1920, height: 1032 });
    unmaximizeMock.mockImplementation(async () => {
      unzoomed = true;
    });
    setupPersistedState(makePersistedState({ uiMode: "full" }));
    noteFrame("full", 1);

    await resizeToMode("compact", { animate: false });

    expect(captureLastSavedState().lastFullSize).toMatchObject({ width: 1000, height: 700 });
  });

  it("on macOS keeps the size remembered before the zoom and leaves the unzoom to the resize", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Macintosh)");
    isMaximizedMock.mockResolvedValue(true);
    innerSizeMock.mockResolvedValue({ width: 1920, height: 1032 });
    setupPersistedState(makePersistedState({ uiMode: "full", lastFullSize: { width: 1000, height: 700 } }));
    noteFrame("full", 1);

    await resizeToMode("compact", { animate: false });

    expect(unmaximizeMock).not.toHaveBeenCalled();
    expect(captureLastSavedState().lastFullSize).toMatchObject({ width: 1000, height: 700 });
  });

  it("a size change in a zoomed full window leaves it zoomed", async () => {
    isMaximizedMock.mockResolvedValue(true);
    setupPersistedState(makePersistedState({ uiMode: "full" }));

    await resizeToMode("full", { animate: false, zoom: 1.1, fromZoom: 1 });

    expect(unmaximizeMock).not.toHaveBeenCalled();
  });
});
