import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { lightsStore } from "@/features/lights/state/lightsStore";
import type { LightRow } from "@/shared/contracts/lights";
import { hueRow, lightsNow, stripRow } from "@/test/lights";

vi.mock("@/features/lights/lightsApi", () => ({ getLights: () => new Promise(() => {}) }));
vi.mock("@/features/lights/lightsEventsApi", () => ({ listenLightsChanged: () => new Promise(() => {}) }));

import { awayWordOf, stripWordOf, unlitStrips, useUsbStripStatus } from "../useUsbStripStatus";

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

  it("reads a strip by the light it names, and by its port where that is gone", () => {
    listed(stripRow("ready", { id: "desk", address: "COM9" }), stripRow("lit", { id: "wall", brand: "wled", address: "10.0.0.7" }));
    const { result } = renderHook(() => useUsbStripStatus(undefined));
    const of = (lightId: string, portName?: string) => result.current.stripStatus({ ...strip, lightId, portName });
    expect(of("desk", "COM3")).toMatchObject({ status: "connected", port: "COM9", id: "desk" });
    expect(of("wall")).toMatchObject({ status: "connected", port: null, id: "wall", lit: true });
    expect(of("gone", "COM9")).toMatchObject({ id: "desk" });
    expect(of("gone", "COM3")).toMatchObject({ status: "disconnected", port: "COM3", id: null });
    expect(of("gone")).toMatchObject({ status: "unlinked", port: null, id: null });
  });

  it("says nothing of a strip or the bridge before the lights are read, and knows a portless one all the same", () => {
    const { result } = renderHook(() => useUsbStripStatus(undefined));
    expect(result.current.stripStatus(strip).status).toBe("unlinked");
    expect(result.current.stripStatus({ ...strip, portName: "COM3" })).toMatchObject({ status: "unknown", word: null });
    expect(result.current.stripStatus({ ...strip, lightId: "wall" })).toMatchObject({ status: "unknown", port: null });
    expect(result.current.hueNow).toMatchObject({ status: "unknown", word: null });
    expect(unlitStrips([{ ...strip, portName: "COM3" }], result.current.stripStatus).size).toBe(0);
  });

  // One nobody has laid out can be lit too, in one colour.
  it("has the word every other screen has for a strip, and says which cannot be lit", () => {
    listed(stripRow("lit", { id: "a" }), stripRow("ready", { id: "b", address: "COM4" }), stripRow("ready", { id: "c", address: "COM5", reason: "setZoneCount" }), stripRow("notConnected", { id: "d", address: "COM6" }), stripRow("off", { id: "e", address: "COM7" }));
    const { result } = renderHook(() => useUsbStripStatus(true));
    const drawn = ["COM3", "COM4", "COM5", "COM6", "COM7", "COM9", undefined].map((portName, i) => ({ ...strip, stripId: String(i), portName }));
    const said = drawn.map((one) => stripWordOf(result.current.stripStatus(one)));
    expect(said).toEqual(["lights:state.lit", "lights:state.ready", "lights:state.oneColour", "lights:state.notConnected", "lights:state.off", "roomMap:inspector.usbConnectionDisconnected", "roomMap:inspector.usbNoPort"]);
    expect(drawn.map((one) => awayWordOf(result.current.stripStatus(one)))).toEqual([null, null, null, ...said.slice(3)]);
    expect([...unlitStrips(drawn, result.current.stripStatus)]).toEqual(["usb-3", "usb-4", "usb-5"]);
    // It is held all the same, and a blink reaches it.
    expect(result.current.stripStatus(drawn[2]!)).toMatchObject({ status: "connected", off: false });
  });

  it("lets a strip linked to no light glow, since a room can be planned before its strips are there", () => {
    listed(stripRow("notConnected"));
    const { result } = renderHook(() => useUsbStripStatus(true));
    const drawn = [{ ...strip, stripId: "drawn" }, { ...strip, stripId: "linked", portName: "COM3" }];
    expect([...unlitStrips(drawn, result.current.stripStatus)]).toEqual(["usb-linked"]);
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
