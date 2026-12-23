import { useEffect, type RefObject } from "react";

import type { HueRuntimeTarget } from "@/shared/contracts/hue";
import { useExpiringNotice } from "@/shared/lib/useExpiringNotice";

import { connectionEvents } from "../connectionEvents";

/** The boot-time unsupported-port toast carries more to read than an unplug's. */
const USB_UNSUPPORTED_NOTICE_MS = 6_000;

export interface RefusedPortFallbackInput {
  /** Read by the `[]`-dep connection-event subscriber, which must not re-subscribe. */
  selectedOutputTargetsRef: RefObject<HueRuntimeTarget[]>;
  hueStartConfigRef: RefObject<unknown>;
  onSelectTargets: (targets: HueRuntimeTarget[]) => Promise<void>;
}

export interface RefusedPortFallback {
  usbUnsupportedNotice: boolean;
  /** Which fallback the notice reports: Hue took over, or nothing is selected. */
  usbUnsupportedHueFallback: boolean;
}

export function useRefusedPortFallback({
  selectedOutputTargetsRef,
  hueStartConfigRef,
  onSelectTargets,
}: RefusedPortFallbackInput): RefusedPortFallback {
  const { notice: usbUnsupported, report: reportUsbUnsupported } = useExpiringNotice<{ hueFallback: boolean }>(
    USB_UNSUPPORTED_NOTICE_MS,
  );

  // Bug 10D — drop "usb" when auto-reconnect reports the port structurally
  // unavailable, or every later mode change dies silently in the Rust gate. Why
  // only those codes: ui-and-shell.md.
  useEffect(() => {
    const unsubscribe = connectionEvents.subscribe((event) => {
      if (event.connected || !event.unsupportedReason) return;
      const currentTargets = selectedOutputTargetsRef.current;
      const includedUsb = currentTargets.includes("usb");
      // Use the raw filter result. `normalizeOutputTargets([])` reverts to
      // DEFAULT_OUTPUT_TARGETS (= ["usb"]) which would silently re-add the
      // very target we are trying to drop, defeating the fallback.
      const filtered = currentTargets.filter((t) => t !== "usb") as HueRuntimeTarget[];
      // Auto-add Hue so the user is not left with zero sinks. This also has to
      // fire when a prior session already persisted `[]` — there is no USB left
      // to drop, but without Hue the silent no-output state simply repeats.
      const huePaired = hueStartConfigRef.current !== null;
      const wantsHueAutoAdd = huePaired && !filtered.includes("hue");
      // If we have nothing to do (USB not in targets and no hue auto-add
      // needed) skip without persisting / toasting.
      if (!includedUsb && !wantsHueAutoAdd) return;
      const nextTargets: HueRuntimeTarget[] = wantsHueAutoAdd ? ["hue"] : filtered;
      void onSelectTargets(nextTargets);
      // "Switched to Hue" is only true when Hue is what is left.
      reportUsbUnsupported({ hueFallback: nextTargets.includes("hue") });
    });
    return unsubscribe;
  }, [selectedOutputTargetsRef, hueStartConfigRef, onSelectTargets, reportUsbUnsupported]);

  return {
    usbUnsupportedNotice: usbUnsupported !== null,
    usbUnsupportedHueFallback: usbUnsupported?.hueFallback ?? true,
  };
}
