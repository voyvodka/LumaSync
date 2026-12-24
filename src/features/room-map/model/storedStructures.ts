import type { RoomMapConfig, RoomStructure } from "@/shared/contracts/roomMap";
import { resolveRoomStructures } from "@/shared/contracts/roomStructureResolver";

export type StructuresPatch = Pick<RoomMapConfig, "structures">;

/** One structure edited, or taken out for null, by id on the stored array and spread over the stored
 *  entry: a newer build's fields and kinds survive. Null for an id that is not of `kind`. */
export function editStructure(
  config: StructuresPatch,
  structureId: string,
  kind: RoomStructure["kind"],
  edit: (stored: RoomStructure) => RoomStructure | null,
): StructuresPatch | null {
  if (!Array.isArray(config.structures) || !resolveRoomStructures(config).some((s) => s.id === structureId && s.kind === kind)) return null;
  let done = false;
  const structures: RoomStructure[] = [];
  for (const entry of config.structures) {
    // The first of a repeated id is the one the resolver draws.
    if (done || (entry as { id?: unknown }).id !== structureId) {
      structures.push(entry);
      continue;
    }
    done = true;
    const next = edit(entry);
    if (next) structures.push(next);
  }
  return { structures };
}
