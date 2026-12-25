import { renderHook, waitFor } from "@testing-library/react";
import { StrictMode, createElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const loadShellStateMock = vi.fn();

const savedListeners = vi.hoisted(() => new Set<(saved: Record<string, unknown>) => void>());
vi.mock("../windowLifecycle", () => ({
  initWindowLifecycle: vi.fn(() => Promise.resolve()),
  framedUiMode: () => "compact",
  loadShellState: () => loadShellStateMock(),
  onShellStateSaved: (listener: (saved: Record<string, unknown>) => void) => {
    savedListeners.add(listener);
    return () => savedListeners.delete(listener);
  },
}));
const showAtLaunchMock = vi.hoisted(() => vi.fn<() => Promise<void>>(() => Promise.resolve()));
/** A page reload finds the window placed; a launch does not. */
const launchPlacedMock = vi.hoisted(() => vi.fn<() => boolean>(() => false));
vi.mock("../launchShow", () => ({ showAtLaunch: showAtLaunchMock, launchPlaced: launchPlacedMock }));
vi.mock("../useTrayIntegration", () => ({ pushTrayLabels: vi.fn() }));
vi.mock("@/features/platform/platformApi", () => ({ showNotification: vi.fn() }));

const readRegistryMock = vi.hoisted(() => vi.fn<() => Promise<null>>());
vi.mock("@/features/device/state/localOutputsStore", () => ({ localOutputs: { refresh: () => readRegistryMock() } }));

import { pushTrayLabels } from "../useTrayIntegration";
import { useShellBootstrap, type ShellBootstrapSink } from "../useShellBootstrap";

function sink(overrides: Partial<ShellBootstrapSink> = {}): ShellBootstrapSink {
  return {
    t: ((key: string) => key) as unknown as ShellBootstrapSink["t"],
    setUIMode: vi.fn(),
    setActiveSection: vi.fn(),
    setSavedCalibration: vi.fn(),
    setHasCompletedOnboarding: vi.fn(),
    setOnboardingBootFacts: vi.fn<ShellBootstrapSink["setOnboardingBootFacts"]>(),
    setHueStartConfig: vi.fn(),
    setHuePaired: vi.fn<ShellBootstrapSink["setHuePaired"]>(),
    setStrips: vi.fn<ShellBootstrapSink["setStrips"]>(),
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
    loadShellStateMock.mockResolvedValue({
      uiMode: "compact",
      lightingMode: { kind: "ambilight", ambilight: { brightness: 0.6 } },
      lastOutputTargets: ["usb", "hue"],
    });
  });

  // The window shows once `initWindowLifecycle` resolves; what its first frame draws must already
  // be the stored values, not defaults that settle a moment later.
  it("sets the stored layout, onboarding and Hue facts before the window is shown", async () => {
    const { initWindowLifecycle } = await import("../windowLifecycle");
    const bag = sink();
    let setBeforeShow: unknown[] = [];
    vi.mocked(initWindowLifecycle).mockImplementationOnce(() => {
      setBeforeShow = [
        vi.mocked(bag.setSavedCalibration).mock.calls.length,
        vi.mocked(bag.setHasCompletedOnboarding).mock.calls.length,
        vi.mocked(bag.setOnboardingBootFacts).mock.calls.length,
        vi.mocked(bag.setHueStartConfig).mock.calls.length,
      ];
      return Promise.resolve();
    });

    renderHook(() => useShellBootstrap(bag));

    await waitFor(() => expect(initWindowLifecycle).toHaveBeenCalled());
    expect(setBeforeShow).toEqual([1, 1, 1, 1]);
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
    // An Off choice is not lighting that ran, so the guide's last step still stands.
    expect(bag.setOnboardingBootFacts).toHaveBeenCalledWith({ outputRemembered: false, hasRunLighting: false });
  });

  it("tells the guide what is remembered and that a saved mode ran", async () => {
    loadShellStateMock.mockResolvedValue({
      lastSuccessfulPort: "COM3",
      lightingMode: { kind: "solid" },
    });
    const bag = sink();

    const { result } = renderHook(() => useShellBootstrap(bag));

    await waitFor(() => expect(result.current.bootstrapDone).toBe(true));
    expect(bag.setOnboardingBootFacts).toHaveBeenCalledWith({ outputRemembered: true, hasRunLighting: true });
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

  // The lighting reads the primary strip's layout: a strip forgotten, or the primary laid out from
  // its own page, moves it, and the mode gate must not keep the one read at boot.
  it("follows the primary strip's layout when the strips are saved", async () => {
    const bag = sink();
    const { result } = renderHook(() => useShellBootstrap(bag));
    await waitFor(() => expect(result.current.bootstrapDone).toBe(true));
    vi.mocked(bag.setSavedCalibration).mockClear();

    for (const listener of savedListeners) listener({ lastSection: "devices" });
    expect(bag.setSavedCalibration).not.toHaveBeenCalled();

    for (const listener of savedListeners) listener({ ledStrips: [] });
    expect(bag.setSavedCalibration).toHaveBeenCalledWith(undefined);
  });
});
