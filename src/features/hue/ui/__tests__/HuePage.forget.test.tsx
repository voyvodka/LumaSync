// Forget used to only drop the selection: nothing was saved, the keychain kept
// the pair, the stream kept running, and the next launch brought the bridge
// back. It now asks first and then runs the full forget; the card is gone
// afterwards, so the page itself says what happened and what is left to do on
// the bridge's side.

import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { HueForgetStatus } from "@/shared/contracts/hue";
import type { HueRuntimeStatusView } from "@/features/hue/model/onboardingStatusCodes";
import type { UseHueOnboardingResult } from "@/features/hue/useHueOnboarding";
import { HuePage } from "../HuePage";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@/features/hue/ui/HueChannels", () => ({ HueChannels: () => null }));

const bridge = { id: "bridge-1", ip: "192.168.1.10", name: "Test Bridge" };
const area = { id: "area-1", name: "Living Room", readiness: { ready: true } } as UseHueOnboardingResult["selectedArea"];
const idle: HueRuntimeStatusView = {
  state: "Idle",
  code: "HUE_STREAM_STOPPED",
  message: "",
  details: null,
  triggerSource: "system",
};

function hueState(overrides: Partial<UseHueOnboardingResult>): UseHueOnboardingResult {
  const noop = async () => {};
  return {
    bridges: [bridge],
    selectedBridgeId: bridge.id,
    selectedBridge: bridge,
    manualIp: "",
    manualIpError: null,
    credentialState: "valid",
    bridgeUnreachable: false,
    credentials: { username: "", clientKey: "" },
    areaGroups: [],
    areasRead: true,
    takeAreaAnswer: () => {},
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
    runtimeStatus: idle,
    runtimeStatusReadFailure: null,
    areaChannels: [],
    isLoadingChannels: false,
    channelsStatus: null,
    channelsFromBridge: false,
    refreshChannels: async () => null,
    discover: noop,
    selectBridge: () => {},
    forgetBridge: async () => null,
    setManualIp: () => {},
    submitManualIp: async () => null,
    recheckBridge: noop,
    pair: noop,
    refreshAreas: noop,
    selectArea: () => {},
    revalidateArea: noop,
    refreshRuntimeStatus: async () => {},
    lightNames: {},
    identifyLights: async () => ({ code: "HUE_IDENTIFY_OK", message: "", details: null }),
    ...overrides,
  };
}

const onForgotten = vi.fn<(result: HueForgetStatus) => void>();

function renderCategory(hue: UseHueOnboardingResult) {
  return render(
    <HuePage
      isActive
      onForgotten={onForgotten}
      hue={hue}
      channelPlacements={[]}
      onPositionChange={async () => {}}
      persistError={false}
      zones={[]}
      onStopHue={async () => {}}
      onRestartHue={async () => {}}
      lightingOff={false}
      leftOutReason={null}
    />,
  );
}

/** Forget sits behind the bridge row's "…". */
async function forget(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "hue:page.more" }));
  await user.click(screen.getByRole("button", { name: "hue:page.forgotBridge" }));
}

const forgotten = (code: HueForgetStatus["code"]): HueForgetStatus => ({ code, message: "", details: null });

describe("HuePage — Forget", () => {
  it("asks first, and forgets nothing when the answer is Cancel", async () => {
    const forgetBridge = vi.fn(async () => forgotten("HUE_FORGET_OK"));
    const selectBridge = vi.fn<UseHueOnboardingResult["selectBridge"]>();
    const user = userEvent.setup();
    renderCategory(hueState({ forgetBridge, selectBridge }));

    await forget(user);

    const dialog = screen.getByTestId("hue-forget-confirm");
    expect(dialog).toHaveTextContent("hue:page.forgetConfirm.body");
    await user.click(screen.getByRole("button", { name: "hue:page.cancel" }));

    await waitFor(() => expect(screen.queryByTestId("hue-forget-confirm")).toBeNull());
    expect(forgetBridge).not.toHaveBeenCalled();
    expect(selectBridge).not.toHaveBeenCalled();
  });

  // The page goes with the bridge, so what became of it is said on the page that takes its place.
  it.each(["HUE_FORGET_OK", "HUE_FORGET_PARTIAL"] as const)("forgets on confirmation and hands on how it went (%s)", async (code) => {
    onForgotten.mockClear();
    const forgetBridge = vi.fn(async () => forgotten(code));
    const user = userEvent.setup();
    renderCategory(hueState({ forgetBridge }));

    await forget(user);
    await user.click(screen.getByTestId("hue-forget-confirm-yes"));

    expect(forgetBridge).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(onForgotten).toHaveBeenCalledExactlyOnceWith(forgotten(code)));
    expect(screen.queryByTestId("hue-forget-result")).toBeNull();
  });

  it("stays with a failure, and says it with its code as a caption", async () => {
    onForgotten.mockClear();
    const user = userEvent.setup();
    renderCategory(hueState({ forgetBridge: async () => forgotten("HUE_FORGET_FAILED") }));

    await forget(user);
    await user.click(screen.getByTestId("hue-forget-confirm-yes"));

    const note = await screen.findByTestId("hue-forget-result");
    expect(note).toHaveTextContent("hue:page.forgetResult.failed");
    await user.click(within(note).getByRole("button", { name: "hue:page.codeTip" }));
    expect(screen.getByTestId("hue-fault-code")).toHaveTextContent("HUE_FORGET_FAILED");
    expect(onForgotten).not.toHaveBeenCalled();
  });

  it("a bridge with no key is only let go of: nothing to confirm, nothing to forget", async () => {
    const forgetBridge = vi.fn(async () => forgotten("HUE_FORGET_OK"));
    const selectBridge = vi.fn<UseHueOnboardingResult["selectBridge"]>();
    const user = userEvent.setup();
    renderCategory(
      hueState({
        forgetBridge,
        selectBridge,
        credentials: null,
        credentialState: "needs_repair",
        status: { code: "HUE_PAIRING_FAILED", message: "", details: null },
      }),
    );

    await forget(user);

    await waitFor(() => expect(selectBridge).toHaveBeenCalledWith(null));
    await waitFor(() => expect(screen.queryByTestId("hue-forget-confirm")).toBeNull());
    expect(forgetBridge).not.toHaveBeenCalled();
  });

  it("Cancel on a pairing run stays a plain deselect", async () => {
    const forgetBridge = vi.fn(async () => forgotten("HUE_FORGET_OK"));
    const selectBridge = vi.fn<UseHueOnboardingResult["selectBridge"]>();
    const user = userEvent.setup();
    renderCategory(hueState({ forgetBridge, selectBridge, credentials: null, isPairing: true }));

    await user.click(screen.getByRole("button", { name: "hue:page.cancel" }));

    expect(selectBridge).toHaveBeenCalledWith(null);
    expect(forgetBridge).not.toHaveBeenCalled();
  });
});
