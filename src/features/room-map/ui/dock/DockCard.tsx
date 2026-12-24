import { lazy, type ReactNode, Suspense } from "react";

import type { LampFamily } from "@/features/room-view/model/lampFamily";
import type {
  DecorLightFixture,
  FurniturePlacement,
  HueChannelPlacement,
  HueZone,
  ImageLayer,
  RoomMapConfig,
  TvAnchorPlacement,
  UsbStripPlacement,
} from "@/shared/contracts/roomMap";

import type { InspectorTarget } from "../../model/resolveInspectorTarget";
import type { UsbStripConnectionStatus } from "../../state/useUsbStripStatus";
import { DecorLightCard } from "../objects/DecorLightCard";
import { FurnitureCard } from "../objects/FurnitureCard";
import { HueChannelCard } from "../objects/HueChannelCard";
import { HueZoneCard } from "../objects/HueZoneCard";
import { TvCard } from "../objects/TvCard";
import { UsbStripCard } from "../objects/UsbStripCard";
import type { Blink, BlinkTarget } from "../view/hueBlink";
import type { CardRender } from "./card";
import { type GroupSelection, GroupCard } from "./GroupCard";

// Few rooms have an image, and the room map's chunk has no room for what few open.
const ImageLayerCard = lazy(() => import("../objects/ImageLayerCard").then((m) => ({ default: m.ImageLayerCard })));

/** Everything a card can do to the map, by object id where the kind has one. */
export interface CardActions {
  onUpdateTvAnchor: (patch: Partial<TvAnchorPlacement>, held?: boolean) => void;
  onUpdateFurniture: (id: string, patch: Partial<FurniturePlacement>) => void;
  onUpdateUsbStrip: (stripId: string, patch: Partial<UsbStripPlacement>, held?: boolean) => void;
  onUpdateImageLayer: (id: string, patch: Partial<ImageLayer>) => void;
  /** A typed position, in the kind's own units: a strip by its start point, a Hue channel in the cube. */
  onMoveObject: (objectId: string, x: number, y: number) => void;
  onHueChannelHeightChange: (channelIndex: number, worldZ: number, held?: boolean) => void;
  onUpdateHueChannel: (channelIndex: number, patch: Pick<HueChannelPlacement, "facing" | "fixture">, worldZ?: number) => void;
  onUpdateDecorLight: (structureId: string, patch: { fixture: DecorLightFixture }) => void;
  /** Metres; `undefined` hangs it where its fixture hangs. */
  onDecorLightHeightChange: (structureId: string, height: number | undefined, held?: boolean) => void;
  onDriveDecorWithHue: (structureId: string, channelIndex: number) => void;
  onRename: (objectId: string, label: string) => void;
  onToggleLock: (objectId: string) => void;
  onDuplicate: (objectId: string) => void;
  onDelete: (objectId: string) => void;
  onRotate: () => void;
  onUpdateHueZone: (zoneId: string, patch: Partial<HueZone>) => void;
  /** Shows a zone dragged in the card's fields without saving it; false when no room view can. */
  onPreviewHueZone: (zoneId: string, zone: HueZone | null) => boolean;
  /** The same for a light: `channel` as its dragged fields would leave it. */
  onPreviewHueChannel: (channelIndex: number, channel: HueChannelPlacement | null) => boolean;
  /** A house light shown `rise` metres from where it stands, or put back for null. */
  onPreviewLightRise: (objectId: string, rise: number | null) => boolean;
  onRenameHueZone: (zoneId: string, name: string) => void;
  onDeleteHueZone: (zoneId: string) => void;
  onAssignChannelToZone: (channelIndex: number, zoneId: string | null) => void;
  onManageUsb?: () => void;
}

/** What the cards read the room from. */
export interface CardSource {
  /** The map with only the shown area's channels. */
  config: RoomMapConfig;
  /** The shown area's zones. */
  zones: readonly HueZone[];
  /** The shown area's channels. */
  channels: readonly HueChannelPlacement[];
  /** The bridge's own view of the area, for light counts and Blink. */
  areaChannels: readonly { channelId: number; lightCount: number; lightIds?: readonly string[] }[];
  /** Bridge ids the area reports; `null` ⇒ no clean read, so nothing is a ghost. */
  liveChannelIds: ReadonlySet<number> | null;
  /** The strip's port and whether it is the connected one. */
  stripStatus: (strip: UsbStripPlacement) => { status: UsbStripConnectionStatus; port: string | null };
  hueBridgeStatus: UsbStripConnectionStatus;
  /** Each Hue channel's fixture as the bridge names it. */
  lampFamilies: ReadonlyMap<number, LampFamily>;
  blinkOf: (target: BlinkTarget) => Blink;
  actions: CardActions;
}

export type CardTarget = Exclude<InspectorTarget, { kind: "empty" }>;

/** What the selection is, so a card remounts on a new object of the same kind — without it a
 *  field's typed text leaked from one strip to the next. See docs/architecture/room-map.md. */
export function cardKey(target: CardTarget): string {
  switch (target.kind) {
    case "hueZone":
      return `hueZone:${target.zone.id}`;
    case "tv":
      return "tv:singleton";
    case "furniture":
      return `furniture:${target.item.id}`;
    case "usb":
      return `usb:${target.strip.stripId}`;
    case "hueChannel":
      return `hueChannel:${target.channel.channelIndex}`;
    case "image":
      return `image:${target.layer.id}`;
    case "decor":
      return `decor:${target.light.id}`;
  }
}

export function cardLocked(target: CardTarget): boolean {
  switch (target.kind) {
    case "tv":
      return target.tv.locked ?? false;
    case "furniture":
      return target.item.locked ?? false;
    case "usb":
      return target.strip.locked ?? false;
    case "hueChannel":
      return target.channel.locked ?? false;
    case "image":
      return target.layer.locked ?? false;
    case "decor":
      return target.light.locked ?? false;
    case "hueZone":
      return false;
  }
}

/** The selection's card, handed to `children` to lay out. */
export function DockCard({ target, group, source, children }: { target: CardTarget; group: GroupSelection | null; source: CardSource; children: CardRender }): ReactNode {
  if (group) return <GroupCard group={group}>{children}</GroupCard>;
  const key = cardKey(target);
  switch (target.kind) {
    case "hueZone":
      return <HueZoneCard key={key} zone={target.zone} source={source}>{children}</HueZoneCard>;
    case "tv":
      return <TvCard key={key} tv={target.tv} source={source}>{children}</TvCard>;
    case "furniture":
      return <FurnitureCard key={key} item={target.item} source={source}>{children}</FurnitureCard>;
    case "usb":
      return <UsbStripCard key={key} strip={target.strip} source={source}>{children}</UsbStripCard>;
    case "hueChannel":
      return <HueChannelCard key={key} channel={target.channel} source={source}>{children}</HueChannelCard>;
    case "decor":
      return <DecorLightCard key={key} light={target.light} source={source}>{children}</DecorLightCard>;
    case "image":
      return (
        <Suspense fallback={null}>
          <ImageLayerCard key={key} layer={target.layer} source={source}>{children}</ImageLayerCard>
        </Suspense>
      );
  }
}
