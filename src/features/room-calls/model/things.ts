// The things of a room by the ids they are called by, which say nothing of ports, addresses or the bridge's own ids.
import { lightsOnShow } from "@/features/room-map/model/hueChannelScope";
import type { HueAreaRead } from "@/features/room-map/model/hueLightNumbers";
import { shortHash } from "@/features/room-map/model/roomVersion";
import type { LampFamily } from "@/features/room-view/model/lampFamily";
import { placementStrip } from "@/features/strips/model/placementStrip";
import {
  type BeamStructure,
  type ColumnStructure,
  type FurniturePlacement,
  type HueChannelPlacement,
  type LightStructure,
  type RoomMapConfig,
  STRUCTURE_KINDS,
  type TvAnchorPlacement,
  type UsbStripPlacement,
  type WallStructure,
} from "@/shared/contracts/roomMap";
import { isWallStructure, resolveRoomStructures } from "@/shared/contracts/roomStructureResolver";
import type { LedStrip } from "@/shared/contracts/strips";

import { ID_MAX } from "./limits";

/** A Hue lamp there is: as the bridge has it, or else as the open room knows it. */
export interface LampFact {
  light: string;
  channel: Pick<HueChannelPlacement, "channelIndex" | "channelId" | "lightKey" | "entertainmentAreaId">;
  name: string | null;
  /** What the bridge says it is; null while it has not said. */
  family: LampFamily | null;
}

/** What of the lights a room is read with. */
export interface LightFacts {
  areaId: string | null;
  bridgeConfigured: boolean;
  /** The area as the bridge last said it, by which the rooms are numbered; null before it ever did. */
  read: HueAreaRead | null;
  lamps: readonly LampFact[];
  strips: readonly LedStrip[];
}

const named = (prefix: string, stored: string): string => {
  const id = `${prefix}-${stored}`;
  return id.length <= ID_MAX ? id : `${prefix}-${shortHash(stored)}`;
};

export const pieceId = (stored: string) => named("p", stored);
const structureId = (stored: string) => named("o", stored);
const houseId = (stored: string) => named("l", stored);
const stripId = (stored: string) => named("s", stored);
export const SCREEN_ID = "screen";

/** A lamp by its key, which is the bridge's own: said as a hash of it. */
export const lampId = ({ entertainmentAreaId, lightKey, channelId, channelIndex }: LampFact["channel"]): string =>
  `lamp-${shortHash(`${entertainmentAreaId ?? ""}|${lightKey || `#${channelId ?? `i${channelIndex}`}`}`)}`;

/** The lamp a room's record is of. */
const lampFactOf = (channel: HueChannelPlacement, { lamps }: LightFacts): LampFact | undefined =>
  (channel.lightKey ? lamps.find((lamp) => lamp.channel.lightKey === channel.lightKey) : undefined) ??
  (channel.channelId == null ? undefined : lamps.find((lamp) => lamp.channel.channelId === channel.channelId && (!lamp.channel.lightKey || !channel.lightKey)));

export type Thing =
  | { sort: "piece"; id: string; item: FurniturePlacement }
  | { sort: "opening"; id: string; item: WallStructure }
  | { sort: "build"; id: string; item: ColumnStructure | BeamStructure }
  | { sort: "screen"; id: string; item: TvAnchorPlacement }
  | { sort: "house"; id: string; item: LightStructure }
  | { sort: "lamp"; id: string; item: HueChannelPlacement; fact: LampFact | undefined }
  | { sort: "strip"; id: string; item: UsbStripPlacement; light: string };

export type ThingOf<S extends Thing["sort"]> = Extract<Thing, { sort: S }>;

const readable = (item: FurniturePlacement) => typeof item.id === "string" && [item.x, item.y, item.width, item.height].every(Number.isFinite);

/** Everything that can be called, in the order it is stored, each id once. A strip that is only drawn is of no light and
 *  is left out, and so are the floor plans and the Hue zones. */
export function thingsIn(config: RoomMapConfig, facts: LightFacts): Thing[] {
  const structures = resolveRoomStructures(config).map((item): Thing => {
    if (isWallStructure(item)) return { sort: "opening", id: structureId(item.id), item };
    if (item.kind === STRUCTURE_KINDS.LIGHT) return { sort: "house", id: houseId(item.id), item };
    return { sort: "build", id: structureId(item.id), item };
  });
  const all: Thing[] = [
    ...structures,
    ...config.furniture.filter(readable).map((item): Thing => ({ sort: "piece", id: pieceId(item.id), item })),
    ...(config.tvAnchor ? [{ sort: "screen" as const, id: SCREEN_ID, item: config.tvAnchor }] : []),
    ...lightsOnShow(config.hueChannels, facts.areaId, facts.bridgeConfigured).map((item): Thing => {
      const fact = lampFactOf(item, facts);
      return { sort: "lamp", id: fact?.light ?? lampId(item), item, fact };
    }),
    ...config.usbStrips.flatMap((item): Thing[] => {
      const light = placementStrip(item, facts.strips)?.id;
      return light === undefined ? [] : [{ sort: "strip", id: stripId(item.stripId), item, light }];
    }),
  ];
  const seen = new Set<string>();
  return all.filter(({ id }) => !seen.has(id) && seen.add(id));
}

export const isLocked = ({ item }: Thing): boolean => item.locked === true;
