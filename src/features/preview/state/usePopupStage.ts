import { useEffect, useMemo, useRef, useState } from "react";

import { shellStore } from "@/features/persistence/shellStore";
import type { LightingRuntimeSnapshot } from "@/shared/contracts/lightingRuntime";
import type {
  AmbilightPayload,
  EffectPayload,
  LightingModeConfig,
  SolidColorPayload,
} from "@/shared/contracts/mode";

interface Remembered {
  solid?: SolidColorPayload;
  ambilight?: AmbilightPayload;
  effect?: EffectPayload;
}

/**
 * What the popup's stage shows: the running mode with every mode's last settings, as the main
 * window keeps them. The snapshot carries only what runs, so the others come from what was saved
 * and from what ran while the popup was open — the stage dimmed under Off shows the mode the power
 * button brings back, not its defaults. Each at the user's brightness, but for a scene that runs at a
 * level of its own.
 */
export function usePopupStage(snapshot: LightingRuntimeSnapshot | null): LightingModeConfig {
  const [saved, setSaved] = useState<Remembered>({});
  useEffect(() => {
    let cancelled = false;
    shellStore
      .load()
      .then((state) => {
        if (cancelled) return;
        const mode = state.lightingMode;
        setSaved({
          solid: mode?.solid ?? undefined,
          ambilight: mode?.ambilight ?? undefined,
          effect: mode?.effect ?? undefined,
        });
      })
      .catch((error: unknown) => {
        console.error("[LumaSync] ControlPopupApp reading the saved modes failed:", error);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const remembered = useRef<Remembered>({});
  const running = snapshot?.mode;
  const yours = snapshot?.brightness;
  const runsAt = running?.level ?? yours;
  return useMemo<LightingModeConfig>(() => {
    if (running?.solid) remembered.current.solid = running.solid;
    if (running?.ambilight) remembered.current.ambilight = running.ambilight;
    if (running?.effect) remembered.current.effect = running.effect;
    const shown = <T extends { brightness: number }>(kind: LightingModeConfig["kind"], payload: T | undefined) => {
      const brightness = kind === running?.kind ? runsAt : yours;
      return payload && brightness !== undefined ? { ...payload, brightness } : payload;
    };
    return {
      ...(running ?? { kind: "off" }),
      solid: shown("solid", running?.solid ?? remembered.current.solid ?? saved.solid),
      ambilight: shown("ambilight", running?.ambilight ?? remembered.current.ambilight ?? saved.ambilight),
      effect: shown("effect", running?.effect ?? remembered.current.effect ?? saved.effect),
    };
  }, [running, yours, runsAt, saved]);
}
