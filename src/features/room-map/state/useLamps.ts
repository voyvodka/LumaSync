import { useCallback, useMemo } from "react";

import { inLamps, withSegments } from "../model/hueLamps";
import type { RoomMapPatch } from "./roomMapReducer";
import type { UseRoomMapStateReturn } from "./useRoomMapState";

type State = Pick<UseRoomMapStateReturn, "config" | "apply">;

/** The stored room as it is shown and edited, with one light for each Hue lamp and for each lamp of another brand. */
export function useLamps({ config: records, apply: applyToRecords }: State): State & { applyToRecords: State["apply"] } {
  const config = useMemo(() => inLamps(records), [records]);
  const apply = useCallback<State["apply"]>(
    (patch: RoomMapPatch, ...options) => {
      if (typeof patch === "function") applyToRecords((now, base) => withSegments(now, patch(inLamps(now), inLamps(base))), ...options);
      else applyToRecords(patch.hueChannels || patch.structures ? (now) => withSegments(now, patch) : patch, ...options);
    },
    [applyToRecords],
  );
  return { config, apply, applyToRecords };
}
