// The lights the room's View face lists and can select: the shown area's Hue channels, the house's
// own lights while there is a Hue light to drive one with, the USB strips and the screen. Pure, so the dock and its tests read the same list.
import type { TFunction } from "i18next";

import { lampColourCss } from "@/features/room-view/model/lampColours";
import type { LampFamily } from "@/features/room-view/model/lampFamily";
import type { HueAreaChannelInfo } from "@/shared/contracts/hue";
import { type HueChannelPlacement, type HueZone, type RoomMapConfig, resolveHueFixture } from "@/shared/contracts/roomMap";

import { decorLightNames, listDecorLights } from "./decorLight";
import { hueChannelName } from "./hueChannelLabel";
import { channelStops, cubesOf } from "./hueLamps";
import { decorLightObjectId, hueChannelObjectId, TV_ANCHOR_OBJECT_ID, usbStripObjectId } from "./objectId";
import { resolveInspectorTarget } from "./resolveInspectorTarget";
import { screenName } from "./screenName";
import { getZoneColor } from "./zoneColor";

export type ViewLightKind = "hue" | "decor" | "usb" | "tv";

export interface ViewLight {
  /** The room map's object id (`hue-3`, `decor-<id>`, `usb-<id>`, `tv`). */
  id: string;
  kind: ViewLightKind;
  name: string;
  /** Hue only: the zone the channel is bound to. */
  zone: { name: string; colour: string } | null;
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
  /** Hue only: the colour its lamp glows in the 3D room, so its chip can be told from the others. */
  glow: string | null;
}

export interface ViewLightSources {
  config: RoomMapConfig;
  zones: readonly HueZone[];
  areaChannels: readonly HueAreaChannelInfo[];
  /** The channel ids the bridge reports in the area, or null before it has been read. */
  liveChannelIds: ReadonlySet<number> | null;
  families: ReadonlyMap<number, LampFamily>;
}

function hueLight(channel: HueChannelPlacement, sources: ViewLightSources, t: TFunction): ViewLight {
  const { config, zones, areaChannels, liveChannelIds, families } = sources;
  const [cube] = cubesOf(channel);
  const zoneIndex = cube ? zones.findIndex((z) => z.id === cube) : -1;
  const zone = zoneIndex >= 0 ? zones[zoneIndex] : undefined;
  const info = channel.channelId == null ? undefined : areaChannels.find((c) => c.channelId === channel.channelId);
  return {
    id: hueChannelObjectId(channel.channelIndex),
    kind: "hue",
    name: hueChannelName(channel, t),
    zone: zone ? { name: zone.name, colour: getZoneColor(zone, zoneIndex) } : null,
    family: resolveHueFixture(channel) ?? families.get(channel.channelIndex) ?? null,
    lightCount: info ? info.lightCount : null,
    lightIds: info?.lightIds ?? [],
    ghost: liveChannelIds !== null && channel.channelId != null && !liveChannelIds.has(channel.channelId),
    unread: liveChannelIds === null && channel.channelId != null,
    unmatched: channel.channelId == null,
    stripId: null,
    glow: lampColourCss(channelStops(config.hueChannels)[config.hueChannels.indexOf(channel)]?.[0] ?? 0),
  };
}

export function buildViewLights(sources: ViewLightSources, t: TFunction): ViewLight[] {
  const { config } = sources;
  const hue = [...config.hueChannels].sort((a, b) => a.channelIndex - b.channelIndex).map((c) => hueLight(c, sources, t));
  const names = decorLightNames(config, t);
  // Listed only to be driven by a Hue light: with none in the area they offer nothing.
  const decor = config.hueChannels.length === 0 ? [] : listDecorLights(config).map<ViewLight>((light) => ({
    id: decorLightObjectId(light.id),
    kind: "decor",
    name: names.get(light.id) ?? light.id,
    zone: null,
    family: light.fixture,
    lightCount: null,
    lightIds: [],
    ghost: false,
    unread: false,
    unmatched: false,
    stripId: null,
    glow: null,
  }));
  const usb = config.usbStrips.map<ViewLight>((strip) => ({
    id: usbStripObjectId(strip.stripId),
    kind: "usb",
    name: t("roomMap:objectPanel.ledLabel", { count: String(strip.ledCount) }),
    zone: null,
    family: null,
    lightCount: null,
    lightIds: [],
    ghost: false,
    unread: false,
    unmatched: false,
    stripId: strip.stripId,
    glow: null,
  }));
  const tv: ViewLight[] = config.tvAnchor
    ? [
        {
          id: TV_ANCHOR_OBJECT_ID,
          kind: "tv",
          name: screenName(config, t),
          zone: null,
          family: null,
          lightCount: null,
          lightIds: [],
          ghost: false,
          unread: false,
          unmatched: false,
          stripId: null,
          glow: null,
        },
      ]
    : [];
  return [...hue, ...decor, ...usb, ...tv];
}

/** What View shows as selected. A piece of furniture or an image chosen in Edit is not a light:
 *  View shows nothing for it, and leaves the stored selection alone for the way back. */
export function resolveViewSelection(config: RoomMapConfig, selectedId: string | null): string | null {
  const target = resolveInspectorTarget(config, selectedId, null);
  const decor = target.kind === "decor" && config.hueChannels.length > 0;
  return target.kind === "hueChannel" || decor || target.kind === "usb" || target.kind === "tv" ? selectedId : null;
}
