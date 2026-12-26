import { useState } from "react";
import { useTranslation } from "react-i18next";

import { isInTrouble, type Light } from "@/features/lights/model/lights";
import { StageRow } from "@/shared/ui/Stage/Stage";
import { RowButton } from "@/shared/ui/SettingRow/SettingRow";

import { useCanSetOnScreen, useIsOnScreen } from "../state/onScreenStore";

/** Under Ambilight, for someone with Hue: which part of the screen each lamp follows. */
export function LampsOnScreenRow({ hue, disabled }: { hue: Light; disabled: boolean }) {
  const { t } = useTranslation();
  const canSet = useCanSetOnScreen();
  const isOnScreen = useIsOnScreen();
  const [isOpening, setIsOpening] = useState(false);
  if (!canSet) return null;
  const first = isInTrouble(hue) ? t(hue.word) : hue.on ? null : t("hue:look.turnOnFirst");
  const open = async () => {
    setIsOpening(true);
    try {
      const { setFirstLampOnScreen } = await import("@/features/room-map/state/lampsOnScreen");
      await setFirstLampOnScreen(t);
    } finally {
      setIsOpening(false);
    }
  };
  return (
    <StageRow label={t("hue:look.perLamp")} value={first ?? undefined}>
      <RowButton disabled={disabled || first !== null || isOnScreen || isOpening} onClick={() => void open()} data-testid="ambilight-lamps-on-screen">
        {t("hue:look.set")}
      </RowButton>
    </StageRow>
  );
}
