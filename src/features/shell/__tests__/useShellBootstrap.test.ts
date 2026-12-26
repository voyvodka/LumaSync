import { renderHook, waitFor } from "@testing-library/react";
import { StrictMode, createElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { LightsSnapshot } from "@/shared/contracts/lights";
import type { ShellState } from "@/shared/contracts/shell";
import { lightsNow, stripRow } from "@/test/lights";

const loadShellStateMock = vi.fn();
const saveShellStateMock = vi.hoisted(() => vi.fn<(patch: Partial<ShellState>) => Promise<void>>());

vi.mock("../windowLifecycle", () => ({
  initWindowLifecycle: vi.fn(() => Promise.resolve()),
  framedUiMode: () => "compact",
  loadShellState: () => loadShellStateMock(),
  saveShellState: saveShellStateMock,
}));
const showAtLaunchMock = vi.hoisted(() => vi.fn<() => Promise<void>>(() => Promise.resolve()));
/** A page reload finds the window placed; a launch does not. */
const launchPlacedMock = vi.hoisted(() => vi.fn<() => boolean>(() => false));
vi.mock("../launchShow", () => ({ showAtLaunch: showAtLaunchMock, launchPlaced: launchPlacedMock }));
vi.mock("../useTrayIntegration", () => ({ pushTrayLabels: vi.fn() }));
vi.mock("@/features/platform/platformApi", () => ({ showNotification: vi.fn() }));

const readRegistryMock = vi.hoisted(() => vi.fn<() => Promise<null>>());
vi.mock("@/features/device/state/localOutputsStore", () => ({ localOutputs: { refresh: () => readRegistryMock() } }));

const readLightsMock = vi.hoisted(() => vi.fn<() => Promise<LightsSnapshot | null>>());
vi.mock("@/features/lights/state/lightsStore", () => ({ lightsStore: { refresh: () => readLightsMock() } }));

import { pushTrayLabels } from "../useTrayIntegration";
import { useShellBootstrap, type ShellBootstrapSink } from "../useShellBootstrap";

function sink(overrides: Partial<ShellBootstrapSink> = {}): ShellBootstrapSink {
  return {
    t: ((key: string) => key) as unknown as ShellBootstrapSink["t"],
    setUIMode: vi.fn(),
    setActiveSection: vi.fn(),
    setHueStartConfig: vi.fn(),
    restoreLighting: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

/**
 * The launch restore is the Rust transaction's (`origin: "boot"`): it reads the
 * saved mode and outputs itself, keeps a strip that is not there yet selected,
 * and waits out a held Hue area once. What is left here is the order of the
 * boot spine around it. docs/architecture/lighting-transaction.md.
 */
describe("useShellBootstrap", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    readRegistryMock.mockResolvedValue(null);
    readLightsMock.mockResolvedValue(lightsNow());
    saveShellStateMock.mockResolvedValue(undefined);
    loadShellStateMock.mockResolvedValue({
      uiMode: "compact",
      lightingMode: { kind: "ambilight", ambilight: { brightness: 0.6 } },
      lastOutputTargets: ["usb", "hue"],
    });
  });

  // The window shows once `initWindowLifecycle` resolves; what its first frame draws must already
  // be the stored values, not defaults that settle a moment later.
  it("reads the lights and sets the stored Hue facts before the window is shown", async () => {
    const { initWindowLifecycle } = await import("../windowLifecycle");
    const bag = sink();
    let setBeforeShow: unknown[] = [];
    vi.mocked(initWindowLifecycle).mockImplementationOnce(() => {
      setBeforeShow = [
        readLightsMock.mock.settledResults.length,
        vi.mocked(bag.setHueStartConfig).mock.calls.length,
      ];
      return Promise.resolve();
    });

    renderHook(() => useShellBootstrap(bag));

    await waitFor(() => expect(initWindowLifecycle).toHaveBeenCalled());
    expect(setBeforeShow).toEqual([1, 1]);
  });

  describe("the first start", () => {
    const openedOnce = { uiMode: "full", hasCompletedOnboarding: true };
    const boot = async (stored: Partial<ShellState>, lights: LightsSnapshot | null) => {
      loadShellStateMock.mockResolvedValue(stored);
      readLightsMock.mockResolvedValue(lights);
      const bag = sink();
      const { result } = renderHook(() => useShellBootstrap(bag));
      await waitFor(() => expect(result.current.bootstrapDone).toBe(true));
      return bag;
    };

    const windowOf = (bag: ShellBootstrapSink) => vi.mocked(bag.setUIMode).mock.calls.map(([mode]) => mode);

    it("opens the full window, and saves that only once it shows", async () => {
      const { initWindowLifecycle } = await import("../windowLifecycle");
      let savedBefore = -1;
      vi.mocked(initWindowLifecycle).mockImplementationOnce(async () => {
        savedBefore = saveShellStateMock.mock.calls.length;
      });
      const bag = await boot({}, lightsNow());
      expect(windowOf(bag)).toEqual(["full"]);
      expect(vi.mocked(initWindowLifecycle).mock.calls[0]?.[0]).toMatchObject({ state: openedOnce });
      expect(savedBefore).toBe(0);
      expect(saveShellStateMock.mock.calls).toEqual([[openedOnce]]);
    });

    it.each<[string, Partial<ShellState>, LightsSnapshot | null]>([
      ["a light", {}, lightsNow(stripRow("ready"))],
      ["a window that was chosen", { uiMode: "compact" }, lightsNow()],
      ["the first steps of an older build done", { hasCompletedOnboarding: true }, lightsNow()],
      ["lights nobody could read", {}, null],
    ])("is none with %s, which stays as it is", async (_what, stored, lights) => {
      const bag = await boot(stored, lights);
      expect(windowOf(bag)).toEqual(["compact"]);
      expect(saveShellStateMock).not.toHaveBeenCalled();
    });
  });

  it("asks for the restore once, with the saved mode", async () => {
    const bag = sink();

    renderHook(() => useShellBootstrap(bag));

    await waitFor(() => expect(bag.restoreLighting).toHaveBeenCalledTimes(1));
    expect(bag.restoreLighting).toHaveBeenCalledWith({
      lightingMode: { kind: "ambilight", ambilight: { brightness: 0.6 } },
    });
  });

  // The restore can wait seconds on a Hue start; the tray kept its English
  // labels and the shell its boot state for all of it.
  it("finishes the boot without waiting for the restore, which reports on its own", async () => {
    let finishRestore!: () => void;
    const restoreLighting = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishRestore = resolve;
        }),
    );
    const bag = sink({ restoreLighting });

    const { result } = renderHook(() => useShellBootstrap(bag));

    await waitFor(() => expect(result.current.bootstrapDone).toBe(true));
    expect(pushTrayLabels).toHaveBeenCalledTimes(1);
    expect(result.current.lightingRestored).toBe(false);
    finishRestore();
    await waitFor(() => expect(result.current.lightingRestored).toBe(true));
  });

  // Off is asked too: the boot request is what tells Rust the saved choice,
  // so the tray's resume and the outputs shown are right from the first frame.
  it("asks for the restore with the mode off as well", async () => {
    loadShellStateMock.mockResolvedValue({ lightingMode: { kind: "off" } });
    const bag = sink();

    const { result } = renderHook(() => useShellBootstrap(bag));

    await waitFor(() => expect(result.current.bootstrapDone).toBe(true));
    expect(bag.restoreLighting).toHaveBeenCalledWith({ lightingMode: { kind: "off" } });
  });

  // Rust may have the strip connected before the window opens; unread, it would show as no light.
  it("is not done before the connected outputs are read", async () => {
    let answer!: () => void;
    readRegistryMock.mockReturnValue(new Promise((resolve) => (answer = () => resolve(null))));
    const bag = sink();
    const { result } = renderHook(() => useShellBootstrap(bag));
    await waitFor(() => expect(readRegistryMock).toHaveBeenCalled());
    expect(result.current.bootstrapDone).toBe(false);

    answer();

    await waitFor(() => expect(result.current.bootstrapDone).toBe(true));
  });

  it("still reports done when the restore throws, so the UI is not blocked", async () => {
    const bag = sink({ restoreLighting: vi.fn().mockRejectedValue(new Error("boom")) });

    const { result } = renderHook(() => useShellBootstrap(bag));

    await waitFor(() => expect(result.current.lightingRestored).toBe(true));
    expect(result.current.bootstrapDone).toBe(true);
  });

  // The window is created hidden: a launch that failed before showing it looked like no launch at all.
  describe("when a step before the window is shown fails", () => {
    async function expectShownAndLit(bag: ShellBootstrapSink) {
      const { result } = renderHook(() => useShellBootstrap(bag));
      await waitFor(() => expect(result.current.lightingRestored).toBe(true));
      expect(result.current.bootstrapDone).toBe(true);
      expect(showAtLaunchMock).toHaveBeenCalled();
      expect(pushTrayLabels).toHaveBeenCalled();
      expect(bag.restoreLighting).toHaveBeenCalledTimes(1);
    }

    it("shows it and restores the lights with the saved state unreadable", async () => {
      loadShellStateMock.mockRejectedValue(new Error("unreadable"));
      const bag = sink();

      await expectShownAndLit(bag);
      expect(bag.restoreLighting).toHaveBeenCalledWith({});
    });

    it("draws the layout the window is sized for when placing it fails", async () => {
      const { initWindowLifecycle } = await import("../windowLifecycle");
      vi.mocked(initWindowLifecycle).mockRejectedValueOnce(new Error("no monitors"));
      loadShellStateMock.mockResolvedValue({ uiMode: "full", lightingMode: { kind: "solid" } });
      const bag = sink();

      await expectShownAndLit(bag);
      expect(bag.setUIMode).toHaveBeenLastCalledWith("compact", false);
      expect(bag.restoreLighting).toHaveBeenCalledWith({ lightingMode: { kind: "solid" } });
    });
  });

  // The saved mode is compact all through an errand: read alone, a reload drew the compact layout in a
  // full-sized window.
  it("draws the full window again after a reload during an errand", async () => {
    launchPlacedMock.mockReturnValue(true);
    sessionStorage.setItem("lumasync:errand", "1");
    const bag = sink();
    renderHook(() => useShellBootstrap(bag));
    await vi.waitFor(() => expect(bag.setUIMode).toHaveBeenCalledExactlyOnceWith("full", true));
    launchPlacedMock.mockReturnValue(false);
    sessionStorage.removeItem("lumasync:errand");
  });

  it("runs once under StrictMode's double mount", async () => {
    const bag = sink();
    const wrapper = ({ children }: { children: ReactNode }) => createElement(StrictMode, null, children);

    const { result } = renderHook(() => useShellBootstrap(bag), { wrapper });

    await waitFor(() => expect(result.current.bootstrapDone).toBe(true));
    expect(bag.restoreLighting).toHaveBeenCalledTimes(1);
    expect(loadShellStateMock).toHaveBeenCalledTimes(1);
  });
});
