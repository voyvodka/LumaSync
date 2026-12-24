import { useEffect, useState } from "react";

import type { FirmwarePixelLayout, FirmwareProfile } from "@/shared/contracts/device";
import {
  firmwareProfileEvents as defaultFirmwareProfileEvents,
  type FirmwareProfileEvent,
  type FirmwareProfileEventBus,
} from "./firmwareProfileEvents";
import { serialEntry } from "./model/localOutputs";
import { useLocalOutputs } from "./state/localOutputsStore";

export interface AdvertisedFirmware {
  /** `undefined` for a device that answered nothing: unknown firmware, never a guess. */
  profile: FirmwareProfile | undefined;
  pixelLayout: FirmwarePixelLayout | undefined;
}

/**
 * What the controller on `portName` last said it runs: the answer to its connect, whoever made it, as
 * the registry holds it, until a health check since asks again.
 */
export function useAdvertisedFirmware(
  portName: string,
  bus: FirmwareProfileEventBus = defaultFirmwareProfileEvents,
): AdvertisedFirmware {
  const entry = useLocalOutputs(({ snapshot }) => serialEntry(snapshot, portName));
  const connectedAt = entry?.updatedAtUnixMs ?? null;
  const [checked, setChecked] = useState<{ answer: FirmwareProfileEvent; connectedAt: number | null } | null>(null);

  useEffect(
    () =>
      bus.subscribe((answer) => {
        if (answer.portName === portName) setChecked({ answer, connectedAt });
      }),
    [bus, portName, connectedAt],
  );

  // The port too: a strip that moves to another one keeps its page.
  if (checked !== null && checked.answer.portName === portName && checked.connectedAt === connectedAt) {
    return {
      profile: checked.answer.advertisedFirmwareProfile,
      pixelLayout: checked.answer.advertisedPixelLayout,
    };
  }
  return { profile: entry?.firmware?.profile, pixelLayout: entry?.firmware?.pixelLayout };
}
