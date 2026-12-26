import { useTranslation } from "react-i18next";

import { RowButton } from "@/shared/ui/SettingRow/SettingRow";
import { StageRow } from "@/shared/ui/Stage/Stage";

import { setOnScreen, useIsOnScreen } from "../state/onScreenStore";

/** Under Ambilight: the app's own pictures over the whole screen, for every light to follow. */
export function TestScenesRow({ canLight }: { canLight: boolean }) {
  const { t } = useTranslation();
  const isOnScreen = useIsOnScreen();
  return (
    <StageRow label={t("lights:testScenes.row")} value={canLight ? undefined : t("lights:testScenes.noLight")}>
      <RowButton disabled={!canLight || isOnScreen} onClick={() => void setOnScreen({ show: "scenes" })} data-testid="ambilight-test-scenes">
        {t("lights:testScenes.open")}
      </RowButton>
    </StageRow>
  );
}
