import { useCallback, useEffect, useRef } from "react";

import { lightAdded } from "@/features/lights/state/lightAdded";
import { useLightRows } from "@/features/lights/state/lightsStore";
import type { LightingOutcome } from "@/shared/contracts/lightingRuntime";
import { HUE_LIGHT_ID, LIGHT_STATE, type LightId, type LightRow } from "@/shared/contracts/lights";
import { LIGHTING_MODE_KIND } from "@/shared/contracts/mode";
import { createStore, useStoreSelector } from "@/shared/lib/store";

/** `laidOut`: a strip with its layout, which is not new. */
type Standing = "gone" | "notYet" | "off" | "ready" | "laidOut";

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

/** A light that takes longer than this to be ready is asked for again by a press. */
const READY_WITHIN_MS = 60_000;

function standingOf(id: LightId | null, rows: readonly LightRow[] | null): Standing {
  const light = rows?.find((row) => row.id === id);
  if (light === undefined) return id === HUE_LIGHT_ID ? "off" : "gone";
  if (id !== HUE_LIGHT_ID && light.layout !== null) return "laidOut";
  if (!light.on) return "off";
  return light.state === LIGHT_STATE.READY || light.state === LIGHT_STATE.LIT ? "ready" : "notYet";
}

/**
 * "Light it" cannot always light at once: a strip has to be opened, and a Hue area read by the bridge. Once the light
 * is ready the press is answered: the lights come on, unless a mode runs already, which the light joins by itself. A
 * new strip has no layout yet and is lit in one colour. Mounted once, by the shell.
 */
export function useLitOnceReady({ lightsOff, turnOn, lastOutcome }: LitOnceReadyInput): void {
  const wanted = usePressedLight();
  useEffect(() => {
    const stop = lightAdded.subscribe(({ id, replaced }) => {
      if (!replaced) pressed.set(id);
    });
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
    if (wanted === null) return;
    const timer = setTimeout(() => pressed.set(null), READY_WITHIN_MS);
    return () => clearTimeout(timer);
  }, [wanted]);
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
    // A strip that was given another controller has its layout from the start; one that got it meanwhile was new.
    const isDue = standing === "ready" || (standing === "laidOut" && lacked.current === wanted);
    if (isDue && latest.current.lightsOff) latest.current.turnOn();
    lacked.current = null;
    pressed.set(null);
  }, [wanted, standing]);
}
