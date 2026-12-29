import { useCallback, useEffect, useMemo } from "react";

import { useResolvedLooks } from "@/features/looks/state/useLooks";
import type { LightId } from "@/shared/contracts/lights";

import { brandLampsOf, withLooks } from "../model/brandLamps";
import { inLamps, withSegments } from "../model/hueLamps";
import { settledLights } from "../model/settledLights";
import type { RoomMapPatch } from "./roomMapReducer";
import type { UseRoomMapStateReturn } from "./useRoomMapState";

type State = Pick<UseRoomMapStateReturn, "config" | "apply">;
type Stored = State & Pick<UseRoomMapStateReturn, "settle" | "loading">;

/** The stored room as it is shown and edited, with one light for each Hue lamp and for each lamp of another brand. */
export function useLamps({ config: records, apply: applyToRecords, settle, loading }: Stored): State & { applyToRecords: State["apply"] } {
  const resolved = useResolvedLooks(brandLampsOf(records).length > 0 || records.usbStrips.some(({ lightId }) => lightId !== undefined));
  const lookOf = useCallback((light: LightId) => resolved(light)?.look ?? null, [resolved]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: records are the trigger, since an undo brings back a room from before
  useEffect(() => {
    if (!loading) settle((room) => settledLights(room, resolved));
  }, [records, resolved, loading, settle]);
  const config = useMemo(() => inLamps(withLooks(records, lookOf)), [records, lookOf]);
  const apply = useCallback<State["apply"]>(
    (patch: RoomMapPatch, ...options) => {
      if (typeof patch === "function") applyToRecords((now, base) => withSegments(now, patch(inLamps(withLooks(now, lookOf)), inLamps(withLooks(base, lookOf)))), ...options);
      else applyToRecords(patch.hueChannels || patch.structures ? (now) => withSegments(now, patch) : patch, ...options);
    },
    [applyToRecords, lookOf],
  );
  return { config, apply, applyToRecords };
}
