import type { PieceNudge } from "../model/pieceNudge";
import type { RoomScene } from "./roomScene";
import type { LiftedPiece } from "./scene/lift";

interface Slid {
  /** Null for a lamp, whose light is built into the room: its mark goes ahead, and it follows as the room is built. */
  lifted: LiftedPiece | null;
  dx: number;
  dz: number;
  /** As its nudge has it; what stands on one that is turned was lifted along. */
  turn?: number;
  reshape?: PieceNudge["reshape"];
}

/** The pieces slid in place while the room they were built in waits to be built again. */
export function createSlidPieces() {
  const slid = new Map<string, Slid>();
  const place = (room: RoomScene, id: string, at: Slid) => {
    const { lifted, dx, dz, turn = 0, reshape: shape } = at;
    lifted?.moveTo(lifted.pivot.x + dx, lifted.pivot.z + dz);
    lifted?.turnTo(turn);
    lifted?.reshape(shape?.scaleX ?? 1, shape?.scaleY ?? 1, shape?.aboutY ?? 0, shape?.raise ?? 0, shape?.scaleZ);
    room.shiftMark(dx, dz, id, at);
  };
  return {
    /** Puts each where the nudges have it, and back where it was built one they no longer name; false, and nothing
     *  moved, where none of them can be lifted. */
    slide(room: RoomScene, nudges: readonly PieceNudge[]): boolean {
      // Lifted once: a second lift would copy its emptied spans.
      const lifts = nudges.map(({ objectId, turn }) => {
        const was = slid.get(objectId);
        if (was?.lifted && (was.turn === undefined) === (turn === undefined)) return was.lifted;
        was?.lifted?.restore();
        return room.lift(objectId, turn !== undefined);
      });
      if (slid.size === 0 && lifts.every((lifted) => lifted === null)) return false;
      nudges.forEach(({ objectId, dx, dy, turn, reshape }, i) => {
        const at = { lifted: lifts[i]!, dx, dz: dy, turn, reshape };
        slid.set(objectId, at);
        place(room, objectId, at);
      });
      for (const [id, { lifted, turn }] of slid) {
        if (nudges.some(({ objectId }) => objectId === id)) continue;
        const home = { lifted, dx: 0, dz: 0, turn: turn && 0 };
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
