import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NO_RUNTIME_HEALTH_ISSUES, type RuntimeHealth } from "@/shared/contracts/telemetry";

const bridge = vi.hoisted(() => ({
  push: null as ((health: unknown) => void) | null,
  seed: null as unknown,
}));
vi.mock("../telemetryApi", () => ({ getFullTelemetrySnapshot: () => Promise.resolve(bridge.seed) }));
vi.mock("../runtimeHealthEventsApi", () => ({
  listenRuntimeHealth: (listener: (health: unknown) => void) => {
    bridge.push = listener;
    return Promise.resolve(() => {});
  },
}));

import { __resetRuntimeHealthForTests, useRuntimeHealth } from "../runtimeHealthSource";
import { mapRuntimeHealth } from "../runtimeHealthShape";

const settle = () =>
  act(async () => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  });

describe("the runtime health a window holds", () => {
  beforeEach(() => {
    bridge.seed = { usb: {}, hue: null, health: NO_RUNTIME_HEALTH_ISSUES };
  });
  afterEach(() => {
    cleanup();
    __resetRuntimeHealthForTests();
  });

  it("starts from the health Rust kept, not from the numbers beside it", async () => {
    bridge.seed = {
      usb: { lastCaptureErrorCode: "AMBILIGHT_CAPTURE_FRAME_UNAVAILABLE", lastCaptureErrorAtSecs: 0, linkConstrained: true, linkMaxFps: 19 },
      hue: null,
      health: NO_RUNTIME_HEALTH_ISSUES,
    };
    const { result } = renderHook(() => useRuntimeHealth((health) => health));
    await settle();
    expect(result.current).toEqual(NO_RUNTIME_HEALTH_ISSUES);
  });

  // Comparing the fields one by one by name once meant a new one never arrived.
  it.each([
    { captureRecovery: "retrying" },
    { pictureBlack: true },
    { linkBaud: 500000 },
    { workerStopped: true },
  ] satisfies Partial<RuntimeHealth>[])("takes a push that changes only %o", async (change) => {
    const { result } = renderHook(() => useRuntimeHealth((health) => health));
    await settle();
    act(() => bridge.push?.({ ...NO_RUNTIME_HEALTH_ISSUES, ...change }));
    expect(result.current).toEqual({ ...NO_RUNTIME_HEALTH_ISSUES, ...change });
  });

  it("does not draw again for a push that changes nothing", async () => {
    let renders = 0;
    renderHook(() => {
      renders += 1;
      return useRuntimeHealth((health) => health);
    });
    await settle();
    const before = renders;
    act(() => bridge.push?.({ ...NO_RUNTIME_HEALTH_ISSUES }));
    expect(renders).toBe(before);
  });
});

describe("mapRuntimeHealth", () => {
  it("reads a recovery this build does not know, and anything unreadable, as nothing to say", () => {
    expect(mapRuntimeHealth({ captureRecovery: "someday", linkBaud: "115200", linkMaxFps: Number.NaN, pictureBlack: "yes" })).toEqual(
      NO_RUNTIME_HEALTH_ISSUES,
    );
    expect(mapRuntimeHealth(undefined)).toEqual(NO_RUNTIME_HEALTH_ISSUES);
  });
});
