import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HUE_ONBOARDING_TRANSPORT_CODES } from "../../model/onboardingStatusCodes";
import { runtimeStatusRetryDelayMs } from "../../model/pollingCadence";
import { __resetHueHealthStoreForTests, refreshHueHealth } from "../hueHealthStore";
import { useHueRuntimeStatus } from "../useHueRuntimeStatus";
import {
  fakeHueHealthApi,
  publishHealth,
  resetHealth,
  runtimeStatus,
  setHealth,
} from "../../__tests__/fakeHueHealth";
import { flush } from "../../__tests__/support/flushTimers";

vi.mock("../../hueHealthApi", async () => (await import("../../__tests__/fakeHueHealth")).fakeHueHealthApi);

const running = { stream: { active: true, status: runtimeStatus("Running") } };

const mount = () => renderHook(() => useHueRuntimeStatus());

describe("useHueRuntimeStatus", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    __resetHueHealthStoreForTests();
    resetHealth();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    __resetHueHealthStoreForTests();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  // Regression: the Devices-tab loop went silent in Idle, so a stream started
  // from Lights, the tray or a keybind left the bridge card on "Ready" while
  // the status bar said STREAMING. Rust now publishes every runtime change,
  // whichever surface made it.
  it("follows a stream another surface started, without polling for it", async () => {
    const { result } = mount();
    await flush();
    expect(result.current.runtimeStatus?.state).toBe("Idle");

    act(() => {
      publishHealth(running);
    });
    await flush(60_000);

    expect(result.current.runtimeStatus?.state).toBe("Running");
    expect(fakeHueHealthApi.getHueHealth).not.toHaveBeenCalled();
  });

  it("reads afresh on request, so the card never paints the state a restart left", async () => {
    const { result } = mount();
    await flush();
    setHealth(running);

    await act(async () => {
      await refreshHueHealth();
    });

    expect(fakeHueHealthApi.getHueHealth).toHaveBeenCalledOnce();
    expect(result.current.runtimeStatus?.state).toBe("Running");
  });

  it("holds a rejected read beside the last reported status instead of minting a Failed state", async () => {
    setHealth(running);
    const { result } = mount();
    await flush();

    fakeHueHealthApi.getHueHealth.mockRejectedValueOnce(new Error("IPC channel closed"));
    await act(async () => {
      await refreshHueHealth();
    });

    expect(result.current.runtimeStatus?.state).toBe("Running");
    expect(result.current.runtimeStatusReadFailure).toEqual({
      code: HUE_ONBOARDING_TRANSPORT_CODES.STREAM_STATUS_UNAVAILABLE,
      message: expect.any(String),
      details: "IPC channel closed",
    });

    // Retried on the backoff until a read lands.
    await flush(runtimeStatusRetryDelayMs(1));
    expect(result.current.runtimeStatusReadFailure).toBeNull();
  });
});
