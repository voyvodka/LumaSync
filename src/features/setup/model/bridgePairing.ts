import { sameBridgeId } from "@/features/hue/model/bridgeIdentity";
import type { UseHueOnboardingResult } from "@/features/hue/useHueOnboarding";
import { HUE_CREDENTIAL_STATUS, HUE_STATUS, type HueBridgeSummary } from "@/shared/contracts/hue";

type Bridge = Pick<HueBridgeSummary, "id">;

export function isShown(hue: Pick<UseHueOnboardingResult, "selectedBridgeId">, bridge: Bridge): boolean {
  return hue.selectedBridgeId !== null && sameBridgeId(hue.selectedBridgeId, bridge.id);
}

export function holdsKeyOf(hue: UseHueOnboardingResult, bridge: Bridge): boolean {
  return hue.credentials !== null && hue.credentialState === HUE_CREDENTIAL_STATUS.VALID && isShown(hue, bridge);
}

/**
 * How the run stands. The key is saved and the areas are asked for before it is `paired`, or the next page opens
 * unread. `over` is whatever is left: nothing listens for the button any more.
 */
export function pairingOf(hue: UseHueOnboardingResult, bridge: Bridge): "waiting" | "paired" | "over" {
  if (hue.isPairing || hue.isLoadingAreas) return "waiting";
  const code = hue.status?.code;
  if (holdsKeyOf(hue, bridge) && (hue.areasRead || !code?.startsWith("HUE_PAIRING_"))) return "paired";
  return code === HUE_STATUS.PAIRING_OK ? "waiting" : "over";
}
