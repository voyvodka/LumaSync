import type { PieceNudge } from "../model/pieceNudge";
import type { RoomScene } from "./roomScene";
import type { LiftedPiece } from "./scene/lift";

interface Slid {
  /** Null for a lamp, whose light is built into the room: its mark goes ahead, and it follows as the room is built. */
  lifted: LiftedPiece | null;
  dx: number;
  dz: number;
}

/** The pieces slid in place while the room they were built in waits to be built again. */
export function createSlidPieces() {
  const slid = new Map<string, Slid>();
  const place = (room: RoomScene, id: string, { lifted, dx, dz }: Slid, shape?: PieceNudge["reshape"]) => {
    lifted?.moveTo(lifted.pivot.x + dx, lifted.pivot.z + dz);
    lifted?.reshape(shape?.scaleX ?? 1, shape?.scaleY ?? 1, shape?.aboutY ?? 0, shape?.raise ?? 0);
    room.shiftMark(dx, dz, id);
  };
  return {
    /** Puts each where the nudges have it, and back where it was built one they no longer name; false, and nothing
     *  moved, where none of them can be lifted. */
    slide(room: RoomScene, nudges: readonly PieceNudge[]): boolean {
      // Lifted once: a second lift would copy its emptied spans.
      const lifts = nudges.map(({ objectId }) => slid.get(objectId)?.lifted ?? room.lift(objectId, false));
      if (slid.size === 0 && lifts.every((lifted) => lifted === null)) return false;
      nudges.forEach(({ objectId, dx, dy, reshape }, i) => {
        const at = { lifted: lifts[i]!, dx, dz: dy };
        slid.set(objectId, at);
        place(room, objectId, at, reshape);
      });
      for (const [id, { lifted }] of slid) {
        if (nudges.some(({ objectId }) => objectId === id)) continue;
        const home = { lifted, dx: 0, dz: 0 };
        slid.set(id, home);
        place(room, id, home);
      }
      return true;
    },
    of: (id: string | null): Slid | undefined => (id === null ? undefined : slid.get(id)),
    any: () => slid.size > 0,
    /** Hands them over to the room about to be built. */
    take(): ReadonlyMap<string, Slid> {
      const taken = new Map(slid);
      slid.clear();
      return taken;
    },
  };
}
