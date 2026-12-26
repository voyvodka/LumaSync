import { type ComponentType, lazy, type ReactNode, Suspense } from "react";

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
import { FURNITURE_VARIANTS, resolveFurnitureVariant } from "@/shared/contracts/roomMap";
import type { RoomStrip } from "@/features/lights/model/stripRows";

import type { BesideDesk } from "../../model/deskEdit";
import type { InspectorTarget } from "../../model/resolveInspectorTarget";
import type { WallItem, WallItemPatch } from "../../model/wallItems";
import type { LightId } from "@/shared/contracts/lights";
import type { SetLampOnScreen } from "../../state/lampsOnScreen";
import type { LightNames } from "../../model/lightNames";
import type { LightNow, UsbStripConnectionStatus } from "../../state/useUsbStripStatus";
import { FurnitureCard } from "../objects/FurnitureCard";
import { MonitorCard } from "../objects/MonitorCard";
import { TvCard } from "../objects/TvCard";
import { UsbStripCard } from "../objects/UsbStripCard";
import type { Blink, BlinkTarget } from "../view/hueBlink";
import type { CardRender } from "./card";
import { type GroupSelection, GroupCard } from "./GroupCard";

/** `lazy`, but a module already read renders at once: `lazy` alone drops a frame to its fallback even then. */
function fetchedCard<M, P>(load: () => Promise<M>, pick: (module: M) => ComponentType<P>) {
  let read: M | null = null;
  const fetch = () => load().then((module) => (read = module));
  const card = lazy(() => {
    const at = read;
    // A thenable that answers in the same call, which is what tells `lazy` it need not suspend.
    if (at) return { then: (done: (module: { default: ComponentType<P> }) => void) => done({ default: pick(at) }) } as unknown as Promise<{ default: ComponentType<P> }>;
    return fetch().then((module) => ({ default: pick(module) }));
  });
  return { card, fetch };
}

// The room map's chunk has no room for the cards few rooms open.
const hueCards = () => import("../objects/HueCards");
const { card: HueChannelCard, fetch: fetchChannelCard } = fetchedCard(hueCards, (m) => m.HueChannelCard);
const { card: HueZoneCard, fetch: fetchZoneCard } = fetchedCard(hueCards, (m) => m.HueZoneCard);
/** For a room that has Hue lights, ahead of the first pick of one. */
export const fetchHueCards = () => Promise.all([fetchChannelCard(), fetchZoneCard()]);

const houseCards = () => import("../objects/HouseCards");
const { card: DecorLightCard, fetch: fetchLampCard } = fetchedCard(houseCards, (m) => m.DecorLightCard);
const { card: WallItemCard, fetch: fetchWallCard } = fetchedCard(houseCards, (m) => m.WallItemCard);
/** The same for one with windows, doors, pictures or lamps of its own. */
export const fetchHouseCards = () => Promise.all([fetchLampCard(), fetchWallCard()]);

const ImageLayerCard = lazy(() => import("../objects/ImageLayerCard").then((m) => ({ default: m.ImageLayerCard })));

