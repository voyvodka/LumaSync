import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import { lightName, lightsOf } from "@/features/lights/model/lights";
import { savedStripsOf } from "@/features/lights/model/stripRows";
import { sameRows, useLightRows } from "@/features/lights/state/lightsStore";
import type { LightRow } from "@/shared/contracts/lights";

import { type LightNames, lightNames } from "../model/lightNames";

const drawable = (rows: readonly LightRow[] | null) => {
  const saved = new Map(savedStripsOf(rows ?? []).map(({ id, transport }) => [id, { id, transport }]));
  return lightsOf(rows ?? []).flatMap(({ id, name, kind, called, ordinal }) => {
    const strip = saved.get(id);
    return strip ? [{ ...strip, light: { name, kind, called, ordinal } }] : [];
  });
};

/** The names both faces say: the user's in the room, else a lamp's as the bridge has it and a strip's as Devices has
 *  it, else a number. */
export function useLightNames(lamps: ReadonlyMap<number, string>): LightNames {
  const { t } = useTranslation();
  const strips = useLightRows(drawable, sameRows);
  return useMemo(() => lightNames(lamps, strips.map(({ light, ...strip }) => ({ ...strip, name: lightName(light, t) })), t), [lamps, strips, t]);
}
