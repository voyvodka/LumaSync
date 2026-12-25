import { useCallback, useRef } from "react";

import type { RoomMapConfig } from "@/shared/contracts/roomMap";

import type { RoomMapPatch } from "./roomMapReducer";

/** One step of a key that turns, held or not. */
export interface TurnStep {
  /** The room as the key was pressed, and all it has been turned since. */
  from: RoomMapConfig;
  degrees: number;
  /** Its own for each press: two quick ones stay two undo steps. */
  press: number;
  /** What the map becomes, by `turn`: null, where the room has no place for it, leaves it as it is. */
  patch: (turn: (map: RoomMapConfig, degrees: number, base: RoomMapConfig) => Partial<RoomMapConfig> | null) => RoomMapPatch;
}

/**
 * A held key's turns, each measured from where it was pressed: stepped one from another, what a wall pushed aside on
 * the way stayed aside, and a whole turn ended somewhere else.
 */
export function useHeldTurn(): (now: RoomMapConfig, degrees: number, held: boolean) => TurnStep {
  const run = useRef<{ from: RoomMapConfig; degrees: number; press: number } | null>(null);
  return useCallback((now, degrees, held) => {
    const press = (run.current?.press ?? 0) + (held ? 0 : 1);
    // All the way round it is as it was, which ends the undo step, so the next one begins there.
    const goesOn = held && run.current !== null && run.current.degrees % 360 !== 0;
    const from = goesOn ? run.current!.from : now;
    const total = degrees + (goesOn ? run.current!.degrees : 0);
    run.current = { from, degrees: total, press };
    return {
      from,
      degrees: total,
      press,
      // Another writer in the middle of it ends the run too: from there it goes on step by step.
      patch: (turn) => (cfg, base) => (base !== from ? turn(cfg, degrees, base) : total % 360 === 0 ? base : turn(base, total, base)) ?? {},
    };
  }, []);
}
