import type { RoomMapConfig } from "@/shared/contracts/roomMap";

/** Whether the room has anything whose model is in the accents' own chunk (`ui/scene/accents.ts`). */
export function needsAccents(config: RoomMapConfig): boolean {
  return config.tvAnchor?.screenStyle !== undefined;
}
