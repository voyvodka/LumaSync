import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  HUE_RUNTIME_TRIGGER_SOURCE,
  type HueRuntimeStatus,
} from "@/shared/contracts/hue";
import { __resetHueHealthStoreForTests } from "../state/hueHealthStore";
import { fakeHueHealthApi, resetHealth } from "./fakeHueHealth";
import type * as hueOnboardingApiModule from "../hueOnboardingApi";

const shellLoadMock = vi.fn();
const shellSaveMock = vi.fn();
const listAreasMock = vi.fn<typeof hueOnboardingApiModule.listHueEntertainmentAreas>();
const validateCredentialsMock = vi.fn<typeof hueOnboardingApiModule.validateHueCredentials>();

vi.mock("../hueHealthApi", async () => (await import("./fakeHueHealth")).fakeHueHealthApi);

function runtimeStatusFixture() {
  return {
    state: "Reconnecting",
    code: "TRANSIENT_RETRY_SCHEDULED",
    message: "Retry scheduled",
    details: null,
    triggerSource: HUE_RUNTIME_TRIGGER_SOURCE.MODE_CONTROL,
    remainingAttempts: 2,
    nextAttemptMs: 1200,
  };
}

describe("useHueOnboarding runtime wiring", () => {
  let useHueOnboardingHook: () => Record<string, unknown>;

  beforeEach(async () => {
    shellLoadMock.mockReset();
    shellSaveMock.mockReset();
    listAreasMock.mockReset();
    validateCredentialsMock.mockReset();
    // The hook reads status through the shared store, which outlives a test.
    __resetHueHealthStoreForTests();
    resetHealth({ stream: { active: true, status: runtimeStatusFixture() as HueRuntimeStatus } });

    shellLoadMock.mockResolvedValue({});
    shellSaveMock.mockResolvedValue(undefined);
    listAreasMock.mockResolvedValue({
      status: { code: "HUE_AREA_LIST_OK", message: "ok", details: null },
      areas: [
        {
          id: "area-1",
          name: "Living Room",
          roomName: "Salon",
          kind: "screen", channelCount: 3,
          lightCount: 3,
          activeStreamer: false,
        },
      ],
    });
    validateCredentialsMock.mockResolvedValue({
      valid: true,
      status: { code: "HUE_CREDENTIAL_VALID", message: "valid", details: null },
    });

    const hookModule = await import("../useHueOnboarding");
    useHueOnboardingHook = hookModule.useHueOnboarding as unknown as () => Record<string, unknown>;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function mountProbe() {
    return renderHook(() => useHueOnboardingHook());
  }

  // The Devices tab used to poll the runtime every 10 s while streaming. The
  // health monitor publishes it instead; the tab only declares that it wants
  // the area's readiness while it is mounted.
  it("reads the runtime status the monitor publishes and declares its interest, without a poll", async () => {
    const { result, unmount } = mountProbe();

    await waitFor(() => {
      expect((result.current.runtimeStatus as { code?: string } | null)?.code).toBe(
        "TRANSIENT_RETRY_SCHEDULED",
      );
    });
    expect(fakeHueHealthApi.getHueHealth).not.toHaveBeenCalled();
    expect(fakeHueHealthApi.watchHueHealth).toHaveBeenLastCalledWith({
      visible: true,
      areaReadiness: true,
    });

    unmount();
    expect(fakeHueHealthApi.watchHueHealth).toHaveBeenLastCalledWith({
      visible: false,
      areaReadiness: false,
    });
  });
});
