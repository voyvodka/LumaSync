import { useEffect, useRef } from "react";

import { connectionEvents, wledConnectionEvents } from "@/features/device/connectionEvents";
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
 * Pressing Connect on a strip or a WLED device is the "use it" intent; `usb` names either. Only
 * the user's own is announced: one that Rust brings back at launch or on a replug leaves the
 * outputs as they were, and one the user turned off stays off. A connect made before the restore
 * answered is held until then, wherever the user has gone since: Devices may be closed by now.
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

  useEffect(() => {
    const connected = () => {
      if (latest.current.ready) add();
      else heldRef.current = true;
    };
    const leave = [connectionEvents.subscribe(connected), wledConnectionEvents.subscribe(connected)];
    return () => leave.forEach((off) => off());
  }, [add]);

  useEffect(() => {
    if (!ready || !heldRef.current) return;
    heldRef.current = false;
    add();
  }, [ready, add]);
}
