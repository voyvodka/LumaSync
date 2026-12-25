// A strip on a pole while it is carried. Across the floor it is lifted as built, pole and all. Over a column of
// the room, taken off one, or being raised, it is drawn anew where it would land: lifted, its tape was inside the
// column, hung in the air as wide as the one it left, or took its pole off the floor.
import { poleOutline, stripCoil, woundAt } from "@/features/room-map/model/stripWrap";
import type { RoomMapConfig, UsbStripPlacement } from "@/shared/contracts/roomMap";

import { sceneToPlan } from "../model/zoneGesture";
import type { RoomScene } from "./roomScene";
import { coilBox } from "./scene/helixTape";
import type { LiftedPiece } from "./scene/lift";

export interface WoundCarry {
  stripId: string;
  /** Shows it with its middle at (`x`, `z`) in the scene, `rise` over where it was; the piece still lifted, if any. */
  follow(lifted: LiftedPiece | null, x: number, z: number, rise: number): LiftedPiece | null;
  /** Whether it would land on a column there: no line of another piece and no box round its own pole counts then. */
  onColumn(x: number, z: number): boolean;
  /** The box round it as it would land there, not raised: how high its middle is, and half of it each way. */
  box(x: number, z: number): ReturnType<typeof coilBox>;
  drawnAnew(): boolean;
  /** As it was built. */
  putBack(): void;
}

export function carryWound(room: Pick<RoomScene, "lift" | "holdStrip">, config: RoomMapConfig, objectId: string, strip: UsbStripPlacement): WoundCarry {
  let shown: UsbStripPlacement | null = null;
  const at = (x: number, z: number, rise = 0) => woundAt(config, strip, sceneToPlan(x, z, config.dimensions), rise);
  const isRound = (next: UsbStripPlacement) => poleOutline(config, next)?.column != null;
  const [asBuilt, fromColumn] = [stripCoil(config, strip)!, isRound(strip)];
  const putBack = () => {
    if (shown) room.holdStrip(objectId, null);
    shown = null;
  };
  return {
    stripId: strip.stripId,
    follow(lifted, x, z, rise) {
      const next = at(x, z, rise);
      if (!isRound(next) && !fromColumn && rise === 0) {
        if (!shown) return lifted;
        putBack();
        return room.lift(objectId);
      }
      // The pointer moves about over one column, and nothing in the picture with it.
      if (shown && shown.startX === next.startX && shown.startY === next.startY && shown.mountHeightMeters === next.mountHeightMeters) return null;
      lifted?.restore();
      room.holdStrip(objectId, next);
      shown = next;
      return null;
    },
    onColumn: (x, z) => isRound(at(x, z)),
    box: (x, z) => coilBox(stripCoil(config, at(x, z)) ?? asBuilt),
    drawnAnew: () => shown !== null,
    putBack,
  };
}
