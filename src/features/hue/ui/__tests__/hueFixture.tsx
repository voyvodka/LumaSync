import { render, screen } from "@testing-library/react";

import type { HueRuntimeState, HueRuntimeWireStatusCode } from "@/shared/contracts/hue";
import type { HueBridgeSummary } from "@/features/hue/hueOnboardingApi";
import type { HueOnboardingStatus, HueRuntimeStatusView } from "@/features/hue/model/onboardingStatusCodes";
import type { UseHueOnboardingResult } from "@/features/hue/useHueOnboarding";

import { HuePage, type HuePageProps } from "../HuePage";

export const bridge: HueBridgeSummary = { id: "bridge-1", ip: "192.168.1.10", name: "Test Bridge" };

export const area = {
  id: "area-1",
  name: "Living Room",
  channelCount: 3,
  lightCount: 3,
  readiness: { ready: true },
} as UseHueOnboardingResult["selectedArea"];

export function runtime(
  state: HueRuntimeState,
  code: HueRuntimeWireStatusCode,
  extra: Partial<HueRuntimeStatusView> = {},
): HueRuntimeStatusView {
  return { state, code, message: "backend message", details: null, triggerSource: "system", ...extra };
}

export function onboarding(code: HueOnboardingStatus["code"]): HueOnboardingStatus {
  return { code, message: "English message from Rust", details: null };
}

/** A paired bridge, an area chosen, nothing running: the Ready state. */
export function hueState(overrides: Partial<UseHueOnboardingResult> = {}): UseHueOnboardingResult {
  const noop = async () => {};
  return {
    bridges: [bridge],
    selectedBridgeId: bridge.id,
    selectedBridge: bridge,
    manualIp: "",
    manualIpError: null,
    credentialState: "valid",
    bridgeUnreachable: false,
    credentials: { username: "app-user", clientKey: "AABBCCDD" },
    areaGroups: [],
    areasRead: true,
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
    runtimeStatus: null,
    runtimeStatusReadFailure: null,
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
    pair: noop,
    refreshAreas: noop,
    takeAreaAnswer: () => {},
    selectArea: () => {},
    revalidateArea: noop,
    refreshRuntimeStatus: async () => {},
    forgetBridge: async () => null,
    lightNames: {},
    identifyLights: async () => ({ code: "HUE_IDENTIFY_OK" as const, message: "", details: null }),
    ...overrides,
  };
}

export const noBridge = { selectedBridgeId: null, selectedBridge: null, bridges: [], credentials: null };

export const renderPage = (hue: UseHueOnboardingResult, props: Partial<HuePageProps> = {}) => render(pageOf(hue, props));

export function pageOf(hue: UseHueOnboardingResult, props: Partial<HuePageProps> = {}) {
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
      {...props}
    />
  );
}

/** The element with this test id as a person meets it: `null` while it only lingers for its exit
 *  (a closing Reveal is `aria-hidden` until its motion ends). */
export function shownByTestId(testId: string): HTMLElement | null {
  const element = screen.queryByTestId(testId);
  return element && !element.closest('[aria-hidden="true"]') ? element : null;
}
