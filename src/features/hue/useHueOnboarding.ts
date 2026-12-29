import { useCallback, useEffect, useRef } from "react";

import { HUE_RUNTIME_STATES } from "@/shared/contracts/hue";

import type { UseHueOnboardingResult } from "./model/onboardingTypes";
import { refreshHueHealth } from "./state/hueHealthStore";
import { useHueAreaChannels } from "./state/useHueAreaChannels";
import { useHueAreaReadiness } from "./state/useHueAreaReadiness";
import { useHueBridgeVerdict } from "./state/useHueBridgeVerdict";
import { useHueLightNames } from "./state/useHueLightNames";
import { useHueOnboardingCore } from "./state/useHueOnboardingCore";
import { useHueRuntimeStatus } from "./state/useHueRuntimeStatus";

export type {
  HueAreaGroup,
  HueAreaReadiness,
  HueAreaRow,
  UseHueOnboardingResult,
} from "./model/onboardingTypes";

export function useHueOnboarding(): UseHueOnboardingResult {
  const core = useHueOnboardingCore();
  const { state } = core;

  const channels = useHueAreaChannels(
    core.selectedBridge,
    state.credentials,
    state.selectedAreaId,
    core.publishStatus,
  );

  const names = useHueLightNames(core.selectedBridge, state.credentials, channels.areaChannels);

  const runtime = useHueRuntimeStatus();

  // The channel list read while lighting was on is our own placements; once the
  // runtime is idle again, read the bridge's. See docs/architecture/hue.md.
  const { refreshChannels } = channels;
  const runtimeState = runtime.runtimeStatus?.state ?? null;
  const previousRuntimeStateRef = useRef(runtimeState);
  useEffect(() => {
    const previous = previousRuntimeStateRef.current;
    previousRuntimeStateRef.current = runtimeState;
    if (runtimeState !== HUE_RUNTIME_STATES.IDLE || previous === null) return;
    if (previous === HUE_RUNTIME_STATES.IDLE) return;
    void refreshChannels();
  }, [runtimeState, refreshChannels]);

  // The list read while the bridge was away says so until it is read again.
  const wasUnreachable = useRef(state.bridgeUnreachable);
  useEffect(() => {
    if (wasUnreachable.current && !state.bridgeUnreachable) void refreshChannels();
    wasUnreachable.current = state.bridgeUnreachable;
  }, [state.bridgeUnreachable, refreshChannels]);

  // "Validate again" is where a user goes after changing the area in the Hue
  // app, so it re-reads the channel positions along with the readiness.
  const { revalidateArea: revalidateReadiness } = core;
  const { reloadLightNames } = names;
  const revalidateArea = useCallback(async () => {
    void refreshChannels();
    reloadLightNames();
    await revalidateReadiness();
  }, [refreshChannels, reloadLightNames, revalidateReadiness]);

  useHueAreaReadiness({
    bridge: core.selectedBridge,
    credentials: state.credentials,
    areaId: state.selectedAreaId,
    isValidatingCredential: state.isValidatingCredential,
    isLoadingAreas: state.isLoadingAreas,
    onResult: core.applyBackgroundReadiness,
  });
  useHueBridgeVerdict(core.applyBridgeVerdict);

  return {
    bridges: state.bridges,
    selectedBridgeId: state.selectedBridgeId,
    selectedBridge: core.selectedBridge,
    manualIp: state.manualIp,
    manualIpError: state.manualIpError,
    credentialState: state.credentialState,
    bridgeUnreachable: state.bridgeUnreachable,
    credentials: state.credentials,
    areaGroups: state.areaGroups,
    areasRead: state.areasRead,
    selectedAreaId: state.selectedAreaId,
    selectedArea: core.selectedArea,
    canStartHue: core.canStartHue,
    isReadinessStale: core.isReadinessStale,
    isDiscovering: state.isDiscovering,
    isPairing: state.isPairing,
    isLoadingAreas: state.isLoadingAreas,
    isCheckingReadiness: state.isCheckingReadiness,
    isValidatingCredential: state.isValidatingCredential,
    status: state.status,
    runtimeStatus: runtime.runtimeStatus,
    runtimeStatusReadFailure: runtime.runtimeStatusReadFailure,
    areaChannels: channels.areaChannels,
    channelsAreaId: channels.channelsAreaId,
    isLoadingChannels: channels.isLoadingChannels,
    channelsStatus: channels.channelsStatus,
    channelsFromBridge: channels.channelsFromBridge,
    refreshChannels: channels.refreshChannels,
    discover: core.discover,
    selectBridge: core.selectBridge,
    forgetBridge: core.forgetBridge,
    setManualIp: core.setManualIp,
    submitManualIp: core.submitManualIp,
    recheckBridge: core.recheckBridge,
    pair: core.pair,
    refreshAreas: core.refreshAreas,
    takeAreaAnswer: core.takeAreaAnswer,
    selectArea: core.selectArea,
    revalidateArea,
    refreshRuntimeStatus: refreshHueHealth,
    lightNames: names.lightNames,
    identifyLights: names.identifyLights,
  };
}
