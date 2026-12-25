import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { useChooseCapturedDisplay, type CapturedDisplays } from "@/features/calibration/state/useCapturedDisplays";
import { DisplayMenu } from "@/shared/ui/DisplayMenu/DisplayMenu";
import styles from "./FollowedScreen.module.css";

/** With one display there is nothing to choose. */
export function hasScreenChoice(captured: CapturedDisplays | null): captured is CapturedDisplays {
  return captured !== null && captured.displays.length > 1;
}

/**
 * Which screen Ambilight follows, for every light: LED Setup holds the same choice, but only a strip
 * leads there.
 */
export function FollowedScreen({ captured, stats }: { captured: CapturedDisplays; stats?: ReactNode }) {
  const { t } = useTranslation();
  const choose = useChooseCapturedDisplay();
  return (
    <div className={styles.field} data-testid="followed-screen">
      <p className={styles.label}>
        {t("calibration:setup.displayLabel")}
        {stats}
      </p>
      <DisplayMenu
        look="box"
        displays={captured.displays}
        selectedId={captured.selected?.id}
        followsMain={captured.followsMain}
        missing={captured.missing}
        busy={false}
        onSelect={choose}
      />
    </div>
  );
}
