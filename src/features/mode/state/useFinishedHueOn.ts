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
  /** Its switch as it is saved, so on for a Hue as well that the session went on without. */
  hueSwitchedOn: boolean;
  hueStreaming: boolean;
  /** Its area was chosen to have it lit. */
  hueAskedFor: boolean;
  switchLights: (choice: LightChoice) => Promise<void>;
}

/**
 * Finishing Hue setup is the "I want Hue" intent, as adding a strip is for that one: the area is switched on.
 * Only the edge counts: a setup that was there at launch, or a Hue the user switched off afterwards, is left
 * as it is. Pairing again is an edge too, and switches on a
 * Hue that was off: a bridge whose key was lost stays configured, so re-pairing it crosses no other one.
 * One that is switched on and was left out for want of its key or its area gets one more try, which joins it to
 * the mode that runs. How it is does not count: Rust still says what kept it out as this is asked.
 *
 * An area that comes back is none. Opening the list on a bridge without an area clears the saved one, and
 * that must not cost the switch: it gets one more try, which does nothing while Hue is off. One the user pressed
 * "Light it" for is switched on all the same.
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
    if (cameBack && !latest.current.hueAskedFor) tryAgain();
    else bringIn(latest.current);
  }, [ready, hueConfigured]);

  useEffect(
    () =>
      hueCredentialEvents.subscribe(({ reason }) => {
        if (reason !== "paired") return;
        // A first pairing has no area yet; the edge above switches Hue on once one is chosen.
        if (wasConfigured.current === true) bringIn(latest.current);
        else pairedSince.current = true;
      }),
    [],
  );
}

function bringIn({ hueSwitchedOn, hueStreaming, switchLights }: FinishedHueInput): void {
  // A try opens a new stream, also in place of one that is up.
  if (hueStreaming) return;
  if (hueSwitchedOn) {
    tryAgain();
    return;
  }
  switchLights({ [HUE_LIGHT_ID]: true }).catch((error: unknown) => {
    console.error("[LumaSync] switching Hue on after its setup failed:", error);
  });
}

function tryAgain(): void {
  retryOneLight(HUE_LIGHT_ID).catch((error: unknown) => {
    console.error("[LumaSync] trying Hue again after its setup failed:", error);
  });
}
