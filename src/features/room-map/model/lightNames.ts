// What the room's lights are called on screen, in either face.
import type { TFunction } from "i18next";

import { placementStrip, type SavedStrip } from "@/features/strips/model/placementStrip";
import type { HueChannelPlacement, UsbStripPlacement } from "@/shared/contracts/roomMap";

import { brandOf } from "./brandLamps";
import { hueChannelName } from "./hueChannelLabel";

export interface LightNames {
  /** By its light's name where it is of another brand. */
  lamp: (channel: Pick<HueChannelPlacement, "channelIndex" | "channelId" | "label">) => string;
  strip: (strip: Pick<UsbStripPlacement, "lightId" | "portName" | "ledCount">) => string;
  /** The light a strip is drawn for, by name; null for a drawing of none. */
  lightOf: (strip: Pick<UsbStripPlacement, "lightId" | "portName">) => string | null;
}

/** A saved strip and what it is called. */
export type NamedStrip = Pick<SavedStrip, "id" | "transport"> & { name: string };

/** `lamps`: the bridge's names by channel index. */
export function lightNames(lamps: ReadonlyMap<number, string>, strips: readonly NamedStrip[], t: TFunction): LightNames {
  const lightOf: LightNames["lightOf"] = (strip) => placementStrip(strip, strips)?.name || null;
  const brandLamp = (channel: object) => {
    const own = brandOf(channel);
    return own && (strips.find(({ id }) => id === own.lightId)?.name ?? t("lights:light.other"));
  };
  return {
    lamp: (channel) => channel.label || brandLamp(channel) || lamps.get(channel.channelIndex) || hueChannelName(channel, t),
    strip: (strip) => lightOf(strip) ?? t("roomMap:objectPanel.ledLabel", { count: String(strip.ledCount) }),
    lightOf,
  };
}
