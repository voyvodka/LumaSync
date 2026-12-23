// A `Failed` runtime state the backend reported had no branch in the card
// derivation: a stream that had given up read as a Ready bridge, and a spent
// retry budget (TRANSIENT_RETRY_EXHAUSTED) as a reconnect still in progress.
// Real runtime hook, real health store, real modeApi and the real card; only
// `invoke` and the health API are fake.

import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  HUE_RUNTIME_TRIGGER_SOURCE,
  type HueRuntimeActionHint,
  type HueRuntimeState,
  type HueRuntimeStatus,
} from "@/shared/contracts/hue";
import { LIGHTING_RUNTIME_COMMANDS } from "@/shared/contracts/lightingRuntime";
import { restartHueOutput } from "@/features/mode/modeApi";
import type { HueBridgeSummary, HuePairingCredentials } from "@/features/hue/hueOnboardingApi";
import { runtimeStatusRetryDelayMs } from "@/features/hue/model/pollingCadence";
import { __resetHueHealthStoreForTests, refreshHueHealth } from "@/features/hue/state/hueHealthStore";
import {
  fakeHueHealthApi,
  publishHealth,
  resetHealth,
  setHealth,
  type HealthChange,
} from "@/features/hue/__tests__/fakeHueHealth";
import { useHueRuntimeStatus } from "@/features/hue/state/useHueRuntimeStatus";
import type { UseHueOnboardingResult } from "@/features/hue/useHueOnboarding";
import { HuePage } from "../HuePage";
import { shownByTestId } from "./hueFixture";
import { flush } from "../../__tests__/support/flushTimers";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: { load: vi.fn().mockResolvedValue({}), save: vi.fn().mockResolvedValue(undefined) },
}));

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (command: string, payload?: Record<string, unknown>) => invokeMock(command, payload),
}));

vi.mock("@/features/hue/hueHealthApi", async () => (await import("@/features/hue/__tests__/fakeHueHealth")).fakeHueHealthApi);

vi.mock("@/features/hue/ui/HueChannels", () => ({ HueChannels: () => null }));

const bridge: HueBridgeSummary = { id: "bridge-1", ip: "192.168.1.10", name: "Test Bridge" };
const credentials: HuePairingCredentials = { username: "app-user", clientKey: "AABBCCDD" };
const area = { id: "area-1", name: "Living Room", readiness: { ready: true } } as UseHueOnboardingResult["selectedArea"];

interface BackendStatus {
  state: HueRuntimeState;
  code: string;
  actionHint?: HueRuntimeActionHint;
}

const RUNNING: BackendStatus = { state: "Running", code: "HUE_STREAM_RUNNING_DTLS" };
let restartRecovers = true;
let pairMock = vi.fn();

/** What the health monitor reports the runtime as. A code outside the wire
 * union is the point of one case, hence the cast. */
function backendIs(status: BackendStatus): HealthChange {
  const result = commandResult(status);
  return { stream: { active: result.active, status: result.status as unknown as HueRuntimeStatus } };
}

/** A paired bridge with a validated area; only the runtime half is live. */
function Harness() {
  const runtime = useHueRuntimeStatus({ bridge, credentials, areaId: "area-1", onError: () => {} });
  const noop = async () => {};
  const hue: UseHueOnboardingResult = {
    bridges: [bridge],
    selectedBridgeId: bridge.id,
    selectedBridge: bridge,
    manualIp: "",
    manualIpError: null,
    credentialState: "valid",
    bridgeUnreachable: false,
    credentials,
    areaGroups: [],
    selectedAreaId: "area-1",
    selectedArea: area,
    canStartHue: true,
    isReadinessStale: false,
    isDiscovering: false,
    isPairing: false,
    isLoadingAreas: false,
    isCheckingReadiness: false,
    isValidatingCredential: false,
    status: null,
    runtimeStatus: runtime.runtimeStatus,
    runtimeStatusReadFailure: runtime.runtimeStatusReadFailure,
    runtimeTargets: runtime.runtimeTargets,
    isRuntimeMutating: runtime.isRuntimeMutating,
    areaChannels: [],
    isLoadingChannels: false,
    channelsStatus: null,
    channelsFromBridge: false,
    refreshChannels: async () => null,
    discover: noop,
    selectBridge: () => {},
    setManualIp: () => {},
    submitManualIp: noop,
    recheckBridge: noop,
    pair: pairMock,
    refreshAreas: noop,
    selectArea: () => {},
    revalidateArea: noop,
    refreshRuntimeStatus: refreshHueHealth,
    startRuntime: runtime.startRuntime,
    retryRuntimeTarget: runtime.retryRuntimeTarget,
    forgetBridge: async () => null,
    lightNames: {},
    identifyLights: async () => ({ code: "HUE_IDENTIFY_OK" as const, message: "", details: null }),
  };
  return (
    <HuePage
      isActive
      hue={hue}
      channelPlacements={[]}
      onPositionChange={async () => {}}
      persistError={false}
      zones={[]}
      onStopHue={async () => {}}
      onRestartHue={async () => (await restartHueOutput()).status.code}
      lightingOff={false}
      leftOutReason={null}
    />
  );
}

function commandResult(status: BackendStatus) {
  return {
    active: status.state === "Running",
    status: {
      state: status.state,
      code: status.code,
      message: "backend message",
      details: null,
      actionHint: status.actionHint ?? null,
      triggerSource: HUE_RUNTIME_TRIGGER_SOURCE.SYSTEM,
    },
  };
}

