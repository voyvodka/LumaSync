import { useCallback } from "react";
import { useTranslation } from "react-i18next";

import { useLightAdding } from "@/features/device/state/useLightAdding";
import { useHueOnboarding } from "@/features/hue/useHueOnboarding";
import { isStripRow } from "@/features/lights/model/stripRows";
import { lightsStore } from "@/features/lights/state/lightsStore";
import { useNavigationActions } from "@/features/shell/navigationStore";
import type { LightId } from "@/shared/contracts/lights";
import { SECTION_IDS } from "@/shared/contracts/shell";
import { useUnfinishedWork } from "@/shared/lib/unfinishedWork";

import { AddLight } from "./AddLight";
import styles from "./AddLight.module.css";

export interface SetupPageProps {
  /** The page stays while a step is on, though there is a light by now. */
  onInHand: (inHand: boolean) => void;
}

/** Lights while there is none: the list, in the middle of the page. */
export function SetupPage({ onInHand }: SetupPageProps) {
  const { t } = useTranslation();
  const hue = useHueOnboarding();
  useUnfinishedWork(hue.isPairing);
  const { goToSection, openLedSetup } = useNavigationActions();
  const onDone = useCallback(
    (id: LightId) => {
      const light = lightsStore.store.get().snapshot?.lights.find((row) => row.id === id);
      if (light?.layout === null && isStripRow(light)) void openLedSetup(id);
    },
    [openLedSetup],
  );
  const adding = useLightAdding(onDone);
  return (
    <div className={styles.startPage} data-lights>
      <AddLight
        isActive
        isStart
        title={t("setup:title")}
        hue={hue}
        adding={adding}
        onOpenHue={() => void goToSection(SECTION_IDS.DEVICES, "hue")}
        // Lights takes the place of the list, there being a light.
        onDone={() => onInHand(false)}
        onShowPlace={() => void goToSection(SECTION_IDS.ROOM_MAP)}
        onOpenRoom={() => void goToSection(SECTION_IDS.ROOM_MAP)}
        onInHand={onInHand}
      />
    </div>
  );
}
