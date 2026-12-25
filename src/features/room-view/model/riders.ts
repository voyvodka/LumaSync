import { furnitureObjectId, TV_ANCHOR_OBJECT_ID } from "@/features/room-map/model/objectId";
import type { RoomMapConfig } from "@/shared/contracts/roomMap";

import { classifyFurniture, type FurnitureModel, monitorOnDesk } from "./furnitureModel";

/** What stands on one of `carried` or under it and so goes where it goes, by object id: a desk's monitor, its
 *  speakers and its computer. A locked one is not put down with its desk, so it does not leave with it either; a
 *  locked desk goes nowhere and takes nothing. */
export function ridersOf(config: RoomMapConfig, carried: Pick<ReadonlySet<string>, "has">, models: ReadonlyMap<string, FurnitureModel> = classifyFurniture(config)): string[] {
  const { tvAnchor: tv, furniture } = config;
  const still = new Set([...furniture.filter((f) => f.locked).map((f) => furnitureObjectId(f.id)), ...(tv?.locked ? [TV_ANCHOR_OBJECT_ID] : [])]);
  const rides = (id: string, on: string | null) => on !== null && carried.has(on) && !still.has(on) && !still.has(id) && !carried.has(id);
  const desk = monitorOnDesk(config, models)?.desk;
  return [
    ...(desk && rides(TV_ANCHOR_OBJECT_ID, furnitureObjectId(desk.id)) ? [TV_ANCHOR_OBJECT_ID] : []),
    ...furniture.flatMap((f) => {
      const [id, model] = [furnitureObjectId(f.id), models.get(f.id)];
      const on = model && "base" in model ? (model.on ?? (model.kind === "computer" ? model.under : null)) : null;
      return rides(id, on) ? [id] : [];
    }),
  ];
}
