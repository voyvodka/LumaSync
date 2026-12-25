import { useRef } from "react";

import type { LocalSink } from "@/features/device/localSink";
import type { HueRuntimeTarget } from "@/shared/contracts/hue";
import { LIGHT_BRAND, LIGHT_REASON, LIGHT_STATE, type LightRow } from "@/shared/contracts/lights";

import { UNSAVED_STRIP_ID, hasDevice, lightsOf, type Light, type LightFacts } from "../model/lights";
import { sameLights } from "./lights";
import { useLightRows } from "./lightsStore";

export interface ShellLightsInput {
  /** The strip or WLED device that is connected and driven. */
  localSink: LocalSink | null;
  selectedTargets: readonly HueRuntimeTarget[];
  missingTargets: readonly HueRuntimeTarget[];
}

const everyRow = (rows: readonly LightRow[] | null) => rows;

/** A strip that is connected and not saved has no row: Rust lists what is saved. It has no layout either,
 *  since its first one saves it. */
function unsavedStrip(sink: LocalSink, chosen: boolean): LightFacts {
  const usb = sink.transport === "serial";
  return {
    id: UNSAVED_STRIP_ID,
    brand: usb ? LIGHT_BRAND.LUMASYNC : LIGHT_BRAND.WLED,
    name: null,
    deviceName: usb ? (sink.product ?? null) : null,
    address: sink.id,
    on: chosen,
    state: LIGHT_STATE.BLOCKED,
    reason: LIGHT_REASON.SET_ZONE_COUNT,
    layout: null,
  };
}

/** The user's lights as the shell publishes them: Rust's rows, without a strip that has no device, which
 *  Devices alone lists, and the strip that has no row yet. */
export function useShellLights({ localSink, selectedTargets, missingTargets }: ShellLightsInput): readonly Light[] {
  const rows = useLightRows(everyRow);
  const known = (rows ?? []).filter(hasDevice);
  // While one is being saved, the strip it takes the place of still stands in the list: that one is told of.
  const unsaved =
    rows !== null && localSink !== null && !rows.some(({ brand }) => brand !== LIGHT_BRAND.HUE)
      ? [unsavedStrip(localSink, selectedTargets.includes("usb"))]
      : [];
  const next = lightsOf([...unsaved, ...known], missingTargets);
  // The same list while nothing in it changed, so a memo on it holds.
  const held = useRef(next);
  if (!sameLights(held.current, next)) held.current = next;
  return held.current;
}
