import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ShellState } from "@/shared/contracts/shell";

const { loadMock, saveMock, savedListeners } = vi.hoisted(() => ({
  loadMock: vi.fn(),
  saveMock: vi.fn(),
  savedListeners: new Set<(saved: Partial<ShellState>) => void>(),
}));

vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: {
    load: () => loadMock(),
    save: (partial: Partial<ShellState>) => saveMock(partial),
    onSaved: (listener: (saved: Partial<ShellState>) => void) => {
      savedListeners.add(listener);
      return () => savedListeners.delete(listener);
    },
  },
}));

import { __resetPreferencesForTests, getPreference, hydratePreferences, setPreference, usePreference } from "../preferences";

/** Renders and lets the hydration read land inside `act`. */
async function mount() {
  const hook = renderHook(() => usePreference("showNerdStats"));
  await act(async () => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  });
  return hook;
}

describe("preferences: showNerdStats", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    savedListeners.clear();
    __resetPreferencesForTests();
    loadMock.mockResolvedValue({});
    saveMock.mockResolvedValue(undefined);
  });

  afterEach(() => {
    // Unmount first: resetting under a mounted hook is an update outside act.
    cleanup();
    __resetPreferencesForTests();
  });

  it("persists a toggle and shows it at once", async () => {
    const { result } = await mount();

    await act(async () => {
      await setPreference("showNerdStats", true);
    });

    expect(result.current).toBe(true);
    expect(saveMock).toHaveBeenCalledWith({ showNerdStats: true });
  });

  // The shell's persist-failure notice says a change lasts until quit.
  it("keeps the choice for the session, and logs, when the save fails", async () => {
    saveMock.mockRejectedValue(new Error("SHELL_STATE_WRITE_FAILED: disk full"));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const { result } = await mount();

    await act(async () => {
      await setPreference("showNerdStats", true);
    });

    expect(result.current).toBe(true);
    expect(consoleError).toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it("does not let a late load undo a choice made before it arrived", async () => {
    let resolveLoad: (state: Partial<ShellState>) => void = () => {};
    loadMock.mockReturnValue(
      new Promise((resolve) => {
        resolveLoad = resolve;
      }),
    );
    const { result } = renderHook(() => usePreference("showNerdStats"));

    await act(async () => {
      await setPreference("showNerdStats", true);
    });
    await act(async () => {
      resolveLoad({});
    });

    expect(result.current).toBe(true);
  });

  it("follows a write from another window", async () => {
    const { result } = await mount();
    expect(savedListeners.size).toBe(1);

    act(() => {
      for (const listener of savedListeners) listener({ showNerdStats: true });
    });
    expect(result.current).toBe(true);

    act(() => {
      for (const listener of savedListeners) listener({ language: "tr" });
    });
    expect(result.current).toBe(true);
  });
});

describe("preferences: a failed save goes back to what is stored, not to what was on show", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    savedListeners.clear();
    __resetPreferencesForTests();
    saveMock.mockResolvedValue(undefined);
  });

  const refuse = () => {
    saveMock.mockRejectedValue(new Error("SHELL_STATE_WRITE_FAILED"));
    vi.spyOn(console, "error").mockImplementation(() => {});
  };

  afterEach(() => {
    vi.mocked(console.error).mockRestore();
    __resetPreferencesForTests();
  });

  it("when two quick changes both fail", async () => {
    hydratePreferences({ uiZoom: 100 });
    refuse();

    await Promise.all([setPreference("uiZoom", 110), setPreference("uiZoom", 125)]);

    expect(getPreference("uiZoom")).toBe(100);
  });

  it("when another window wrote it while the change was on show", async () => {
    hydratePreferences({ uiZoom: 100 });
    refuse();

    const change = setPreference("uiZoom", 125);
    for (const listener of savedListeners) listener({ uiZoom: 90 });
    await change;

    expect(getPreference("uiZoom")).toBe(90);
  });
});
