import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { DisplayInfo, DisplaySnapshot } from "@/shared/contracts/display";
import { displaySnapshot } from "@/test/displays";

const bridge = vi.hoisted(() => ({
  shown: null as DisplaySnapshot | null,
  announce: null as ((snapshot: DisplaySnapshot) => void) | null,
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("../../calibrationApi", () => ({ getDisplays: () => Promise.resolve(bridge.shown) }));
vi.mock("../../displayEventsApi", () => ({
  listenDisplaysChanged: (handler: (snapshot: DisplaySnapshot) => void) => {
    bridge.announce = handler;
    return Promise.resolve(() => {
      bridge.announce = null;
    });
  },
}));
vi.mock("@/features/persistence/shellStore", () => ({ shellStore: { load: () => Promise.resolve({}) } }));

import { __resetLedSetupSourceForTests } from "../../state/ledSetupSource";
import { useCapturedDisplayName } from "../useCapturedDisplayName";

const display = (id: string, isPrimary: boolean): DisplayInfo => ({
  id, label: `Monitor ${id}`, builtIn: false, width: 1920, height: 1080, x: 0, y: 0, scaleFactor: 1, isPrimary,
});
const TWO = [display("a", false), display("b", true)];

describe("useCapturedDisplayName", () => {
  beforeEach(() => {
    __resetLedSetupSourceForTests();
  });

  it("names the main display when the chosen one is gone, not the first in the list", async () => {
    bridge.shown = displaySnapshot(TWO, "gone");
    const { result } = renderHook(() => useCapturedDisplayName());
    await waitFor(() => expect(result.current).toBe("Monitor b"));
  });

  it("follows what Rust announces, and drops an older announcement", async () => {
    bridge.shown = displaySnapshot(TWO, null, 2);
    const { result, unmount } = renderHook(() => useCapturedDisplayName());
    await waitFor(() => expect(result.current).toBe("Monitor b"));

    act(() => bridge.announce?.(displaySnapshot(TWO, "a", 3)));
    expect(result.current).toBe("Monitor a");
    act(() => bridge.announce?.(displaySnapshot(TWO, "b", 2)));
    expect(result.current).toBe("Monitor a");

    unmount();
    await waitFor(() => expect(bridge.announce).toBeNull());
  });

  it("says nothing with one display", async () => {
    bridge.shown = displaySnapshot([TWO[0]!]);
    const { result } = renderHook(() => useCapturedDisplayName());
    act(() => bridge.announce?.(displaySnapshot([TWO[0]!], null, 2)));
    await waitFor(() => expect(result.current).toBeNull());
  });
});
