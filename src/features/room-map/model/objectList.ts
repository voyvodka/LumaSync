import type { TFunction } from "i18next";
import type { RoomMapConfig } from "@/shared/contracts/roomMap";

import { decorLightNames, listDecorLights } from "./decorLight";
import { furnitureName } from "./furnitureName";
import {
  decorLightObjectId,
  furnitureObjectId,
  hueChannelObjectId,
  imageLayerObjectId,
  TV_ANCHOR_OBJECT_ID,
  usbStripObjectId,
  type RoomObjectKind,
} from "./objectId";
import { hueChannelName } from "./hueChannelLabel";
import { cubesOf } from "./hueLamps";
import { numberedNames } from "./numberedNames";
import { screenName } from "./screenName";
import { wallItemNames, wallItemObjectId, wallItems } from "./wallItems";

export interface ObjectRowEntry {
  id: string;
  type: RoomObjectKind;
  label: string;
  locked?: boolean;
  zoneId?: string | null;
}

/** Each piece's name by its id, told apart by number; the followed screen counts as the first of the monitors. */
export function pieceNames(config: RoomMapConfig, t: TFunction): Map<string, string> {
  const named = [...(config.tvAnchor ? [{ id: TV_ANCHOR_OBJECT_ID, name: screenName(config, t) }] : []), ...config.furniture.map((f) => ({ id: f.id, name: furnitureName(f, t) }))];
  return numberedNames(named, ({ name }) => name);
}

export function buildObjectList(
  config: RoomMapConfig,
  t: TFunction,
): ObjectRowEntry[] {
  const rows: ObjectRowEntry[] = [];
  for (const layer of config.imageLayers) {
    rows.push({
      id: imageLayerObjectId(layer.id),
      type: "image",
      label: layer.label,
      locked: layer.locked,
    });
  }
  if (config.tvAnchor) {
    rows.push({
      id: TV_ANCHOR_OBJECT_ID,
      type: "tv",
      label: screenName(config, t),
      locked: config.tvAnchor.locked,
    });
  }
  const furnitureNames = pieceNames(config, t);
  for (const f of config.furniture) {
    rows.push({
      id: furnitureObjectId(f.id),
      type: "furniture",
      label: furnitureNames.get(f.id)!,
      locked: f.locked,
    });
  }
  for (const s of config.usbStrips) {
    rows.push({
      id: usbStripObjectId(s.stripId),
      type: "usb",
      label: t("roomMap:objectPanel.ledLabel", { count: String(s.ledCount) }),
      locked: s.locked,
    });
  }
  const decorNames = decorLightNames(config, t);
  for (const light of listDecorLights(config)) {
    rows.push({
      id: decorLightObjectId(light.id),
      type: "decor",
      label: decorNames.get(light.id)!,
      locked: light.locked,
    });
  }
  const wallNames = wallItemNames(config, t);
  for (const item of wallItems(config)) rows.push({ id: wallItemObjectId(item), type: item.kind, label: wallNames.get(item.id)!, locked: item.locked });
  for (const ch of config.hueChannels) {
    rows.push({
      id: hueChannelObjectId(ch.channelIndex),
      type: "hue",
      label: hueChannelName(ch, t),
      locked: ch.locked ?? undefined,
      zoneId: cubesOf(ch)[0],
    });
  }
  return rows;
}
