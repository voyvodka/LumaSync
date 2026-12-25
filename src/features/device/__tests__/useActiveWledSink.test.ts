import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { LocalOutputsSnapshot } from "@/shared/contracts/device";
import type { shellStore as shellStoreType } from "@/features/persistence/shellStore";

const loadMock = vi.fn<typeof shellStoreType.load>();
const savedListeners = vi.hoisted(() => new Set<(saved: Record<string, unknown>) => void>());
vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: {
    load: () => loadMock(),
    onSaved: (listener: (saved: Record<string, unknown>) => void) => {
      savedListeners.add(listener);
      return () => savedListeners.delete(listener);
    },
    save: vi.fn<typeof shellStoreType.save>(),
    update: vi.fn<typeof shellStoreType.update>().mockResolvedValue({} as Awaited<ReturnType<typeof shellStoreType.update>>),
  },
}));

import { createWledConnectionEventBus } from "../connectionEvents";
import { createLocalOutputs } from "../state/localOutputsStore";
import { useActiveWledSink } from "../useWledSink";

function registry(snapshot: LocalOutputsSnapshot) {
  const read = vi.fn<() => Promise<LocalOutputsSnapshot>>(async () => snapshot);
  return { read, outputs: createLocalOutputs({ read, listen: async () => () => {} }) };
}

const wledBound: LocalOutputsSnapshot = {
  revision: 1,
  outputs: [{ kind: "wled", ip: "192.168.1.42", ledCount: 60, connected: true, reachable: true }],
  driven: { kind: "wled", ip: "192.168.1.42" },
wledRestore: null,
};

