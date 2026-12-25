import { furnitureObjectId, TV_ANCHOR_OBJECT_ID, usbStripObjectId } from "@/features/room-map/model/objectId";
import { deskLaidAlong } from "@/features/room-map/model/stripAround";
import type { RoomMapConfig } from "@/shared/contracts/roomMap";

import { classifyFurniture, type FurnitureModel, monitorOnDesk } from "./furnitureModel";

/** What stands on one of `carried`, under it or along it and so goes where it goes, by object id: a desk's monitor, its
 *  speakers, its computer and a strip laid along its edge. A locked one is not put down with its desk, so it does not leave with it either; a
 *  locked desk goes nowhere and takes nothing. */
export function ridersOf(config: RoomMapConfig, carried: Pick<ReadonlySet<string>, "has">, models: ReadonlyMap<string, FurnitureModel> = classifyFurniture(config)): string[] {
  const { tvAnchor: tv, furniture, usbStrips } = config;
  const still = new Set([...furniture.filter((f) => f.locked).map((f) => furnitureObjectId(f.id)), ...usbStrips.filter((s) => s.locked).map((s) => usbStripObjectId(s.stripId)), ...(tv?.locked ? [TV_ANCHOR_OBJECT_ID] : [])]);
  const rides = (id: string, on: string | null) => on !== null && carried.has(on) && !still.has(on) && !still.has(id) && !carried.has(id);
  const desk = monitorOnDesk(config, models)?.desk;
  return [
    ...(desk && rides(TV_ANCHOR_OBJECT_ID, furnitureObjectId(desk.id)) ? [TV_ANCHOR_OBJECT_ID] : []),
    ...furniture.flatMap((f) => {
      const [id, model] = [furnitureObjectId(f.id), models.get(f.id)];
      const on = model && "base" in model ? (model.on ?? (model.kind === "computer" ? model.under : null)) : null;
      return rides(id, on) ? [id] : [];
    }),
    ...usbStrips.flatMap((strip) => {
      const [id, along] = [usbStripObjectId(strip.stripId), deskLaidAlong(strip, config, models)];
      return rides(id, along && furnitureObjectId(along.id)) ? [id] : [];
    }),
  ];
}
