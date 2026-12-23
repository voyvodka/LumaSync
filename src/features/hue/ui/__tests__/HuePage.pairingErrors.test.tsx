// A pairing refusal the bridge names — busy, rate-limited, bad devicetype —
// through the real onboarding hook and the real bridge card, with only the
// invoke bridge faked. None of them means the stored credentials expired.

import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useHueOnboardingCore } from "@/features/hue/state/useHueOnboardingCore";
import type { UseHueOnboardingResult } from "@/features/hue/useHueOnboarding";
import { __resetHueHealthStoreForTests } from "@/features/hue/state/hueHealthStore";
import { HuePage } from "../HuePage";
import type * as hueOnboardingApiModule from "@/features/hue/hueOnboardingApi";
import type { HuePairBridgeStatusCode } from "@/shared/contracts/hue";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: {
    load: vi.fn().mockResolvedValue({}),
    save: vi.fn().mockResolvedValue(undefined),
  },
}));

const pairBridgeMock = vi.fn<typeof hueOnboardingApiModule.pairHueBridge>();
vi.mock("@/features/hue/hueOnboardingApi", () => ({
  checkHueStreamReadiness: vi.fn<typeof hueOnboardingApiModule.checkHueStreamReadiness>(),
  discoverHueBridges: vi.fn<typeof hueOnboardingApiModule.discoverHueBridges>().mockResolvedValue({
    status: { code: "HUE_DISCOVERY_OK", message: "ok", details: null },
    bridges: [{ id: "bridge-1", ip: "192.168.1.20", name: "Test Bridge" }],
  }),
  listHueEntertainmentAreas: vi.fn<typeof hueOnboardingApiModule.listHueEntertainmentAreas>(),
  migrateHueCredentials: vi.fn<typeof hueOnboardingApiModule.migrateHueCredentials>(),
  pairHueBridge: (...args: Parameters<typeof pairBridgeMock>) => pairBridgeMock(...args),
  validateHueCredentials: vi.fn<typeof hueOnboardingApiModule.validateHueCredentials>(),
  verifyHueBridgeIp: vi.fn<typeof hueOnboardingApiModule.verifyHueBridgeIp>(),
}));

// Stubbed so nothing here can reach the Tauri transport.
vi.mock("@/features/mode/modeApi", () => ({}));
vi.mock("@/features/hue/ui/HueChannels", () => ({ HueChannels: () => null }));

let hook: ReturnType<typeof useHueOnboardingCore>;

/** The card reads runtime and channels too; with no stream they are at rest. */
function Harness() {
  hook = useHueOnboardingCore();
  const { state } = hook;
  const hue: UseHueOnboardingResult = {
    ...state,
    selectedBridge: hook.selectedBridge,
    selectedArea: hook.selectedArea,
    canStartHue: hook.canStartHue,
    isReadinessStale: hook.isReadinessStale,
    runtimeStatus: null,
    runtimeStatusReadFailure: null,
    runtimeTargets: [],
    isRuntimeMutating: false,
    areaChannels: [],
    isLoadingChannels: false,
    channelsStatus: null,
    channelsFromBridge: false,
    refreshChannels: async () => null,
    discover: hook.discover,
    selectBridge: hook.selectBridge,
    setManualIp: hook.setManualIp,
    submitManualIp: hook.submitManualIp,
    recheckBridge: hook.recheckBridge,
    pair: hook.pair,
    refreshAreas: hook.refreshAreas,
    selectArea: hook.selectArea,
    revalidateArea: hook.revalidateArea,
    refreshRuntimeStatus: async () => {},
    startRuntime: async () => {},
    retryRuntimeTarget: async () => {},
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
      onRestartHue={async () => "OUTPUTS_APPLIED"}
      lightingOff={false}
      leftOutReason={null}
    />
  );
}

async function pairAndGetRefused(code: HuePairBridgeStatusCode) {
  pairBridgeMock.mockResolvedValue({
    status: { code, message: "English message from Rust", details: null },
    credentials: null,
  });
  render(<Harness />);
  await act(async () => {
    await hook.discover();
  });
  await act(async () => {
    await hook.pair("bridge-1");
  });
}

function expectNoCredentialFault() {
  expect(screen.queryByText("hue:credential.repairHint")).toBeNull();
  expect(screen.queryByText("hue:state.authError")).toBeNull();
}

describe("HuePage — named pairing refusals", () => {
  beforeEach(() => {
    pairBridgeMock.mockReset();
    __resetHueHealthStoreForTests();
  });

  it("tells the user to wait when the bridge is busy", async () => {
    await pairAndGetRefused("HUE_PAIRING_BRIDGE_BUSY");

    const notice = screen.getByTestId("hue-pairing-deferred");
    expect(notice).toHaveTextContent("hue:pairing.errors.BRIDGE_BUSY.description");
    expect(screen.getByTestId("hue-state")).toHaveTextContent("hue:state.pairingDeferred");
    expect(screen.getByRole("button", { name: "hue:pair.tryAgain" })).toBeInTheDocument();
    expectNoCredentialFault();
  });

  it("tells the user to wait a minute when pairing is rate-limited", async () => {
    await pairAndGetRefused("HUE_PAIRING_RATE_LIMITED");

    expect(screen.getByTestId("hue-pairing-deferred")).toHaveTextContent(
      "hue:pairing.errors.RATE_LIMITED.description",
    );
    expectNoCredentialFault();
  });

  it("explains a rejected devicetype as a failed pairing, not expired credentials", async () => {
    await pairAndGetRefused("HUE_PAIRING_DEVICETYPE_INVALID");

    expect(screen.getByTestId("hue-pairing-failed-reason")).toHaveTextContent(
      "hue:pairing.errors.DEVICETYPE_INVALID.description",
    );
    expect(screen.getByTestId("hue-state")).toHaveTextContent("hue:state.pairingFailed");
    expectNoCredentialFault();
  });

  it("asks to pair, never calls a key expired, when there is no key yet (H-5)", async () => {
    // `pair_hue_bridge` never emits this (there is no key yet to reject); the
    // cast keeps the card-state branch covered without typing it as wire.
    await pairAndGetRefused("HUE_CREDENTIAL_INVALID" as HuePairBridgeStatusCode);

    expect(screen.getByTestId("hue-pair-prompt")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "hue:page.pair" })).toBeInTheDocument();
    expect(screen.queryByTestId("hue-pairing-deferred")).toBeNull();
    expectNoCredentialFault();
  });
});
