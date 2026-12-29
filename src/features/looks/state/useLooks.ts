import { useCallback, useMemo } from "react";

import { sameRows, useLightRows } from "@/features/lights/state/lightsStore";
import type { FoundLight, LightId, LightRow } from "@/shared/contracts/lights";
import type { HueFixture } from "@/shared/contracts/roomMap";

import { factsOf, factsOfFound, type LookFacts, lookOf, type Resolved } from "../model/lookFacts";
import { useKnownLooks } from "./knownLooks";

export const useRowLook = (row: Pick<LightRow, "brand" | "deviceName" | "device">): Resolved => lookOf(factsOf(row), useKnownLooks(row.device !== null));
export const useFoundLook = (found: FoundLight): Resolved => lookOf(factsOfFound(found), useKnownLooks(found.partKind === null));

const NONE: readonly (readonly [LightId, LookFacts])[] = [];
const factsById = (rows: readonly LightRow[] | null) => rows?.map((row) => [row.id, factsOf(row)] as const) ?? NONE;

/** What each light is by its id; `null` for one that is none. `isAsked`: somebody shows such a light. */
export function useResolvedLooks(isAsked = true): (light: LightId) => Resolved | null {
  const facts = useLightRows(factsById, sameRows);
  const known = useKnownLooks(isAsked && facts.length > 0);
  const looks = useMemo(() => new Map(facts.map(([id, about]) => [id, lookOf(about, known)])), [facts, known]);
  return useCallback((light: LightId) => looks.get(light) ?? null, [looks]);
}

/** Its look alone; `null` as well while its model is looked up. */
export function useLooksOfLights(isAsked = true): (light: LightId) => HueFixture | null {
  const resolved = useResolvedLooks(isAsked);
  return useCallback((light: LightId) => resolved(light)?.look ?? null, [resolved]);
}
