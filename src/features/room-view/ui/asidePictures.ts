import type { Aside } from "@/features/room-map/model/makeWay";
import { pictureObjectId } from "@/features/room-map/model/objectId";
import { anchorWallItem, wallFacing } from "@/features/room-map/model/roomStructures";
import type { RoomMapConfig } from "@/shared/contracts/roomMap";

import type { RoomScene } from "./roomScene";
import type { LiftedPiece } from "./scene/lift";

/** The pictures a carried window or door goes over, each shown where it would hang once that is let go. */
export function createAsidePictures(room: RoomScene, config: RoomMapConfig) {
  const lifted = new Map<string, LiftedPiece | null>();
  const place = (id: string, piece: LiftedPiece, aside: Aside) => {
    const spot = aside.get(id);
    const pick = room.pickables.find((p) => p.id === pictureObjectId(id));
    const on = spot && pick && anchorWallItem({ ...spot, width: 2 * pick.half[0] }, config);
    if (!on) {
      piece.moveTo(piece.pivot.x, piece.pivot.z);
      piece.turnTo(0);
      return;
    }
    const off = on.at + on.inward * pick.half[2];
    const [x, y] = on.alongX ? [on.centre, off] : [off, on.centre];
    piece.moveTo(x - config.dimensions.widthMeters / 2, y - config.dimensions.depthMeters / 2);
    piece.turnTo(wallFacing(on) - pick.angle);
  };
  return {
    show(aside: Aside) {
      // Lifted once: a second lift would copy its emptied spans.
      for (const id of aside.keys()) if (!lifted.has(id)) lifted.set(id, room.lift(pictureObjectId(id), false));
      for (const [id, piece] of lifted) if (piece) place(id, piece, aside);
    },
    putBack() {
      for (const piece of lifted.values()) piece?.restore();
      lifted.clear();
    },
  };
}
export type AsidePictures = ReturnType<typeof createAsidePictures>;
