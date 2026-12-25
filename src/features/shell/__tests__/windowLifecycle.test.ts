/**
 * windowLifecycle — boot: restore, show, and the startup marker. Doubles and
 * mock strategy: `./support/windowTestHarness`.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SHELL_EVENTS, type ShellState } from "@/shared/contracts/shell";

import {
  availableMonitorsMock,
  backend,
  innerSizeMock,
  makePersistedState,
  onMovedMock,
  minimizeMock,
  onResizedMock,
  outerPositionMock,
  readLaunchPlaceMock,
  setFocusMock,
  setMinSizeMock,
  setPositionMock,
  setSizeMock,
  setupPersistedState,
  showMock,
  tauriEventModule,
  unminimizeMock,
} from "./support/windowTestHarness";

const harness = await vi.hoisted(() => import("./support/windowTestHarness"));

vi.mock("@tauri-apps/api/core", () => harness.tauriCoreModule);
vi.mock("@tauri-apps/api/window", () => harness.tauriWindowModule);
vi.mock("@tauri-apps/api/event", () => harness.tauriEventModule);
vi.mock("../launchApi", () => harness.launchApiModule);

beforeEach(() => {
  harness.resetWindowHarness();
  // Each case is a fresh launch unless it reloads on purpose.
  sessionStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

// ---------------------------------------------------------------------------
// Scenario 17 — an autostart launch (`--tray`) stays in the tray
// ---------------------------------------------------------------------------

describe("Scenario 17 — an autostart launch stays in the tray", () => {
  // `initWindowLifecycle` runs once per module instance, so each case loads a
  // fresh one.
  async function freshInit() {
    vi.resetModules();
    const lifecycle = await import("../windowLifecycle");
    await lifecycle.initWindowLifecycle();
    return lifecycle;
  }

  it("restores the geometry but never shows or focuses the window", async () => {
    readLaunchPlaceMock.mockResolvedValue("tray");
    setupPersistedState(makePersistedState({ windowCenterX: 960, windowCenterY: 540 }));
    const info = vi.spyOn(console, "info").mockImplementation(() => {});

    const { STARTUP_READY_MARKER } = await freshInit();

    expect(setPositionMock).toHaveBeenCalled();
    expect(showMock).not.toHaveBeenCalled();
    expect(unminimizeMock).not.toHaveBeenCalled();
    expect(setFocusMock).not.toHaveBeenCalled();
    // The launch smoke waits for this line; a hidden start still reaches it.
    expect(info).toHaveBeenCalledWith(STARTUP_READY_MARKER);
  });

  // Hidden, it could not be brought back: this desktop has no icon to do it with.
  it("starts minimised where the desktop has no tray", async () => {
    readLaunchPlaceMock.mockResolvedValue("minimized");
    vi.spyOn(console, "info").mockImplementation(() => {});

    await freshInit();

    expect(showMock).toHaveBeenCalledTimes(1);
    expect(minimizeMock.mock.invocationCallOrder[1]).toBeGreaterThan(showMock.mock.invocationCallOrder[0]!);
    expect(unminimizeMock).not.toHaveBeenCalled();
    expect(setFocusMock).not.toHaveBeenCalled();
  });

  it("shows and focuses the window on an ordinary launch", async () => {
    vi.stubEnv("DEV", false);
    readLaunchPlaceMock.mockResolvedValue("window");
    vi.spyOn(console, "info").mockImplementation(() => {});

    await freshInit();

    expect(showMock).toHaveBeenCalledTimes(1);
    expect(setFocusMock).toHaveBeenCalledTimes(1);
  });

  // Every Rust edit relaunches a dev build; taking focus each time pulled the developer out of
  // whatever they were typing in. Rust hands activation back on macOS.
  it("shows a dev build's window without taking focus", async () => {
    vi.stubEnv("DEV", true);
    readLaunchPlaceMock.mockResolvedValue("window");
    vi.spyOn(console, "info").mockImplementation(() => {});

    await freshInit();

    expect(showMock).toHaveBeenCalledTimes(1);
    expect(setFocusMock).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Whatever fails at launch, the window is shown
// ---------------------------------------------------------------------------

describe("a launch that fails before the show", () => {
  async function init(state: ShellState) {
    vi.resetModules();
    return (await import("../windowLifecycle")).initWindowLifecycle({ state });
  }

  beforeEach(() => {
    readLaunchPlaceMock.mockResolvedValue("window");
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("shows the window when placing it fails, and still reports the failure", async () => {
    setMinSizeMock.mockRejectedValueOnce(new Error("refused"));

    await expect(init(makePersistedState({}))).rejects.toThrow("refused");

    expect(showMock).toHaveBeenCalledTimes(1);
  });

  // The user goes on to move that window and close it to the tray, all session long.
  it("still follows the window when placing it fails, without calling the launch ready", async () => {
    setMinSizeMock.mockRejectedValueOnce(new Error("refused"));

    await expect(init(makePersistedState({}))).rejects.toThrow("refused");

    expect(onMovedMock).toHaveBeenCalledTimes(1);
    expect(onResizedMock).toHaveBeenCalledTimes(1);
    expect(tauriEventModule.listen).toHaveBeenCalledWith(SHELL_EVENTS.CLOSE_TO_TRAY, expect.any(Function));
    const { STARTUP_READY_MARKER } = await import("../windowLifecycle");
    expect(console.info).not.toHaveBeenCalledWith(STARTUP_READY_MARKER);
  });

  it("still follows the window when showing it fails, which bootstrap tries again", async () => {
    showMock.mockRejectedValueOnce(new Error("not yet"));

    await expect(init(makePersistedState({}))).rejects.toThrow("not yet");

    expect(onMovedMock).toHaveBeenCalledTimes(1);
    expect(onResizedMock).toHaveBeenCalledTimes(1);
  });

  // Full is what is saved, compact is what the frame was left at: neither a move nor a refit may
  // write the one down as the size of the other.
  it.each([
    ["it is moved", async () => (onMovedMock.mock.calls[0]![0] as () => void)()],
    ["its interface size is applied", async () => (await import("../windowLifecycle")).resizeToMode("compact", { animate: false })],
  ])("keeps the remembered full size of a window it could not grow when %s", async (_name, act) => {
    const lastFullSize = { width: 1280, height: 800 };
    const state = makePersistedState({ uiMode: "full", lastFullSize });
    setupPersistedState(state);
    innerSizeMock.mockResolvedValue({ width: 320, height: 480 });
    setMinSizeMock.mockRejectedValueOnce(new Error("refused"));
    await expect(init(state)).rejects.toThrow("refused");

    await act();

    await vi.waitFor(() => expect(backend.patches().length).toBeGreaterThan(0));
    expect(backend.state()).toMatchObject({ lastFullSize, windowCenterX: 960, windowCenterY: 540 });
  });

  it("stays in the tray after a failure on a --tray launch", async () => {
    readLaunchPlaceMock.mockResolvedValue("tray");
    setMinSizeMock.mockRejectedValueOnce(new Error("refused"));

    await expect(init(makePersistedState({}))).rejects.toThrow("refused");

    expect(showMock).not.toHaveBeenCalled();
  });

  // The position moves back onto a screen after a monitor is unplugged; a full disk is no reason to stay hidden.
  it.each([
    ["a saved centre off every screen", { windowCenterX: 9_000, windowCenterY: 9_000 }],
    ["no saved centre and a window off screen", { windowCenterX: null, windowCenterY: null }],
  ])("finishes the launch when the corrected position cannot be saved: %s", async (_name, saved) => {
    outerPositionMock.mockResolvedValue({ x: 9_000, y: 9_000 });
    backend.failNextWrite(new Error("disk full"));

    await init(makePersistedState(saved));

    expect(showMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["a saved centre", { windowCenterX: 960, windowCenterY: 540 }],
    ["no saved centre", { windowCenterX: null, windowCenterY: null }],
  ])("finishes the launch when the centred position cannot be saved with no monitor known: %s", async (_name, saved) => {
    availableMonitorsMock.mockResolvedValue([]);
    backend.failNextWrite(new Error("disk full"));

    await init(makePersistedState(saved));

    expect(showMock).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// The launch's one show, asked for from outside the lifecycle too
// ---------------------------------------------------------------------------

describe("showAtLaunch", () => {
  beforeEach(() => {
    readLaunchPlaceMock.mockResolvedValue("window");
    vi.spyOn(console, "info").mockImplementation(() => {});
  });

  it("shows the window when the lifecycle never ran", async () => {
    vi.resetModules();
    await (await import("../launchShow")).showAtLaunch();

    expect(showMock).toHaveBeenCalledTimes(1);
  });

  it("does nothing once the launch has shown the window or left it in the tray", async () => {
    vi.resetModules();
    readLaunchPlaceMock.mockResolvedValue("tray");
    await (await import("../windowLifecycle")).initWindowLifecycle();
    readLaunchPlaceMock.mockResolvedValue("window");
    await (await import("../launchShow")).showAtLaunch();

    // The same after a reload of the page, which starts the modules afresh.
    vi.resetModules();
    await (await import("../launchShow")).showAtLaunch();

    expect(showMock).not.toHaveBeenCalled();
  });

  it("shows once for two callers at the same time, and tries again after a failed show", async () => {
    vi.resetModules();
    const { showAtLaunch } = await import("../launchShow");
    showMock.mockRejectedValueOnce(new Error("not yet"));
    await expect(showAtLaunch()).rejects.toThrow("not yet");
    showMock.mockClear();

    await Promise.all([showAtLaunch(), showAtLaunch()]);

    expect(showMock).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// A page reload (Vite in dev, the error boundary's fallback) is not a launch
// ---------------------------------------------------------------------------

describe("a page reload of the same window", () => {
  it("leaves the window where it is and never takes focus", async () => {
    vi.stubEnv("DEV", false);
    readLaunchPlaceMock.mockResolvedValue("window");
    setupPersistedState(makePersistedState({ windowCenterX: 960, windowCenterY: 540 }));
    const info = vi.spyOn(console, "info").mockImplementation(() => {});

    vi.resetModules();
    await (await import("../windowLifecycle")).initWindowLifecycle();
    expect(showMock).toHaveBeenCalledTimes(1);
    expect(setFocusMock).toHaveBeenCalledTimes(1);

    showMock.mockClear();
    setFocusMock.mockClear();
    unminimizeMock.mockClear();
    setPositionMock.mockClear();
    vi.resetModules();
    const reloaded = await import("../windowLifecycle");
    await reloaded.initWindowLifecycle();

    expect(showMock).not.toHaveBeenCalled();
    expect(unminimizeMock).not.toHaveBeenCalled();
    expect(setFocusMock).not.toHaveBeenCalled();
    expect(setPositionMock).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledWith(reloaded.STARTUP_READY_MARKER);
  });

  // The error screen's Restart falls back to a reload. Shown is not placed: the full layout was
  // drawn in the compact frame the window is created with.
  it.each([
    ["a crash before the window was placed", async () => (await import("../launchShow")).showAtLaunch()],
    [
      "a launch that could not place the window",
      async () => {
        setMinSizeMock.mockRejectedValueOnce(new Error("refused"));
        await (await import("../windowLifecycle")).initWindowLifecycle().catch(() => {});
      },
    ],
  ])("places the window after %s, without showing it again", async (_name, firstLoad) => {
    readLaunchPlaceMock.mockResolvedValue("window");
    setupPersistedState(makePersistedState({ uiMode: "full", lastFullSize: { width: 1280, height: 800 } }));
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.resetModules();
    await firstLoad();
    expect(showMock).toHaveBeenCalledTimes(1);
    expect(setSizeMock).not.toHaveBeenCalled();

    vi.resetModules();
    const reloaded = await import("../windowLifecycle");
    await reloaded.initWindowLifecycle();

    expect(setSizeMock).toHaveBeenLastCalledWith(expect.objectContaining({ width: 1280, height: 800 }));
    expect(reloaded.framedUiMode()).toBe("full");
    expect(showMock).toHaveBeenCalledTimes(1);
  });
});

describe("an errand in the full window", () => {
  /** A launch into the saved compact window, then a link in it that opened the full one. */
  async function onErrand() {
    readLaunchPlaceMock.mockResolvedValue("window");
    vi.spyOn(console, "info").mockImplementation(() => {});
    setupPersistedState(makePersistedState({ uiMode: "compact", lastFullSize: { width: 1280, height: 800 } }));
    vi.resetModules();
    const lifecycle = await import("../windowLifecycle");
    await lifecycle.initWindowLifecycle();
    await lifecycle.resizeToMode("full", { animate: false, remember: false });
    (await import("../windowErrand")).noteErrand(true);
    return lifecycle;
  }

  it("is still the full window after a reload of the page", async () => {
    await onErrand();
    setMinSizeMock.mockClear();

    vi.resetModules();
    const reloaded = await import("../windowLifecycle");
    await reloaded.initWindowLifecycle();

    expect(reloaded.framedUiMode()).toBe("full");
    expect(setMinSizeMock).toHaveBeenLastCalledWith(expect.objectContaining({ width: 800, height: 560 }));
  });

  // Closing to the tray and quitting both end in this save.
  it("saves its place and size when it is closed, never the mode", async () => {
    const lifecycle = await onErrand();
    innerSizeMock.mockResolvedValue({ width: 1000, height: 700 });

    await lifecycle.persistWindowState();

    expect(backend.state()).toMatchObject({ uiMode: "compact", lastFullSize: { width: 1000, height: 700 } });
  });

  it("is over at the next launch, which opens the saved window", async () => {
    await onErrand();
    // A new process: the session is gone, and with it what the page noted.
    sessionStorage.clear();
    setSizeMock.mockClear();

    vi.resetModules();
    const launched = await import("../windowLifecycle");
    await launched.initWindowLifecycle();

    expect(setSizeMock).not.toHaveBeenCalled();
    expect(launched.framedUiMode()).toBe("compact");
  });

  it("is forgotten when a launch that failed places the window after all", async () => {
    sessionStorage.setItem("lumasync:errand", "1");
    readLaunchPlaceMock.mockResolvedValue("window");
    vi.spyOn(console, "info").mockImplementation(() => {});
    setupPersistedState(makePersistedState({ uiMode: "compact" }));
    vi.resetModules();
    await (await import("../windowLifecycle")).initWindowLifecycle();

    vi.resetModules();
    expect((await import("../windowErrand")).openingMode({ uiMode: "compact" })).toEqual({ mode: "compact", errand: false });
  });
});

// ---------------------------------------------------------------------------
// A launch reads the state once, and rewrites none of it
// ---------------------------------------------------------------------------

describe("a launch into full mode", () => {
  // Bootstrap had already read the state; reading it again at each step and saving back the mode
  // and centre it was restored from cost round trips and disk syncs before the first frame.
  it("grows to full from the state it is given, reading and writing nothing before it shows", async () => {
    const state = makePersistedState({ uiMode: "full", windowCenterX: 960, windowCenterY: 540 });
    setupPersistedState(state);
    readLaunchPlaceMock.mockResolvedValue("window");
    vi.spyOn(console, "info").mockImplementation(() => {});
    const invoke = vi.spyOn(backend, "invoke");

    vi.resetModules();
    await (await import("../windowLifecycle")).initWindowLifecycle({ state });

    const shownAt = showMock.mock.invocationCallOrder[0];
    const readsBeforeShow = invoke.mock.calls.filter(
      ([command], i) => command === "get_shell_state" && invoke.mock.invocationCallOrder[i] < shownAt,
    );
    expect(readsBeforeShow).toHaveLength(0);
    expect(backend.patches()).toHaveLength(0);
    expect(setSizeMock).toHaveBeenCalled();
  });
});
