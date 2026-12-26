import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import { lightName, lightsOf } from "@/features/lights/model/lights";
import { portOf } from "@/features/lights/model/stripRows";
import { sameRows, useLightRows } from "@/features/lights/state/lightsStore";
import type { LightRow } from "@/shared/contracts/lights";

import { type LightNames, lightNames } from "../model/lightNames";

/** Two saved on one port are the first of them, whose switch the drawing has (`useUsbStripStatus`). */
const onPorts = (rows: readonly LightRow[] | null) =>
  lightsOf(rows ?? []).flatMap(({ name, kind, called, ordinal }, at) => {
    const port = portOf(rows![at]!);
    return port ? [{ port, light: { name, kind, called, ordinal } }] : [];
  });

/** The names both faces say: the user's in the room, else a lamp's as the bridge has it and a strip's as Devices has
 *  it, else a number. */
export function useLightNames(lamps: ReadonlyMap<number, string>): LightNames {
  const { t } = useTranslation();
  const strips = useLightRows(onPorts, sameRows);
  return useMemo(() => lightNames(lamps, new Map([...strips].reverse().map(({ port, light }) => [port, lightName(light, t)])), t), [lamps, strips, t]);
}
