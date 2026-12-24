import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ShellStateSavedListener } from "@/features/persistence/shellStore";
import type { ShellState } from "@/shared/contracts/shell";

import { useSavedStrips } from "../useSavedStrips";

const store = vi.hoisted(() => ({ load: vi.fn<() => Promise<Partial<ShellState>>>(), listeners: new Set<ShellStateSavedListener>() }));
vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: {
    load: store.load,
    onSaved: (listener: ShellStateSavedListener) => {
      store.listeners.add(listener);
      return () => store.listeners.delete(listener);
    },
  },
}));

const strip = (id: string) => ({ id, enabled: true, transport: { kind: "serial" as const, portName: "COM3" }, hardware: {} });
const saved = (partial: Partial<ShellState>) => act(() => store.listeners.forEach((listener) => listener(partial)));

describe("useSavedStrips", () => {
  beforeEach(() => {
    store.load.mockReset().mockResolvedValue({ ledStrips: [strip("a")] });
    store.listeners.clear();
  });

  it("reads them, follows a save of them, and keeps the same array through one that changed nothing", async () => {
    const { result, unmount } = renderHook(useSavedStrips);
    expect(result.current).toBeNull();
    await waitFor(() => expect(result.current).toEqual([strip("a")]));
    const first = result.current;
    saved({ uiMode: "full" });
    saved({ ledStrips: [strip("a")] });
    expect(result.current).toBe(first);
    saved({ ledStrips: [strip("b")] });
    expect(result.current).toEqual([strip("b")]);
    unmount();
    expect(store.listeners.size).toBe(0);
  });

  it("draws the room without them when they cannot be read", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    store.load.mockRejectedValue(new Error("no file"));
    const { result } = renderHook(useSavedStrips);
    await waitFor(() => expect(result.current).toEqual([]));
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });
});
