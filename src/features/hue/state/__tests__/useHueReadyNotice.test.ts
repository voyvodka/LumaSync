import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Light } from "@/features/lights/model/lights";

import { useHueReadyNotice, type HueReadyInput } from "../useHueReadyNotice";

const hue = (state: Light["state"]): Light => ({ id: "hue", kind: "hue", name: null, state, on: false, target: "hue", page: "hue", sink: null, leds: null });
const LOST: HueReadyInput = { lights: [hue("unreachable")], leftOut: "unreachable", changing: false };
const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("useHueReadyNotice", () => {
  // The first notice had gone long before the bridge was back.
  it("tells once that a bridge the mode went on without answers again", () => {
    const { result, rerender } = renderHook(useHueReadyNotice, { initialProps: LOST });
    wait(60_000);
    expect(result.current).toBe(false);

    rerender({ ...LOST, lights: [hue("ready")] });
    wait(1_000);
    expect(result.current).toBe(true);
    wait(8_000);
    expect(result.current).toBe(false);
  });

  it("says nothing of a Hue the launch takes back by itself", () => {
    const { result, rerender } = renderHook(useHueReadyNotice, { initialProps: LOST });
    rerender({ ...LOST, lights: [hue("ready")] });
    wait(300);
    rerender({ ...LOST, lights: [hue("ready")], changing: true });
    wait(5_000);
    rerender({ lights: [hue("lit")], leftOut: null, changing: false });
    wait(5_000);
    expect(result.current).toBe(false);
  });

  it("goes with the next choice", () => {
    const { result, rerender } = renderHook(useHueReadyNotice, { initialProps: LOST });
    rerender({ ...LOST, lights: [hue("ready")] });
    wait(1_000);
    expect(result.current).toBe(true);
    rerender({ lights: [hue("ready")], leftOut: null, changing: false });
    expect(result.current).toBe(false);
  });
});