describe("useActiveWledSink", () => {
  // A default dependency rebuilt per render re-ran the refresh effect on every
  // render of App, reading the shell state and the registry each time.
  it("reads once on mount, not again on every render", async () => {
    loadMock.mockResolvedValue({} as Awaited<ReturnType<typeof shellStoreType.load>>);
    const { read, outputs } = registry(wledBound);

    const { rerender } = renderHook(() => useActiveWledSink({ localOutputs: outputs }));
    await waitFor(() => expect(loadMock).toHaveBeenCalledTimes(1));
    rerender();
    rerender();

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(loadMock).toHaveBeenCalledTimes(1);
    // One read from starting the store, one from the hook's own refresh.
    expect(read.mock.calls.length).toBeLessThanOrEqual(2);
  });

  it("names the bound device from the registry, and follows it when it goes", async () => {
    loadMock.mockResolvedValue({} as Awaited<ReturnType<typeof shellStoreType.load>>);
    const { outputs } = registry(wledBound);

    const { result } = renderHook(() => useActiveWledSink({ localOutputs: outputs }));
    await waitFor(() => expect(result.current.activeWledIp).toBe("192.168.1.42"));

    act(() => {
      outputs.ingest({ revision: 2, outputs: [], driven: null, wledRestore: null });
    });
    expect(result.current.activeWledIp).toBeNull();
  });

  it("says when the bound device stops answering, while it stays bound", async () => {
    loadMock.mockResolvedValue({} as Awaited<ReturnType<typeof shellStoreType.load>>);
    const { outputs } = registry(wledBound);

    const { result } = renderHook(() => useActiveWledSink({ localOutputs: outputs }));
    await waitFor(() => expect(result.current.activeWledIp).toBe("192.168.1.42"));
    expect(result.current.activeWledReachable).toBe(true);

    act(() => {
      outputs.ingest({
        ...wledBound,
        revision: 2,
        outputs: [{ kind: "wled", ip: "192.168.1.42", ledCount: 60, connected: true, reachable: false }],
      });
    });
    expect(result.current.activeWledIp).toBe("192.168.1.42");
    expect(result.current.activeWledReachable).toBe(false);
  });

  // One output at a time, as the user sees it, while Rust could drive several.
  it("lets the strips go once the user's WLED device is connected and saved", async () => {
    loadMock.mockResolvedValue({} as Awaited<ReturnType<typeof shellStoreType.load>>);
    const { outputs } = registry(wledBound);
    const releaseOthers = vi.fn<(kept: { kind: "wled"; ip: string } | { kind: "serial"; portName: string }) => Promise<void>>()
      .mockResolvedValue();
    const updateShellState = vi.fn<NonNullable<Parameters<typeof useActiveWledSink>[0]>["updateShellState"] & {}>()
      .mockResolvedValue({} as Awaited<ReturnType<typeof shellStoreType.update>>);

    const { result } = renderHook(() => useActiveWledSink({ localOutputs: outputs, releaseOthers, updateShellState }));
    await act(async () => {
      await result.current.markConnected({ ip: "192.168.1.42", mac: null, ledCount: 60, name: null, version: null });
    });

    expect(releaseOthers).toHaveBeenCalledWith({ kind: "wled", ip: "192.168.1.42" });
    expect(updateShellState.mock.invocationCallOrder[0]).toBeLessThan(releaseOthers.mock.invocationCallOrder[0]!);
  });

  // Rust's launch binds the same device; counting it would add `usb` on every launch.
  it("reports the user's connect as a choice, and the launch's bind not", async () => {
    loadMock.mockResolvedValue({} as Awaited<ReturnType<typeof shellStoreType.load>>);
    const { outputs } = registry({ revision: 0, outputs: [], driven: null, wledRestore: { ip: "192.168.1.42", status: null } });
    const connectionEvents = createWledConnectionEventBus();
    const connected = vi.fn<(event: { ip: string }) => void>();
    connectionEvents.subscribe(connected);
    const { result } = renderHook(() =>
      useActiveWledSink({
        localOutputs: outputs,
        releaseOthers: async () => {},
        updateShellState: async () => ({}) as Awaited<ReturnType<typeof shellStoreType.update>>,
        connectionEvents,
      }),
    );

    await waitFor(() => expect(result.current.restore).toEqual({ ip: "192.168.1.42", status: null }));

    act(() => void outputs.ingest(wledBound));
    expect(result.current.activeWledIp).toBe("192.168.1.42");
    expect(result.current.restore).toBeNull();
    expect(connected).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.markConnected({ ip: "192.168.1.42", mac: null, ledCount: 60, name: null, version: null });
    });
    expect(connected).toHaveBeenCalledExactlyOnceWith({ ip: "192.168.1.42" });
  });

  // Rust drops the device on a forget and heals its LED count at launch; App shows what is saved.
  it("follows a saved device that another writer changes", async () => {
    loadMock.mockResolvedValue({} as Awaited<ReturnType<typeof shellStoreType.load>>);
    const { outputs } = registry(wledBound);
    const { result } = renderHook(() => useActiveWledSink({ localOutputs: outputs }));
    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(result.current.savedSink).toBeNull();
    const sink = { ip: "192.168.1.42", port: 4048, ledCount: 60, protocol: "ddp" };

    act(() => {
      for (const listener of savedListeners) {
        listener({ ledStrips: [{ id: "s1", enabled: true, hardware: {}, transport: { kind: "wled", sink } }] });
      }
    });

    expect(result.current.savedSink).toEqual(sink);
  });

  // The listener hears only the keys a save wrote; most saves say nothing about the strips.
  it("keeps the saved device through a save that is not about the strips", async () => {
    const sink = { ip: "192.168.1.42", port: 4048, ledCount: 60, protocol: "ddp" as const };
    loadMock.mockResolvedValue({
      ledStrips: [{ id: "s1", enabled: true, hardware: {}, transport: { kind: "wled", sink } }],
    } as Awaited<ReturnType<typeof shellStoreType.load>>);
    const { outputs } = registry({ revision: 1, outputs: [], driven: null, wledRestore: null });
    const { result } = renderHook(() => useActiveWledSink({ localOutputs: outputs }));
    await waitFor(() => expect(result.current.savedSink).toEqual(sink));

    act(() => {
      for (const listener of savedListeners) listener({ lastSection: "devices" });
    });

    expect(result.current.savedSink).toEqual(sink);
  });

  it("follows a file not yet migrated, whose device Rust writes under its old key", async () => {
    loadMock.mockResolvedValue({} as Awaited<ReturnType<typeof shellStoreType.load>>);
    const { outputs } = registry(wledBound);
    const { result } = renderHook(() => useActiveWledSink({ localOutputs: outputs }));
    await waitFor(() => expect(result.current.ready).toBe(true));
    const sink = { ip: "192.168.1.42", port: 4048, ledCount: 48, protocol: "ddp" };

    act(() => {
      for (const listener of savedListeners) listener({ lastWledSink: sink });
    });

    expect(result.current.savedSink).toEqual(sink);
  });
});
