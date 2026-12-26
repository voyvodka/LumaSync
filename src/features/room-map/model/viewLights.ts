// The lights the room's View face lists and can select: the shown area's Hue channels, the house's
// own lights while there is a Hue light to drive one with, and the USB strips. Pure, so the dock and its tests read the
// same list.
import type { TFunction } from "i18next";

import type { LampFamily } from "@/features/room-view/model/lampFamily";
import type { HueAreaChannelInfo } from "@/shared/contracts/hue";
import { type HueChannelPlacement, type HueZone, type RoomMapConfig, resolveHueFixture } from "@/shared/contracts/roomMap";
import type { LightId } from "@/shared/contracts/lights";
import { huePaintKey } from "@/shared/lib/painting";

import { backlightOf } from "./backlight";
import { brandOf } from "./brandLamps";
import { decorLightNames, listDecorLights } from "./decorLight";
import { cubesOf, segmentsOf } from "./hueLamps";
import type { LightNames } from "./lightNames";
import { decorLightObjectId, hueChannelObjectId, usbStripObjectId } from "./objectId";
import { resolveInspectorTarget } from "./resolveInspectorTarget";

/** `lamp`: one of another brand. */
export type ViewLightKind = "hue" | "lamp" | "decor" | "usb";

export interface ViewLight {
  /** The room map's object id (`hue-3`, `decor-<id>`, `usb-<id>`). */
  id: string;
  kind: ViewLightKind;
  name: string;
  /** Hue only: the name of the zone the channel is bound to. */
  zone: string | null;
  /** Hue, once the bridge has said what the fixture is — never guessed; a house light's own. */
  family: LampFamily | null;
  /** Hue only: how many lights the channel drives; null when not known. */
  lightCount: number | null;
  /** What identify blinks; empty when the channel is not matched to the bridge. */
  lightIds: readonly string[];
  /** The bridge no longer reports this channel in the area. */
  ghost: boolean;
  /** Matched to a bridge channel, whose list has not been read yet. */
  unread: boolean;
  /** Never matched to a bridge channel. */
  unmatched: boolean;
  /** USB only: the strip's own id. */
  stripId: string | null;
  /** Hue only: how many colours the lamp has at once. */
  zones: number;
  /** Hue only: what the lamp's own colour is kept under; null for a channel of no one lamp. */
  paintKey: string | null;
  /** Of another brand only: the light it is. */
  lightId?: LightId;
}

export interface ViewLightSources {
  config: RoomMapConfig;
  zones: readonly HueZone[];
  areaChannels: readonly HueAreaChannelInfo[];
  /** The channel ids the bridge reports in the area, or null before it has been read. */
  liveChannelIds: ReadonlySet<number> | null;
  families: ReadonlyMap<number, LampFamily>;
  names: LightNames;
}

function hueLight(channel: HueChannelPlacement, sources: ViewLightSources): ViewLight {
  const { config, zones, areaChannels, liveChannelIds, families, names } = sources;
  const own = brandOf(channel);
  if (own) {
    const said = { zone: null, lightCount: null, lightIds: [], ghost: false, unread: false, unmatched: false, stripId: null, zones: 1, paintKey: null };
    return { ...said, id: hueChannelObjectId(channel.channelIndex), kind: "lamp", name: names.lamp(channel), family: resolveHueFixture(channel) ?? "bulb", ...(own.lightId && { lightId: own.lightId }) };
  }
  const [cube] = cubesOf(channel);
  const info = channel.channelId == null ? undefined : areaChannels.find((c) => c.channelId === channel.channelId);
  return {
    id: hueChannelObjectId(channel.channelIndex),
    kind: "hue",
    name: names.lamp(channel),
    zone: (cube && zones.find(({ id }) => id === cube)?.name) || null,
    family: resolveHueFixture(channel) ?? families.get(channel.channelIndex) ?? null,
    lightCount: info ? info.lightCount : null,
    lightIds: info?.lightIds ?? [],
    ghost: liveChannelIds !== null && channel.channelId != null && !liveChannelIds.has(channel.channelId),
    unread: liveChannelIds === null && channel.channelId != null,
    unmatched: channel.channelId == null,
    stripId: null,
    zones: segmentsOf(channel, config).length,
    paintKey: huePaintKey(channel.lightKey ?? info?.lightKey),
  };
}

export function buildViewLights(sources: ViewLightSources, t: TFunction): ViewLight[] {
  const { config } = sources;
  const hue = [...config.hueChannels].sort((a, b) => a.channelIndex - b.channelIndex).map((c) => hueLight(c, sources));
  const houseNames = decorLightNames(config, t);
  // Listed only to be driven by a Hue light: with none in the area they offer nothing.
  const decor = config.hueChannels.length === 0 ? [] : listDecorLights(config).map<ViewLight>((light) => ({
    id: decorLightObjectId(light.id),
    kind: "decor",
    name: houseNames.get(light.id) ?? light.id,
    zone: null,
    family: light.fixture,
    lightCount: null,
    lightIds: [],
    ghost: false,
    unread: false,
    unmatched: false,
    stripId: null,
    zones: 1,
    paintKey: null,
  }));
  const usb = config.usbStrips.map<ViewLight>((strip) => ({
    id: usbStripObjectId(strip.stripId),
    kind: "usb",
    name: sources.names.strip(strip),
    zone: null,
    family: null,
    lightCount: null,
    lightIds: [],
    ghost: false,
    unread: false,
    unmatched: false,
    stripId: strip.stripId,
    zones: 1,
    paintKey: null,
  }));
  return [...hue, ...decor, ...usb];
}

/** What View shows as selected: for the screen the strip behind it. A piece of furniture, an image or a screen no strip
 *  lights is not a light: View shows nothing for it, and leaves the stored selection alone for the way back. */
export function resolveViewSelection(config: RoomMapConfig, selectedId: string | null): string | null {
  const target = resolveInspectorTarget(config, selectedId, null);
  const decor = target.kind === "decor" && config.hueChannels.length > 0;
  const behind = target.kind === "tv" ? backlightOf(config) : null;
  if (behind) return usbStripObjectId(behind.strip.stripId);
  return target.kind === "hueChannel" || decor || target.kind === "usb" ? selectedId : null;
}
