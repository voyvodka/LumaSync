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

/** Each light's look by its id; `null` for one that is none, and while its model is still looked up. `isAsked`: somebody
 *  shows such a light. */
export function useLooksOfLights(isAsked = true): (light: LightId) => HueFixture | null {
  const facts = useLightRows(factsById, sameRows);
  const known = useKnownLooks(isAsked && facts.length > 0);
  const looks = useMemo(() => new Map(facts.map(([id, about]) => [id, lookOf(about, known).look])), [facts, known]);
  return useCallback((light: LightId) => looks.get(light) ?? null, [looks]);
}
