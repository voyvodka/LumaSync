import { useCallback, useMemo } from "react";

import { sameRows, useLightRows } from "@/features/lights/state/lightsStore";
import type { LightRow } from "@/shared/contracts/lights";

import type { ListedLight } from "../model/lightList";
import { type LightParts, stripParts, zoneParts } from "../model/lightParts";

/** What the light has its colours on, end to end; null for one that has a single colour, or whose ends nobody has said. */
export function useLightParts(one: ListedLight | null): LightParts | null {
  const id = one?.group === "hue" ? null : (one?.lightId ?? null);
  const layoutOf = useCallback(
    (rows: readonly LightRow[] | null) => {
      const row = rows?.find((one) => one.id === id);
      return row?.layout ? { layout: row.layout, tape: row.tape } : null;
    },
    [id],
  );
  const strip = useLightRows(layoutOf, sameRows);
  const zones = one?.group === "hue" ? one.light.zones : 1;
  return useMemo(() => (id === null ? zoneParts(zones) : stripParts(strip?.layout, strip?.tape)), [id, strip, zones]);
}
