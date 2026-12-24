import { type RoomMapConfig, STRUCTURE_KINDS } from "@/shared/contracts/roomMap";
import { resolveRoomStructures } from "@/shared/contracts/roomStructureResolver";

/** Whether the room has anything whose model is in the accents' own chunk (`ui/scene/accents.ts`). */
export function needsAccents(config: RoomMapConfig): boolean {
  return (
    config.tvAnchor?.screenStyle !== undefined ||
    resolveRoomStructures(config).some((s) => s.kind === STRUCTURE_KINDS.WINDOW && s.curtains !== undefined)
  );
}
