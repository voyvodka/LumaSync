import { useEffect, useState } from "react";

import { needsLeds } from "@/features/lights/model/lightState";
import type { Light } from "@/features/lights/model/lights";
import { lightAdded } from "@/features/lights/state/lightAdded";
import type { LightId } from "@/shared/contracts/lights";

export interface LedSetupPromptInput {
  lights: readonly Pick<Light, "id" | "brand" | "reason">[];
  /** LED Setup is on view: the step is being taken. */
  onLedSetup: boolean;
}

/**
 * The strip the user added this session, while setting up its LEDs is still the next step, or `null`. It feeds a
 * notice and never moves the user: the first connect used to jump straight to LED Setup, past the chip type and
 * colour order the user had not set yet.
 *
 * Only what the user adds counts: a strip that comes back at a launch would point there on every one.
 */
export function useLedSetupPrompt({ lights, onLedSetup }: LedSetupPromptInput): LightId | null {
  const [prompted, setPrompted] = useState<LightId | null>(null);
  useEffect(() => lightAdded.subscribe(({ id }) => setPrompted(id)), []);

  // Opening LED Setup is the step taken; the prompt does not come back after it.
  useEffect(() => {
    if (onLedSetup) setPrompted(null);
  }, [onLedSetup]);

  if (onLedSetup || !lights.some((light) => light.id === prompted && needsLeds(light))) return null;
  return prompted;
}
