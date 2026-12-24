import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { __resetLedSetupSourceForTests } from "@/features/calibration/state/ledSetupSource";
import { CAPTURE_DISPLAY_STATE, type DisplayInfo, type DisplaySnapshot } from "@/shared/contracts/display";
import { displaySnapshot } from "@/test/displays";

import { useMissingDisplay } from "../useMissingDisplay";
import { keyT } from "./noticeFixtures";

let read: () => Promise<DisplaySnapshot>;
vi.mock("@/features/calibration/calibrationApi", () => ({ getDisplays: () => read() }));

let announce: (snapshot: DisplaySnapshot) => void = () => {};
let stopped = 0;
vi.mock("@/features/calibration/displayEventsApi", () => ({
  listenDisplaysChanged: (handler: (snapshot: DisplaySnapshot) => void) => {
    announce = handler;
    return Promise.resolve(() => {
      stopped += 1;
    });
  },
}));

const MSI: DisplayInfo = { id: "msi", label: "MSI", builtIn: false, width: 1920, height: 1080, x: 0, y: 0, scaleFactor: 1, isPrimary: true };
const TV: DisplayInfo = { ...MSI, id: "tv", label: "TV", x: 1920, isPrimary: false };

function without(state: DisplaySnapshot["capture"]["state"], displays: DisplayInfo[], revision: number): DisplaySnapshot {
  const displayId = state === CAPTURE_DISPLAY_STATE.UNSURE ? "msi" : null;
  return { revision, displays, capture: { state, displayId, name: "TV", width: 3840, height: 2160 }, saveFailed: false };
}

beforeEach(() => {
  __resetLedSetupSourceForTests();
  stopped = 0;
  read = () => Promise.resolve(displaySnapshot([MSI, TV], "tv"));
});

describe("useMissingDisplay", () => {
  it("follows the chosen display away and back", async () => {
    const { result } = renderHook(() => useMissingDisplay(true, keyT));
    await waitFor(() => expect(announce).toBeDefined());
    expect(result.current).toBeNull();

    act(() => announce(without(CAPTURE_DISPLAY_STATE.WAITING, [MSI], 2)));
    const msi = { id: "msi", name: "MSI" };
    expect(result.current).toEqual({ state: "waiting", name: "TV", standIn: null, only: msi, main: msi });
    const other = { ...TV, id: "other", label: "LG" };
    act(() => announce(without(CAPTURE_DISPLAY_STATE.MISSING, [other, MSI], 3)));
    expect(result.current).toEqual({ state: "missing", name: "TV", standIn: null, only: null, main: msi });
    act(() => announce(without(CAPTURE_DISPLAY_STATE.UNSURE, [other, MSI], 4)));
    expect(result.current).toMatchObject({ state: "unsure", standIn: "MSI", only: null });
    act(() => announce(displaySnapshot([MSI, TV], "tv", 5)));
    expect(result.current).toBeNull();
  });

  it("reads what was already missing as Ambilight starts, and says nothing in another mode", async () => {
    read = () => Promise.resolve(without(CAPTURE_DISPLAY_STATE.MISSING, [MSI], 1));
    const { result, rerender } = renderHook(({ on }) => useMissingDisplay(on, keyT), { initialProps: { on: false } });
    expect(result.current).toBeNull();
    rerender({ on: true });
    await waitFor(() => expect(result.current?.state).toBe("missing"));
    rerender({ on: false });
    expect(result.current).toBeNull();
    await waitFor(() => expect(stopped).toBe(1));
  });
});
