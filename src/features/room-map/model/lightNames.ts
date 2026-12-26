// What the room's lights are called on screen, in either face.
import type { TFunction } from "i18next";

import type { HueChannelPlacement, UsbStripPlacement } from "@/shared/contracts/roomMap";

import { hueChannelName } from "./hueChannelLabel";

export interface LightNames {
  lamp: (channel: Pick<HueChannelPlacement, "channelIndex" | "channelId" | "label">) => string;
  strip: (strip: Pick<UsbStripPlacement, "portName" | "ledCount">) => string;
  /** The light a strip is drawn for, by name; null for a drawing of none. */
  lightOf: (strip: Pick<UsbStripPlacement, "portName">) => string | null;
}

/** `lamps`: the bridge's names by channel index. `strips`: the saved lights' by port. */
export function lightNames(lamps: ReadonlyMap<number, string>, strips: ReadonlyMap<string, string>, t: TFunction): LightNames {
  const lightOf: LightNames["lightOf"] = ({ portName }) => (portName && strips.get(portName)) || null;
  return {
    lamp: (channel) => channel.label || lamps.get(channel.channelIndex) || hueChannelName(channel, t),
    strip: (strip) => lightOf(strip) ?? t("roomMap:objectPanel.ledLabel", { count: String(strip.ledCount) }),
    lightOf,
  };
}
