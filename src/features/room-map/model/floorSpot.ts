import { type FurniturePlacement, resolveRoomFootprint, type RoomMapConfig, STRUCTURE_KINDS, type TvAnchorPlacement } from "@/shared/contracts/roomMap";
import { resolveRoomStructures } from "@/shared/contracts/roomStructureResolver";

import { cutsOf, overlaps, shiftInside } from "./insideWalls";
import { freeSpotFor, roomBoxOf } from "./pieceGeometry";
import { boxAround, type Box } from "./roomGroups";

const OFF_COLUMN = 0.05;
/** Closer than this, one piece hides the other. */
const SAME_SPOT = 0.05;
const PAST = 0.3;

/**
 * The top-left for a new `w` × `d` piece on the floor: nearest the room's middle, clear of `around` and of the
 * columns, inside the walls. In a full room it goes over what stands there, at the middle and 30 cm past every piece
 * already put at that very place, or a second one hid the first. In one too narrow for it, its middle is in the room.
 */
export function floorSpot(config: RoomMapConfig, w: number, d: number, around: readonly (FurniturePlacement | TvAnchorPlacement)[]): { x: number; y: number } {
  const room = roomBoxOf(config);
  const corners = resolveRoomFootprint(config);
  const columns = resolveRoomStructures(config).flatMap((s) => {
    if (s.kind !== STRUCTURE_KINDS.COLUMN) return [];
    const { x0, x1, y0, y1 } = boxAround({ x: s.x - s.width / 2, y: s.y - s.depth / 2, width: s.width, height: s.depth, rotation: s.rotation });
    return [{ x0: x0 - OFF_COLUMN, x1: x1 + OFF_COLUMN, y0: y0 - OFF_COLUMN, y1: y1 + OFF_COLUMN }];
  });
  const solid = [...cutsOf(corners), ...columns];
  const stands = (box: Box) => !solid.some((other) => overlaps(box, other));
  const free = freeSpotFor(w, d, room, around, stands);
  if (free) return free;

  const mayLie = (box: Box) => stands(box) && !config.furniture.some((f) => Math.abs(f.x - box.x0) < SAME_SPOT && Math.abs(f.y - box.y0) < SAME_SPOT);
  const past = (span: number, own: number, i: number) => Math.min((span - own) / 2 + i * PAST, Math.max(0, span - own));
  for (let i = 0; i <= 8; i++) {
    const [x, y] = [past(room.width, w, i), past(room.depth, d, i)];
    if (mayLie({ x0: x, x1: x + w, y0: y, y1: y + d })) return { x, y };
  }
  const over = freeSpotFor(w, d, room, [], mayLie);
  if (over) return over;
  const [x, y] = [(room.width - w) / 2, (room.depth - d) / 2];
  const by = shiftInside({ x0: x, x1: x + w, y0: y, y1: y + d }, corners) ?? shiftInside({ x0: x + w / 2, x1: x + w / 2, y0: y + d / 2, y1: y + d / 2 }, corners)!;
  return { x: x + by.x, y: y + by.y };
}
