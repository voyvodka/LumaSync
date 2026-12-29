import { hueUnavailableReason } from "@/features/hue/model/hueAvailability";
import type { HueProbeVerdict } from "@/features/hue/state/useHueBridgeReachability";
import { canLight, isStripOnItsWay, noneIsOn, type Light } from "@/features/lights/model/lights";

/** Whether a lighting mode has somewhere to send frames. `checking` is a paired
 * bridge whose first probe has not answered yet, or a strip whose port is still
 * opening: it must neither enable the modes nor be called "no output", since the
 * "no output" copy asks the user for a light that is already there. `off` is the user's own word: there are
 * lights, and each is switched off. */
export type OutputAvailability = "ready" | "checking" | "none" | "off";

export interface OutputAvailabilityInput {
  lights: readonly Pick<Light, "kind" | "on" | "tone" | "unfinished">[];
  localOutputConnected: boolean;
  hueConfigured: boolean;
  hueReachable: boolean;
  hueProbeVerdict: HueProbeVerdict | null;
  /** The shell boot has settled. Before it, `hueConfigured: false` means the
   * saved pairing has not been read yet, not that there is none. */
  bootstrapDone: boolean;
}

export function outputAvailability({
  lights,
  localOutputConnected,
  hueConfigured,
  hueReachable,
  hueProbeVerdict,
  bootstrapDone,
}: OutputAvailabilityInput): OutputAvailability {
  if (noneIsOn(lights)) return "off";
  if (localOutputConnected) return "ready";
  // One of another brand has no port and no session here: its own row says whether it takes light.
  if (lights.some((light) => light.kind === "brand" && light.on && canLight(light))) return "ready";
  if (!bootstrapDone) return "checking";
  // A bridge that answers lights nothing while its light is off.
  const hueIsOff = lights.some(({ kind, on }) => kind === "hue" && !on);
  const reason = hueUnavailableReason(hueConfigured && !hueIsOff, hueReachable, hueProbeVerdict);
  if (reason === null) return "ready";
  return reason === "checking" || isStripOnItsWay(lights) ? "checking" : "none";
}