function expectStreamFailed(reasonKey: string) {
  expect(screen.getByTestId("hue-stream-failed")).toHaveTextContent(reasonKey);
  expect(screen.getByTestId("hue-state")).toHaveTextContent("hue:state.streamFailed");
  expect(screen.getByTestId("hue-state")).not.toHaveTextContent("hue:state.idle");
  expect(screen.getByTestId("hue-state")).not.toHaveTextContent("hue:state.streaming");
  expect(screen.getByTestId("hue-state")).not.toHaveTextContent("hue:state.reconnecting");
  expect(shownByTestId("hue-status-unavailable")).toBeNull();
}

describe("HuePage — a Failed stream the backend reported", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    invokeMock.mockReset();
    __resetHueHealthStoreForTests();
    resetHealth(backendIs(RUNNING));
    restartRecovers = true;
    pairMock = vi.fn(async () => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    invokeMock.mockImplementation(async (command: string) => {
      if (command === LIGHTING_RUNTIME_COMMANDS.RESTART_HUE_OUTPUT) {
        if (restartRecovers) setHealth(backendIs(RUNNING));
        return { status: { code: restartRecovers ? "OUTPUTS_APPLIED" : "OUTPUTS_REFUSED", message: "", details: null } };
      }
      return undefined;
    });
  });

  afterEach(() => {
    __resetHueHealthStoreForTests();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("says the stream stopped once retries run out, and Start Again brings it back", async () => {
    render(<Harness />);
    await flush(0);
    expect(screen.getByTestId("hue-state")).toHaveTextContent("hue:state.streaming");

    act(() => {
      publishHealth(backendIs({ state: "Failed", code: "TRANSIENT_RETRY_EXHAUSTED", actionHint: "retry" }));
    });
    await flush(0);
    expectStreamFailed("hue:runtime.codes.TRANSIENT_RETRY_EXHAUSTED");
    fireEvent.click(screen.getByRole("button", { name: "hue:page.codeTip" }));
    expect(screen.getByTestId("hue-fault-code")).toHaveTextContent("TRANSIENT_RETRY_EXHAUSTED");
    // Not a key problem, so no re-pair on offer.
    expect(screen.queryByRole("button", { name: "hue:runtime.actions.repair" })).toBeNull();

    fireEvent.click(screen.getByText("hue:page.startAgain"));
    await flush(0);
    expect(invokeMock).toHaveBeenCalledWith(LIGHTING_RUNTIME_COMMANDS.RESTART_HUE_OUTPUT, undefined);
    expect(screen.getByTestId("hue-state")).toHaveTextContent("hue:state.streaming");
    expect(shownByTestId("hue-stream-failed")).toBeNull();
  });

  it("names an aborted start on the first read", async () => {
    setHealth(backendIs({ state: "Failed", code: "HUE_STREAM_START_ABORTED", actionHint: "retry" }));
    render(<Harness />);
    await flush(0);
    expectStreamFailed("hue:runtime.codes.HUE_STREAM_START_ABORTED");
    expect(screen.getByText("hue:page.startAgain")).toBeInTheDocument();
  });

  it("offers a re-pair as well when the runtime says the key was refused", async () => {
    setHealth(backendIs({ state: "Failed", code: "AUTH_INVALID_CREDENTIALS", actionHint: "repair" }));
    render(<Harness />);
    await flush(0);
    expectStreamFailed("hue:runtime.codes.AUTH_INVALID_CREDENTIALS");

    fireEvent.click(screen.getByRole("button", { name: "hue:runtime.actions.repair" }));
    expect(pairMock).toHaveBeenCalledTimes(1);
    expect(screen.getByText("hue:page.startAgain")).toBeInTheDocument();
  });

  it("falls back to the generic line for a Failed code without its own text", async () => {
    setHealth(backendIs({ state: "Failed", code: "HUE_SOMETHING_NEW" }));
    render(<Harness />);
    await flush(0);
    expectStreamFailed("hue:runtime.failed.body");
  });

  // #434: a rejected read is not a runtime state. Holding a Failed status when
  // the next read rejects must say "checking", not repeat the stale failure.
  it("shows a rejected read over a held Failed as unknown, then the Failed again once a read lands", async () => {
    setHealth(backendIs({ state: "Failed", code: "TRANSIENT_RETRY_EXHAUSTED", actionHint: "retry" }));
    render(<Harness />);
    await flush(0);
    expectStreamFailed("hue:runtime.codes.TRANSIENT_RETRY_EXHAUSTED");

    // The fresh read after the card's own restart is what rejects here.
    restartRecovers = false;
    fakeHueHealthApi.getHueHealth.mockRejectedValueOnce(new Error("IPC channel closed"));
    fireEvent.click(screen.getByText("hue:page.startAgain"));
    await flush(0);
    expect(fakeHueHealthApi.getHueHealth).toHaveBeenCalledOnce();
    expect(screen.getByTestId("hue-status-unavailable")).toBeInTheDocument();
    expect(shownByTestId("hue-stream-failed")).toBeNull();

    await flush(runtimeStatusRetryDelayMs(1));
    expectStreamFailed("hue:runtime.codes.TRANSIENT_RETRY_EXHAUSTED");
  });
});
