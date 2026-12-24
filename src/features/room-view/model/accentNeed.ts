import { resolveDeskStyle, resolveFurnitureType, resolveFurnitureVariant, type RoomMapConfig, STRUCTURE_KINDS } from "@/shared/contracts/roomMap";
import { resolveRoomStructures } from "@/shared/contracts/roomStructureResolver";

/** Whether the room has anything whose model is in the accents' own chunk (`ui/scene/accents.ts`). */
export function needsAccents(config: RoomMapConfig): boolean {
  return (
    config.tvAnchor?.screenStyle !== undefined ||
    config.furniture.some((f) => resolveDeskStyle(f) !== null) ||
    config.furniture.some((f) => resolveFurnitureType(f.type) === "other" && resolveFurnitureVariant(f) !== undefined) ||
    resolveRoomStructures(config).some((s) => s.kind === STRUCTURE_KINDS.PICTURE || (s.kind === STRUCTURE_KINDS.WINDOW && s.curtains !== undefined))
  );
}
