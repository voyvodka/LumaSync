import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { lightsStore } from "@/features/lights/state/lightsStore";
import type { LightRow } from "@/shared/contracts/lights";
import { hueRow, lightsNow, stripRow } from "@/test/lights";

vi.mock("@/features/lights/lightsApi", () => ({ getLights: () => new Promise(() => {}) }));
vi.mock("@/features/lights/lightsEventsApi", () => ({ listenLightsChanged: () => new Promise(() => {}) }));

import { useUsbStripStatus } from "../useUsbStripStatus";

const strip = { stripId: "s", startX: 0, startY: 0, endX: 1, endY: 0, ledCount: 30 };
const listed = (...lights: LightRow[]) => act(() => void lightsStore.ingest(lightsNow(...lights)));

describe("useUsbStripStatus", () => {
  beforeEach(() => act(() => lightsStore.store.set({ snapshot: null })));

  it("reads a strip that names no port as unlinked, even with a controller connected", () => {
    listed(stripRow("ready"));
    const { result } = renderHook(() => useUsbStripStatus(undefined));
    expect(result.current.stripStatus(strip)).toMatchObject({ status: "unlinked", port: null, id: null, word: null });
    expect(result.current.stripStatus({ ...strip, portName: "COM3" })).toMatchObject({ status: "connected", port: "COM3", id: "strip-1" });
    // Drawn for a strip that was forgotten since.
    expect(result.current.stripStatus({ ...strip, portName: "COM4" })).toMatchObject({ status: "disconnected", port: "COM4", id: null, off: false });
  });

  it("says nothing of a strip or the bridge before the lights are read, and knows a portless one all the same", () => {
    const { result } = renderHook(() => useUsbStripStatus(undefined));
    expect(result.current.stripStatus(strip).status).toBe("unlinked");
    expect(result.current.stripStatus({ ...strip, portName: "COM3" })).toMatchObject({ status: "unknown", word: null });
    expect(result.current.hueNow).toMatchObject({ status: "unknown", word: null });
  });

  // Each of two drawn strips said how the one that drove the output was.
  it("says each strip in its own word, and the area in its", () => {
    listed(stripRow("lit", { id: "a" }), stripRow("stopped", { id: "b", address: "COM4" }), stripRow("off", { id: "c", address: "COM5" }), hueRow("repair"));
    const { result } = renderHook(() => useUsbStripStatus(true));
    const on = (portName: string) => result.current.stripStatus({ ...strip, portName });
    expect(on("COM3")).toMatchObject({ id: "a", status: "connected", lit: true, word: null, off: false });
    expect(on("COM4")).toMatchObject({ id: "b", status: "disconnected", lit: false, word: "lights:state.stopped", off: false });
    // Nothing holds its port, so a blink could only fail.
    expect(on("COM5")).toMatchObject({ id: "c", status: "disconnected", word: "lights:state.off", off: true });
    expect(result.current.hueNow).toMatchObject({ id: "hue", lit: false, word: "lights:state.repair" });
  });
});
