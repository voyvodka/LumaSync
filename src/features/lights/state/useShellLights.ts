import { useRef } from "react";

import type { LocalSink } from "@/features/device/localSink";
import { serialEntry } from "@/features/device/model/localOutputs";
import { serialRefusal } from "@/features/device/model/stripState";
import { useLocalOutputs } from "@/features/device/state/localOutputsStore";
import type { DevicePort } from "@/features/device/types";
import type { HueShellStatus } from "@/features/hue/state/hueShellStatus";
import { primaryStrip } from "@/features/strips/model/stripSelectors";
import { HUE_RUNTIME_STATUS, type HueRuntimeTarget } from "@/shared/contracts/hue";
import type { HueLeftOutReason } from "@/shared/contracts/lighting";
import { USB_HELD_OUT_REASON, type UsbHeldOutReason } from "@/shared/contracts/lightingRuntime";
import type { LedStrip } from "@/shared/contracts/strips";

import { UNSAVED_STRIP_ID, lightsOf, type Light } from "../model/lights";
import { sameLights } from "./lights";

export interface ShellLightsInput {
  bootstrapDone: boolean;
  /** Whether the launch has said which outputs are chosen: an empty list before that is no choice. */
  selectionKnown: boolean;
  strips: readonly LedStrip[];
  localSink: LocalSink | null;
  /** A strip or WLED device was ever added, or connected this session. */
  localKnown: boolean;
  ports: readonly DevicePort[];
  /** The LEDs of the layout the strip is lit by; `null` without one. */
  leds: number | null;
  /** What is sent to the strip does not arrive. */
  outputFailing: boolean;
  selectedTargets: readonly HueRuntimeTarget[];
  activeTargets: readonly HueRuntimeTarget[];
  missingTargets: readonly HueRuntimeTarget[];
  usbHeldOut: UsbHeldOutReason | null;
  hue: HueShellStatus;
  huePaired: boolean;
  /** The runtime's last code, which says who ended a stream. */
  hueStreamCode: string | null;
  hueWaiting: boolean;
  hueLeftOut: HueLeftOutReason | null;
}

const isOn = (strip: LedStrip, sink: LocalSink) =>
  sink.transport === "wled"
    ? strip.transport?.kind === "wled" && strip.transport.sink.ip === sink.id
    : strip.transport?.kind === "serial" && strip.transport.portName === sink.id;

/**
 * The user's lights, from everything the shell holds: one strip and one Hue area today, since one of
 * each is driven at a time. Nothing past this hook counts on that.
 */
export function useShellLights(input: ShellLightsInput): readonly Light[] {
  const { strips, localSink, ports, hue } = input;
  const settled = input.bootstrapDone && input.selectionKnown;
  const strip = (localSink && strips.find((saved) => isOn(saved, localSink))) ?? primaryStrip(strips);
  const savedPort = strip?.transport?.kind === "serial" ? strip.transport.portName : null;
  const reached = useLocalOutputs(({ snapshot }): "trying" | "failed" | "refused" | null => {
    if (snapshot === null) return null;
    // Rust opens a saved strip's port as soon as it is listed; until it has answered there is no entry.
    if (savedPort !== null) {
      const entry = serialEntry(snapshot, savedPort);
      if (serialRefusal(entry) !== null) return "refused";
      return entry === null && ports.some((port) => port.portName === savedPort && port.isSupported) ? "trying" : null;
    }
    if (snapshot.wledRestore === null) return null;
    return snapshot.wledRestore.status === null ? "trying" : "failed";
  });

  const next = lightsOf({
    strips: [
      {
        id: strip?.id ?? UNSAVED_STRIP_ID,
        name: strip?.name ?? null,
        transport: strip?.transport?.kind ?? null,
        settled,
        known: input.localKnown || (strip !== undefined && strip.transport !== null),
        sink: localSink,
        restoring: reached === "refused" ? null : reached,
        refused: reached === "refused" || input.usbHeldOut === USB_HELD_OUT_REASON.PORT_REFUSED,
        failing: input.outputFailing,
        laidOut: input.leds !== null,
        leds: input.leds,
        on: input.selectedTargets.includes("usb"),
        missing: input.missingTargets.includes("usb"),
        driven: input.activeTargets.includes("usb"),
      },
    ],
    hue: [
      {
        id: "hue",
        name: null,
        settled,
        paired: input.huePaired || hue.configured,
        configured: hue.configured,
        reachable: hue.reachable,
        verdict: hue.probeVerdict,
        on: input.selectedTargets.includes("hue"),
        missing: input.missingTargets.includes("hue"),
        streaming: hue.streaming,
        reconnecting: hue.reconnecting,
        streamFailed: hue.streamFailed,
        takenOver: input.hueStreamCode === HUE_RUNTIME_STATUS.AREA_TAKEN_OVER,
        waiting: input.hueWaiting,
        leftOut: input.hueLeftOut,
      },
    ],
  });
  // The same list while nothing in it changed, so a memo on it holds.
  const held = useRef(next);
  if (!sameLights(held.current, next)) held.current = next;
  return held.current;
}
