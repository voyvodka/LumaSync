// The fixtures whose drawing is in the looks' own chunk (`ui/scene/lookRoom.ts`), and what each stands in for without it.
import { type HueChannelPlacement, resolveHueFixture, type RoomMapConfig } from "@/shared/contracts/roomMap";

import { type DeviceLook, isDevice } from "./deviceLooks";
import type { LampFamily } from "./lampFamily";

/** The nearest fixture there is of each, for a chunk that could not be read. */
export const NEAREST = {
  hexPanels: "wall",
  squarePanels: "wall",
  trianglePanels: "wall",
  lightLines: "lightstrip",
  neonRope: "lightstrip",
  glowColumn: "tableLamp",
  ceilingPanel: "ceiling",
  wallWasher: "playBar",
} as const satisfies Partial<Record<LampFamily, LampFamily>>;

export type LampLook = keyof typeof NEAREST;

export const isLook = (family: LampFamily): family is LampLook => family in NEAREST;

/** Whether it stands by the looks' rules in the room, a device among them. */
export const hasOwnModel = (family: LampFamily): family is LampLook | DeviceLook => isLook(family) || isDevice(family);

export const nearestTo = (family: LampFamily): LampFamily => (isLook(family) ? NEAREST[family] : isDevice(family) ? "go" : family);

const familyIn = (channel: HueChannelPlacement, families: ReadonlyMap<number, LampFamily>): LampFamily => resolveHueFixture(channel) ?? families.get(channel.channelIndex) ?? "bulb";

/** Whether a lamp of the room is drawn from that chunk. */
export const needsLooks = (config: RoomMapConfig, families: ReadonlyMap<number, LampFamily>): boolean =>
  config.hueChannels.some((channel) => hasOwnModel(familyIn(channel, families)));

/** The same for a device, whose shapes come on top of that. */
export const needsDevices = (config: RoomMapConfig, families: ReadonlyMap<number, LampFamily>): boolean =>
  config.hueChannels.some((channel) => isDevice(familyIn(channel, families)));
