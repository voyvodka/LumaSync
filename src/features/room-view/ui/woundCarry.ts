// A strip on a pole while it is carried. Across the floor it is lifted as built, pole and all. Over a column of
// the room, taken off one, or being raised, it is drawn anew where it would land: lifted, its tape was inside the
// column, hung in the air as wide as the one it left, or took its pole off the floor.
import { usbStripObjectId } from "@/features/room-map/model/objectId";
import { poleOutline, stripCoil, woundAt } from "@/features/room-map/model/stripWrap";
import type { RoomMapConfig, UsbStripPlacement } from "@/shared/contracts/roomMap";

import { sceneToPlan } from "../model/zoneGesture";
import type { RoomScene } from "./roomScene";
import type { EditKit } from "./scene/editKit";
import type { LiftedPiece } from "./scene/lift";

export interface WoundCarry {
  stripId: string;
  /** Shows it as `next`; the piece still lifted, if any, which is then the caller's to put there. */
  show(lifted: LiftedPiece | null, next: UsbStripPlacement, raised: boolean): LiftedPiece | null;
  /** Shows it with its middle at (`x`, `z`) in the scene, `rise` over where it was; the piece still lifted, if any. */
  follow(lifted: LiftedPiece | null, x: number, z: number, rise: number): LiftedPiece | null;
  /** Whether it would land on a column there: no line of another piece and no box round its own pole counts then. */
  onColumn(x: number, z: number): boolean;
  /** The box round it as it would land there, not raised: how high its middle is, and half of it each way. */
  box(x: number, z: number): ReturnType<EditKit["coilBox"]>;
  drawnAnew(): boolean;
  /** As it was built. */
  putBack(): void;
}

export function carryWound(kit: EditKit, room: Pick<RoomScene, "lift" | "holdStrip">, config: RoomMapConfig, objectId: string, strip: UsbStripPlacement): WoundCarry {
  let shown: UsbStripPlacement | null = null;
  const at = (x: number, z: number, rise = 0) => woundAt(config, strip, sceneToPlan(x, z, config.dimensions), rise);
  const isRound = (next: UsbStripPlacement) => poleOutline(config, next)?.column != null;
  const [asBuilt, fromColumn] = [stripCoil(config, strip)!, isRound(strip)];
  const putBack = () => {
    if (shown) room.holdStrip(objectId, null);
    shown = null;
  };
  const show: WoundCarry["show"] = (lifted, next, raised) => {
    if (!isRound(next) && !fromColumn && !raised) {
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
  };
  return {
    stripId: strip.stripId,
    show,
    follow: (lifted, x, z, rise) => show(lifted, at(x, z, rise), rise !== 0),
    onColumn: (x, z) => isRound(at(x, z)),
    box: (x, z) => kit.coilBox(stripCoil(config, at(x, z)) ?? asBuilt),
    drawnAnew: () => shown !== null,
    putBack,
  };
}

/** The strips on poles of a group that is carried, each lifted by itself: taken with the rest as built, one off a
 *  column hung in the air as wide as that. */
export interface WoundGroup {
  ids: ReadonlySet<string>;
  /** Shows each as `strips` have it, which is as the group would land, its mark with it. */
  follow(strips: readonly UsbStripPlacement[]): void;
  putBack(): void;
}

export function carryWoundGroup(kit: EditKit, room: Pick<RoomScene, "lift" | "holdStrip" | "shiftMark">, config: RoomMapConfig, members: readonly string[]): WoundGroup | null {
  const carried = config.usbStrips.flatMap((strip) => {
    const id = usbStripObjectId(strip.stripId);
    const from = members.includes(id) ? poleOutline(config, strip) : null;
    return from ? [{ id, strip, from, wound: carryWound(kit, room, config, id, strip), lifted: room.lift(id) }] : [];
  });
  if (carried.length === 0) return null;
  return {
    ids: new Set(carried.map(({ id }) => id)),
    follow(strips) {
      for (const each of carried) {
        const next = strips.find(({ stripId }) => stripId === each.strip.stripId) ?? each.strip;
        each.lifted = each.wound.show(each.lifted, next, false);
        // Drawn anew it has its mark where it is; lifted, both go from where it was built.
        const to = each.lifted ? (poleOutline(config, next) ?? each.from) : each.from;
        const [dx, dz] = [to.x - each.from.x, to.y - each.from.y];
        each.lifted?.moveTo(each.lifted.pivot.x + dx, each.lifted.pivot.z + dz);
        room.shiftMark(dx, dz, each.id);
      }
    },
    putBack() {
      for (const each of carried) {
        each.lifted?.restore();
        each.lifted = null;
        each.wound.putBack();
        room.shiftMark(0, 0, each.id);
      }
    },
  };
}
