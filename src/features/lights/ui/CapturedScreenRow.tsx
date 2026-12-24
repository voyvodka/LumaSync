import { useTranslation } from "react-i18next";

import { useCapturedDisplays, useChooseCapturedDisplay } from "@/features/calibration/state/useCapturedDisplays";
import { DisplayMenu } from "@/shared/ui/DisplayMenu/DisplayMenu";
import { StageRow } from "@/shared/ui/Stage/Stage";
import styles from "./CapturedScreenRow.module.css";

/**
 * Which screen Ambilight follows, for every light: LED Setup holds the same choice, but only a strip
 * leads there. With one display there is nothing to choose, and no row.
 */
export function CapturedScreenRow() {
  const { t } = useTranslation();
  const captured = useCapturedDisplays();
  const choose = useChooseCapturedDisplay();
  if (captured === null || captured.displays.length < 2) return null;
  return (
    <StageRow className={styles.row} label={t("calibration:setup.displayLabel")}>
      <DisplayMenu
        look="box"
        displays={captured.displays}
        selectedId={captured.selected?.id}
        followsMain={captured.followsMain}
        missing={captured.missing}
        busy={false}
        onSelect={choose}
      />
    </StageRow>
  );
}
