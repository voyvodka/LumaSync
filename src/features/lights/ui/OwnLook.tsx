import { useTranslation } from "react-i18next";

import { LightLook } from "@/features/looks/ui/LookPicker";
import type { LightRow } from "@/shared/contracts/lights";

import { type Light, lightName } from "../model/lights";
import { sameRows, useLightRows } from "../state/lightsStore";

/** The picture of a light in a list, with how it is on its corner. */
export function OwnLook({ light }: { light: Light }) {
  const { t } = useTranslation();
  const row = useLightRows((rows): LightRow | null => rows?.find(({ id }) => id === light.id) ?? null, sameRows);
  return row && <LightLook light={row} name={lightName(light, t)} tone={light.tone} />;
}
