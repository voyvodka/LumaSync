import { useCallback } from "react";

import type { RoomDimensions } from "@/shared/contracts/roomMap";

import { PLAN_PX_PER_METRE } from "../model/floorPlan";
import { resizeRoom, type RoomSideResize, shiftedContents } from "../model/roomResize";
import type { RoomMapDocument } from "./useRoomMapDocument";

/** The room at another size, by a number or by a wall. It moves no light in the room, so each channel goes as its own
 *  place has it go, and a cube grows round the ones it holds. */
export function useRoomSizes({ applyToRecords: apply }: Pick<RoomMapDocument, "applyToRecords">) {
  const typeSize = useCallback(
    (d: RoomDimensions, held?: boolean) =>
      apply((_cfg, base) => ({ footprint: base.footprint, ...resizeRoom(base, d, PLAN_PX_PER_METRE) }), { gesture: "room-size", continued: held, keepsLaidOut: true, fromFirstSize: true }),
    [apply],
  );
  // One write as it is let go: everything else in the room stays where it is on screen.
  const landWall = useCallback(
    (room: RoomSideResize) => {
      const { dimensions, footprint, shift } = room;
      apply((cfg) => ({ dimensions, footprint, ...shiftedContents(cfg, shift.x, shift.y, room, PLAN_PX_PER_METRE) }), { keepsLaidOut: true });
    },
    [apply],
  );
  return { typeSize, landWall };
}
