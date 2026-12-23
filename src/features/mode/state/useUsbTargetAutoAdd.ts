import { useEffect, useRef } from "react";

import { connectionEvents } from "@/features/device/connectionEvents";
import type { HueRuntimeTarget } from "@/shared/contracts/hue";
import { normalizeOutputTargets } from "@/shared/contracts/mode";

export interface UsbTargetAutoAddInput {
  /** The launch restore has answered, so `selectedOutputTargets` is the saved selection. */
  ready: boolean;
  selectedOutputTargets: HueRuntimeTarget[];
  /** A saved output choice, as if the user made it. */
  onSelectTargets: (targets: HueRuntimeTarget[]) => Promise<void>;
}

/**
 * Pressing Connect on a strip is the "I want USB output" intent, as connecting a WLED device is. Only
 * the user's own: a strip that a launch or a replug brings back leaves the outputs as they were, and
 * one the user turned off stays off. A connect made before the restore answered is held until then.
 */
export function useUsbTargetAutoAdd({ ready, selectedOutputTargets, onSelectTargets }: UsbTargetAutoAddInput): void {
  const latest = useRef({ ready, selectedOutputTargets, onSelectTargets });
  latest.current = { ready, selectedOutputTargets, onSelectTargets };
  const heldRef = useRef(false);

  const add = useRef(() => {
    const { selectedOutputTargets: selected, onSelectTargets: select } = latest.current;
    if (selected.includes("usb")) return;
    void select(normalizeOutputTargets([...selected, "usb"])).catch((error) => {
      console.error("[LumaSync] Adding the strip to the outputs after its connect failed:", error);
    });
  }).current;

  useEffect(
    () =>
      connectionEvents.subscribe((event) => {
        if (!event.connected || event.userInitiated !== true) return;
        if (latest.current.ready) add();
        else heldRef.current = true;
      }),
    [add],
  );

  useEffect(() => {
    if (!ready || !heldRef.current) return;
    heldRef.current = false;
    add();
  }, [ready, add]);
}
