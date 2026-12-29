// The things of a room by the ids they are called by, which say nothing of ports, addresses or the bridge's own ids.
import { brandOf, withLooks } from "@/features/room-map/model/brandLamps";
import { lightsOnShow } from "@/features/room-map/model/hueChannelScope";
import { inLamps, segmentOf } from "@/features/room-map/model/hueLamps";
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
import type { LightId } from "@/shared/contracts/lights";
import type { HueFixture } from "@/shared/contracts/roomMap";
import { isWallStructure, resolveRoomStructures } from "@/shared/contracts/roomStructureResolver";
import type { LedStrip } from "@/shared/contracts/strips";

import { ID_MAX } from "./limits";

/** What a record of a room is found by. */
export type LampChannel = Pick<HueChannelPlacement, "channelIndex" | "channelId" | "lightKey" | "entertainmentAreaId">;

/** A Hue lamp there is: as the bridge has it, or else as the open room knows it. */
export interface LampFact {
  light: string;
  /** Its first zone of colour, by which it goes where it has no name. */
  channel: LampChannel;
  /** All of them, first to last along it: one for a plain lamp. */
  zones: readonly LampChannel[];
  /** Where the bridge has each of them, in its own cube; null while only the room says that there is such a lamp. */
  places: readonly { x: number; y: number; z: number | null }[] | null;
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
  /** What each light of another brand is, as the lists show it. */
  looks?: ReadonlyMap<LightId, HueFixture>;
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

/** A lamp by its key, which is the bridge's own: said as a hash of it. One of several zones goes by the first's, whichever
 *  of them is asked for. */
export function lampId(channel: LampChannel): string {
  const { entertainmentAreaId, lightKey, channelId, channelIndex } = channel;
  const segment = segmentOf(channel);
  return `lamp-${shortHash(segment ? `${segment.lamp}:0` : `${entertainmentAreaId ?? ""}|${lightKey || `#${channelId ?? `i${channelIndex}`}`}`)}`;
}

/** The lamps that `channels` are of, each where its first one comes, with `about` saying what it is. */
export function lampsOf<C extends LampChannel>(channels: readonly C[], about: (own: readonly C[]) => Pick<LampFact, "name" | "family" | "places">): LampFact[] {
  const lamps = new Map<unknown, C[]>();
  for (const channel of channels) {
    const own = segmentOf(channel)?.lamp ?? channel;
    lamps.set(own, [...(lamps.get(own) ?? []), channel]);
  }
  return [...lamps.values()].map((own) => {
    const all = [...own].sort((a, b) => (segmentOf(a)?.at ?? 0) - (segmentOf(b)?.at ?? 0));
    const zones = all.map(({ channelIndex, channelId, lightKey, entertainmentAreaId }): LampChannel => ({ channelIndex, channelId, entertainmentAreaId, ...(lightKey !== undefined && { lightKey }) }));
    return { light: lampId(zones[0]!), channel: zones[0]!, zones, ...about(all) };
  });
}

/** The lamp a light of the room is. */
const lampFactOf = (light: HueChannelPlacement, { lamps }: LightFacts): LampFact | undefined =>
  (light.lightKey ? lamps.find(({ zones }) => zones.some((zone) => zone.lightKey === light.lightKey)) : undefined) ??
  (light.channelId == null ? undefined : lamps.find(({ zones }) => zones.some((zone) => zone.channelId === light.channelId && (!zone.lightKey || !light.lightKey))));

/** How high the bridge has the zone that a record is of; null where it says nothing. */
export function bridgeHeightOf(light: HueChannelPlacement, { lamps }: LightFacts): number | null {
  if (!light.lightKey) return null;
  const lamp = lamps.find(({ zones }) => zones.some((zone) => zone.lightKey === light.lightKey));
  return lamp?.places?.[lamp.zones.findIndex((zone) => zone.lightKey === light.lightKey)]?.z ?? null;
}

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

/** Everything that can be called, in the order it is stored, each id once, and a lamp of several zones as one. A strip
 *  that is only drawn is of no light and is left out, and so are the floor plans and the Hue zones. */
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
    ...lightsOnShow(inLamps(withLooks(config, (light) => facts.looks?.get(light) ?? null)).hueChannels, facts.areaId, facts.bridgeConfigured).map((item): Thing => {
      const own = brandOf(item);
      if (own) return { sort: "lamp", id: `lamp-${shortHash(own.lightId ?? own.structureId)}`, item, fact: undefined };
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
