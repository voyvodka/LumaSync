import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { lightsStore } from "@/features/lights/state/lightsStore";
import type { LedCalibrationConfig } from "@/shared/contracts/calibration";
import type { LightRow } from "@/shared/contracts/lights";
import { hueRow, lightsNow, stripRow } from "@/test/lights";

vi.mock("@/features/lights/lightsApi", () => ({ getLights: () => new Promise(() => {}) }));
vi.mock("@/features/lights/lightsEventsApi", () => ({ listenLightsChanged: () => new Promise(() => {}) }));

import { useSavedStrips } from "../useSavedStrips";

const LAYOUT = { totalLeds: 60 } as LedCalibrationConfig;
const listed = (...lights: LightRow[]) => act(() => void lightsStore.ingest(lightsNow(...lights)));

describe("useSavedStrips", () => {
  beforeEach(() => act(() => lightsStore.store.set({ snapshot: null })));

  it("is the saved strips as they are drawn, and the same array while only how they are changes", () => {
    const { result } = renderHook(useSavedStrips);
    expect(result.current).toBeNull();
    listed(stripRow("lit", { layout: LAYOUT }), stripRow("ready", { id: "w", brand: "wled", address: "10.0.0.9" }), hueRow());
    expect(result.current).toEqual([
      { id: "strip-1", transport: { kind: "serial", portName: "COM3" }, layout: LAYOUT },
      { id: "w", transport: null },
    ]);
    const first = result.current;
    listed(stripRow("stopped", { layout: LAYOUT, name: "Desk" }), stripRow("lit", { id: "w", brand: "wled", address: "10.0.0.9" }));
    expect(result.current).toBe(first);
    listed(stripRow("lit", { layout: LAYOUT, tape: { leds: 90 } }));
    expect(result.current?.[0]?.tape).toEqual({ leds: 90 });
    listed(stripRow("lit"));
    expect(result.current).toEqual([{ id: "strip-1", transport: { kind: "serial", portName: "COM3" } }]);
  });

  it("is the same array for a map opened again", () => {
    const first = renderHook(useSavedStrips);
    listed(stripRow("lit", { layout: LAYOUT }));
    const strips = first.result.current;
    first.unmount();
    listed(stripRow("stopped", { layout: LAYOUT }));
    expect(renderHook(useSavedStrips).result.current).toBe(strips);
  });

  it("draws the room without them when the lights cannot be read", () => {
    const { result } = renderHook(useSavedStrips);
    act(() => lightsStore.store.set({ snapshot: null, unread: true }));
    expect(result.current).toEqual([]);
  });
});
