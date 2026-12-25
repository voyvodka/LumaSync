import { useState } from "react";

import { getPreference, setPreference, usePreference } from "@/features/persistence/preferences";
import type { LightingSmoothingPreset } from "@/shared/contracts/lighting";

import { useRunsForApp } from "./lightingControl";

/**
 * How fast Ambilight follows the screen: the saved setting, which every light of the user's runs at. An
 * app's has its own, `running`, which no setting says.
 */
export function useRunningResponse(running: LightingSmoothingPreset | undefined): LightingSmoothingPreset {
  const forApp = useRunsForApp();
  const saved = usePreference("lightingIntensityPreset");
  return forApp ? (running ?? saved) : saved;
}

/** The same to be set. Under an app's light Rust keeps the choice out of the file and gives it to the run. */
export function useResponse(running: LightingSmoothingPreset | undefined): {
  response: LightingSmoothingPreset;
  choose: (next: LightingSmoothingPreset) => void;
} {
  const forApp = useRunsForApp();
  const runs = useRunningResponse(running);
  // Under an app's light a press shows at once, until the run says what it runs at. The user's own light needs
  // none of it: the setting itself moves with the press, and back where it could not be saved.
  const [pressed, setPressed] = useState<LightingSmoothingPreset | null>(null);
  const [seen, setSeen] = useState({ forApp, runs });
  if (seen.forApp !== forApp || seen.runs !== runs) {
    setSeen({ forApp, runs });
    setPressed(null);
  }
  return {
    response: (forApp ? pressed : null) ?? runs,
    choose: (next) => {
      if (forApp) setPressed(next);
      void setPreference("lightingIntensityPreset", next).then(() => {
        if (getPreference("lightingIntensityPreset") !== next) setPressed(null);
      });
    },
  };
}
