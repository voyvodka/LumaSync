/** `selectedId` crosses component boundaries as a plain string; these are the only sites that spell the prefixes out. */

export const TV_ANCHOR_OBJECT_ID = "tv";

const FURNITURE_PREFIX = "furniture-";
const USB_PREFIX = "usb-";
const HUE_PREFIX = "hue-";
const IMAGE_PREFIX = "img-";
const DECOR_PREFIX = "decor-";
const WINDOW_PREFIX = "window-";
const PICTURE_PREFIX = "picture-";
const DOOR_PREFIX = "door-";

export const furnitureObjectId = (furnitureId: string): string =>
  `${FURNITURE_PREFIX}${furnitureId}`;
export const usbStripObjectId = (stripId: string): string => `${USB_PREFIX}${stripId}`;
export const hueChannelObjectId = (channelIndex: number): string =>
  `${HUE_PREFIX}${channelIndex}`;
export const imageLayerObjectId = (layerId: string): string => `${IMAGE_PREFIX}${layerId}`;
export const decorLightObjectId = (structureId: string): string => `${DECOR_PREFIX}${structureId}`;

export const windowObjectId = (structureId: string): string => `${WINDOW_PREFIX}${structureId}`;
export const pictureObjectId = (structureId: string): string => `${PICTURE_PREFIX}${structureId}`;
export const doorObjectId = (structureId: string): string => `${DOOR_PREFIX}${structureId}`;

/** What identifies one object of each kind inside the room map config. */
interface RoomObjectKeys {
  tv: Record<never, never>;
  furniture: { furnitureId: string };
  usb: { stripId: string };
  hue: { channelIndex: number };
  image: { layerId: string };
  // A house light the room draws and LumaSync does not drive: a `LightStructure`, by its id.
  decor: { structureId: string };
  window: { structureId: string };
  picture: { structureId: string };
  door: { structureId: string };
}

export type RoomObjectKind = keyof RoomObjectKeys;

/** A parsed object id, narrowed to one kind when `K` is. */
export type RoomObjectRef<K extends RoomObjectKind = RoomObjectKind> = {
  [P in K]: { kind: P } & RoomObjectKeys[P];
}[K];

/** A malformed `hue-` suffix yields `channelIndex: NaN`, not null — rejecting it would skip branches callers currently enter. */
export function parseObjectId(objectId: string): RoomObjectRef | null {
  if (objectId === TV_ANCHOR_OBJECT_ID) return { kind: "tv" };
  if (objectId.startsWith(FURNITURE_PREFIX)) {
    return { kind: "furniture", furnitureId: objectId.slice(FURNITURE_PREFIX.length) };
  }
  if (objectId.startsWith(USB_PREFIX)) {
    return { kind: "usb", stripId: objectId.slice(USB_PREFIX.length) };
  }
  if (objectId.startsWith(HUE_PREFIX)) {
    return { kind: "hue", channelIndex: parseInt(objectId.slice(HUE_PREFIX.length), 10) };
  }
  if (objectId.startsWith(IMAGE_PREFIX)) {
    return { kind: "image", layerId: objectId.slice(IMAGE_PREFIX.length) };
  }
  if (objectId.startsWith(DECOR_PREFIX)) {
    return { kind: "decor", structureId: objectId.slice(DECOR_PREFIX.length) };
  }
  if (objectId.startsWith(WINDOW_PREFIX)) {
    return { kind: "window", structureId: objectId.slice(WINDOW_PREFIX.length) };
  }
  if (objectId.startsWith(PICTURE_PREFIX)) {
    return { kind: "picture", structureId: objectId.slice(PICTURE_PREFIX.length) };
  }
  if (objectId.startsWith(DOOR_PREFIX)) {
    return { kind: "door", structureId: objectId.slice(DOOR_PREFIX.length) };
  }
  return null;
}
