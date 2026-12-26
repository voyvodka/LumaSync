import { useCallback, useEffect, useRef } from "react";

import { lightAdded } from "@/features/lights/state/lightAdded";
import { isStripRow } from "@/features/lights/model/stripRows";
import { useLightRows } from "@/features/lights/state/lightsStore";
import type { LightingOutcome } from "@/shared/contracts/lightingRuntime";
import { HUE_LIGHT_ID, LIGHT_STATE, type LightId, type LightRow } from "@/shared/contracts/lights";
import { LIGHTING_MODE_KIND } from "@/shared/contracts/mode";
import { createStore, useStoreSelector } from "@/shared/lib/store";

/** `now`: a light of another brand, which lacks nothing once it is in the list. */
type Standing = "gone" | "notYet" | "off" | "ready" | "now";

interface LitOnceReadyInput {
  lightsOff: boolean;
  turnOn: () => void;
  /** The newest choice's answer, from whichever surface: an Off in the tray is one too. */
  lastOutcome: Pick<LightingOutcome, "requestId" | "kind"> | null | undefined;
}

/** The light whose "Light it" is not answered yet. */
const pressed = createStore<LightId | null>(null);
const itself = (id: LightId | null) => id;

export function usePressedLight(): LightId | null {
  return useStoreSelector(pressed, itself);
}

/** The user wants it dark now, which is the newer word. */
export function forgetPressedLight(): void {
  pressed.set(null);
}

/** A Hue area is switched on and read by itself; one that takes longer than this is asked for again by a press. */
const HUE_READY_WITHIN_MS = 60_000;

function standingOf(id: LightId | null, rows: readonly LightRow[] | null): Standing {
  const light = rows?.find((row) => row.id === id);
  if (id === HUE_LIGHT_ID) {
    if (light?.on !== true) return "off";
    return light.state === LIGHT_STATE.READY || light.state === LIGHT_STATE.LIT ? "ready" : "notYet";
  }
  if (light === undefined) return "gone";
  if (!isStripRow(light)) return "now";
  return light.layout === null ? "notYet" : "ready";
}

/**
 * "Light it" cannot always light at once: a strip whose LEDs nobody has set up leads to LED Setup first, and a Hue area
 * has to be read by the bridge. Once the light is ready the press is answered: the lights come on, unless a mode runs
 * already, which the light joins by itself. Mounted once, by the shell.
 */
export function useLitOnceReady({ lightsOff, turnOn, lastOutcome }: LitOnceReadyInput): void {
  const wanted = usePressedLight();
  useEffect(() => {
    const stop = lightAdded.subscribe(({ id }) => pressed.set(id));
    return () => {
      stop();
      pressed.set(null);
    };
  }, []);

  const standing = useLightRows(useCallback((rows: readonly LightRow[] | null) => standingOf(wanted, rows), [wanted]));
  const latest = useRef({ lightsOff, turnOn });
  latest.current = { lightsOff, turnOn };
  const wasOff = useRef(lightsOff);
  useEffect(() => {
    if (lightsOff && !wasOff.current) forgetPressedLight();
    wasOff.current = lightsOff;
  }, [lightsOff]);
  // An Off over lights that are off changes nothing but this.
  const answered = lastOutcome?.requestId ?? null;
  const isOff = lastOutcome?.kind === LIGHTING_MODE_KIND.OFF;
  const before = useRef(answered);
  useEffect(() => {
    if (answered === before.current) return;
    before.current = answered;
    if (isOff) forgetPressedLight();
  }, [answered, isOff]);
  useEffect(() => {
    if (wanted !== HUE_LIGHT_ID) return;
    const timer = setTimeout(() => pressed.set(null), HUE_READY_WITHIN_MS);
    return () => clearTimeout(timer);
  }, [wanted]);
  // Of the strips only one that lacked it: one that was given another controller has its layout.
  const lacked = useRef<LightId | null>(null);
  useEffect(() => {
    if (wanted === null) {
      lacked.current = null;
      return;
    }
    if (standing === "off") {
      // Its switch goes on with its area. Off once more, it was turned off by hand.
      if (lacked.current === wanted) forgetPressedLight();
      return;
    }
    if (standing === "notYet") {
      lacked.current = wanted;
      return;
    }
    const isDue = standing === "now" || (standing === "ready" && (wanted === HUE_LIGHT_ID || lacked.current === wanted));
    if (isDue && latest.current.lightsOff) latest.current.turnOn();
    lacked.current = null;
    pressed.set(null);
  }, [wanted, standing]);
}
