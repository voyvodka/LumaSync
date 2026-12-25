import { useRef } from "react";

import { useMissingHueArea } from "@/features/hue/state/missingHueArea";
import type { HueRuntimeTarget } from "@/shared/contracts/hue";
import type { LightRow } from "@/shared/contracts/lights";

import { hasDevice, lightsOf, type Light } from "../model/lights";
import { sameLights } from "./lights";
import { useLightRows } from "./lightsStore";

export interface ShellLightsInput {
  missingTargets: readonly HueRuntimeTarget[];
  /** A bridge is paired and an entertainment area chosen. */
  hueConfigured: boolean;
}

const everyRow = (rows: readonly LightRow[] | null) => rows;

/** The user's lights as the shell publishes them: Rust's rows, without a strip that has no device, which
 *  Devices alone lists. */
export function useShellLights({ missingTargets, hueConfigured }: ShellLightsInput): readonly Light[] {
  const rows = useLightRows(everyRow);
  const missingArea = useMissingHueArea();
  const known = (rows ?? []).filter(hasDevice);
  const next = lightsOf(known, missingTargets, missingArea, hueConfigured);
  // The same list while nothing in it changed, so a memo on it holds.
  const held = useRef(next);
  if (!sameLights(held.current, next)) held.current = next;
  return held.current;
}
