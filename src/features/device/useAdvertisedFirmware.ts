import { useEffect, useState } from "react";

import type { FirmwarePixelLayout, FirmwareProfile, SerialFirmwareInfo } from "@/shared/contracts/device";
import {
  firmwareProfileEvents as defaultFirmwareProfileEvents,
  type FirmwareProfileEvent,
  type FirmwareProfileEventBus,
} from "./firmwareProfileEvents";

export interface AdvertisedFirmware {
  /** `undefined` for a device that answered nothing: unknown firmware, never a guess. */
  profile: FirmwareProfile | undefined;
  pixelLayout: FirmwarePixelLayout | undefined;
}

/**
 * What the controller on `portName` last said it runs: the answer to its connect (`connected`, the row's
 * `firmware`), whoever made it, until a health check since asks again.
 */
export function useAdvertisedFirmware(
  portName: string,
  connected: { firmware: SerialFirmwareInfo | null; at: number | null },
  bus: FirmwareProfileEventBus = defaultFirmwareProfileEvents,
): AdvertisedFirmware {
  const { firmware, at } = connected;
  const [checked, setChecked] = useState<{ answer: FirmwareProfileEvent; at: number | null } | null>(null);

  useEffect(
    () =>
      bus.subscribe((answer) => {
        if (answer.portName === portName) setChecked({ answer, at });
      }),
    [bus, portName, at],
  );

  // The port too: a strip that moves to another one keeps its page.
  if (checked !== null && checked.answer.portName === portName && checked.at === at) {
    return {
      profile: checked.answer.advertisedFirmwareProfile,
      pixelLayout: checked.answer.advertisedPixelLayout,
    };
  }
  return { profile: firmware?.profile, pixelLayout: firmware?.pixelLayout };
}