/** Everything a card can do to the map, by object id where the kind has one. */
export interface CardActions {
  onUpdateTvAnchor: (patch: Partial<TvAnchorPlacement>, held?: boolean) => void;
  /** Has the lights go by this monitor in place of the one they follow. */
  onFollowMonitor: (id: string) => void;
  onUpdateFurniture: (id: string, patch: Partial<FurniturePlacement>, held?: boolean) => void;
  /** What holds a monitor, and the one it shares a stand with. */
  onUpdateStands: (patch: Partial<RoomMapConfig>) => void;
  /** A desk's shape or legs: an undo step for each press. */
  onUpdateDesk: (id: string, patch: Partial<FurniturePlacement>, beside?: BesideDesk) => void;
  onUpdateUsbStrip: (stripId: string, patch: Partial<UsbStripPlacement>, held?: boolean) => void;
  onUpdateImageLayer: (id: string, patch: Partial<ImageLayer>, held?: boolean) => void;
  /** A typed position, in the kind's own units: a strip by its start point, a Hue channel in the cube. */
  onMoveObject: (objectId: string, x: number, y: number, held?: boolean) => void;
  onHueChannelHeightChange: (channelIndex: number, worldZ: number, held?: boolean) => void;
  /** The way a lamp of several zones lies, in the plan's degrees: they go round its middle. */
  onTurnHueLamp: (channelIndex: number, angle: number, held?: boolean) => void;
  /** Zones that were carried off by themselves, back on the lamp drawn as `family`. */
  onBringLampTogether: (channelIndex: number, family: LampFamily) => void;
  onUpdateHueChannel: (channelIndex: number, patch: Pick<HueChannelPlacement, "facing" | "fixture" | "lying">, worldZ?: number, held?: boolean) => void;
  onUpdateDecorLight: (structureId: string, patch: { fixture: DecorLightFixture }) => void;
  /** Metres; `undefined` hangs it where its fixture hangs. */
  onDecorLightHeightChange: (structureId: string, height: number | undefined, held?: boolean) => void;
  onUpdateWallItem: (item: WallItem, patch: WallItemPatch, held?: boolean) => void;
  onDriveDecorWithHue: (structureId: string, channelIndex: number) => void;
  onRename: (objectId: string, label: string) => void;
  onToggleLock: (objectId: string) => void;
  onDuplicate: (objectId: string) => void;
  onDelete: (objectId: string) => void;
  onRotate: () => void;
  onUpdateHueZone: (zoneId: string, patch: Partial<HueZone>, held?: boolean) => void;
  /** Shows a zone dragged in the card's fields without saving it; false when no room view can. */
  onPreviewHueZone: (zoneId: string, zone: HueZone | null) => boolean;
  /** The same for a light: `channel` as its dragged fields would leave it. */
  onPreviewHueChannel: (channelIndex: number, channel: HueChannelPlacement | null) => boolean;
  /** A house light shown `rise` metres from where it stands, or put back for null. */
  onPreviewLightRise: (objectId: string, rise: number | null) => boolean;
  onRenameHueZone: (zoneId: string, name: string) => void;
  onDeleteHueZone: (zoneId: string) => void;
  onAssignChannelToZone: (channelIndex: number, zoneId: string | null) => void;
  /** Picks a point of the selected strip, `of` its last one once that is done. */
  onPickStripPoint: (stripId: string, point: number, of: number) => void;
  onManageUsb?: () => void;
  /** Opens LED Setup on a saved strip, by its own id. */
  onOpenLedSetup?: (stripId: string) => void;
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
  stripStatus: (strip: UsbStripPlacement) => LightNow;
  hueBridgeStatus: UsbStripConnectionStatus;
  /** How a light of another brand is. */
  nowOf: (id: LightId) => LightNow;
  /** The selected strip's point picked, 0 its start: the card's height is that point's. */
  stripPoint?: number | null;
  /** The room is the flat picture, where a strip has no squares to be shaped by. */
  flat?: boolean;
  /** The saved strips: a placement draws the one on its port. */
  savedStrips: readonly RoomStrip[];
  names: LightNames;
  /** Each Hue channel's fixture as the bridge names it. */
  lampFamilies: ReadonlyMap<number, LampFamily>;
  blinkOf: (target: BlinkTarget) => Blink;
  /** Where a lamp takes its colour from, set on the real screen. `null` where that is not to be had. */
  onSetOnScreen?: SetLampOnScreen | null;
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
    case "window":
    case "door":
    case "picture":
      return `${target.kind}:${target.item.id}`;
  }
}

export function cardLocked(target: CardTarget): boolean {
  switch (target.kind) {
    case "tv":
      return target.tv.locked ?? false;
    case "furniture":
    case "window":
    case "door":
    case "picture":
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
      return (
        <Suspense fallback={null}>
          <HueZoneCard key={key} zone={target.zone} source={source}>{children}</HueZoneCard>
        </Suspense>
      );
    case "tv":
      return <TvCard key={key} tv={target.tv} source={source}>{children}</TvCard>;
    case "furniture": {
      const Card = resolveFurnitureVariant(target.item) === FURNITURE_VARIANTS.MONITOR ? MonitorCard : FurnitureCard;
      return <Card key={key} item={target.item} source={source}>{children}</Card>;
    }
    case "usb":
      return <UsbStripCard key={key} strip={target.strip} source={source}>{children}</UsbStripCard>;
    case "hueChannel":
      return (
        <Suspense fallback={null}>
          <HueChannelCard key={key} channel={target.channel} source={source}>{children}</HueChannelCard>
        </Suspense>
      );
    case "decor":
      return (
        <Suspense fallback={null}>
          <DecorLightCard key={key} light={target.light} source={source}>{children}</DecorLightCard>
        </Suspense>
      );
    case "window":
    case "door":
    case "picture":
      return (
        <Suspense fallback={null}>
          <WallItemCard key={key} item={target.item} source={source}>{children}</WallItemCard>
        </Suspense>
      );
    case "image":
      return (
        <Suspense fallback={null}>
          <ImageLayerCard key={key} layer={target.layer} source={source}>{children}</ImageLayerCard>
        </Suspense>
      );
  }
}
