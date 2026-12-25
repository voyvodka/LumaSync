import { useEffect, useRef } from "react";

import { hueCredentialEvents } from "@/features/hue/hueCredentialEvents";
import { retryOneLight } from "@/features/lights/state/lightCommands";
import type { LightChoice } from "@/features/lights/state/useLightSwitches";
import { HUE_LIGHT_ID } from "@/shared/contracts/lights";

export interface FinishedHueInput {
  /** The launch has read what is saved, so a Hue that is set up now was so before. */
  ready: boolean;
  /** A bridge is paired and an entertainment area chosen. */
  hueConfigured: boolean;
  /** Its switch. */
  hueIsOn: boolean;
  switchLights: (choice: LightChoice) => Promise<void>;
}

/**
 * Finishing Hue setup is the "I want Hue" intent, as connecting a strip is for that one
 * (`useConnectedStripOn`): the area is switched on. Only the edge counts: a setup that was there at launch, or
 * a Hue the user switched off afterwards, is left as it is. Pairing again is an edge too, and switches on a
 * Hue that was off: a bridge whose key was lost stays configured, so re-pairing it crosses no other one.
 *
 * An area that comes back is none. Opening the list on a bridge without an area clears the saved one, and
 * that must not cost the switch: it gets one more try, which does nothing while Hue is off.
 */
export function useFinishedHueOn(input: FinishedHueInput): void {
  const { ready, hueConfigured } = input;
  const latest = useRef(input);
  latest.current = input;
  // Null until `ready`: the first value seen then is the launch's, not an edge.
  const wasConfigured = useRef<boolean | null>(null);
  const pairedSince = useRef(false);
  const hadAnArea = useRef(false);

  useEffect(() => {
    if (!ready) return;
    const was = wasConfigured.current;
    wasConfigured.current = hueConfigured;
    const cameBack = hadAnArea.current && !pairedSince.current;
    if (hueConfigured) {
      hadAnArea.current = true;
      pairedSince.current = false;
    }
    if (was !== false || !hueConfigured) return;
    if (cameBack) tryAgain();
    else switchOn(latest.current);
  }, [ready, hueConfigured]);

  useEffect(
    () =>
      hueCredentialEvents.subscribe(({ reason }) => {
        if (reason !== "paired") return;
        // A first pairing has no area yet; the edge above switches Hue on once one is chosen.
        if (wasConfigured.current === true) switchOn(latest.current);
        else pairedSince.current = true;
      }),
    [],
  );
}

function switchOn({ hueIsOn, switchLights }: FinishedHueInput): void {
  if (hueIsOn) return;
  switchLights({ [HUE_LIGHT_ID]: true }).catch((error: unknown) => {
    console.error("[LumaSync] switching Hue on after its setup failed:", error);
  });
}

function tryAgain(): void {
  retryOneLight(HUE_LIGHT_ID).catch((error: unknown) => {
    console.error("[LumaSync] trying Hue again on its area failed:", error);
  });
}
