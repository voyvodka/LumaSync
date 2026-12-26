import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import type { TranslationKey } from "@/features/i18n/catalogue";
import { forgetOneLight } from "@/features/lights/state/lightCommands";
import { FORGET_LIGHT_STATUS, type LightId } from "@/shared/contracts/lights";
import type { MenuItem } from "@/shared/ui/Menu/Menu";
import { Reveal } from "@/shared/ui/Reveal/Reveal";
import { RowNote } from "@/shared/ui/SettingRow/SettingRow";

/** Forget, behind a strip page's "…": asked first, and told under the row, as `failure`, when the light would not
 *  go. */
export function useStripForget(
  id: LightId,
  name: string,
  failure: TranslationKey = "device:strip.forgetFailed",
  question: "device:strip.forgetConfirm" | "device:light.forgetConfirm" = "device:strip.forgetConfirm",
): { item: MenuItem; note: ReactNode } {
  const { t } = useTranslation();
  const [failed, setFailed] = useState(false);
  const forget = async () => {
    setFailed(false);
    try {
      setFailed((await forgetOneLight(id, name)) === FORGET_LIGHT_STATUS.NOT_SAVED);
    } catch (error) {
      console.error("[LumaSync] forgetting the strip failed:", error);
      setFailed(true);
    }
  };
  return {
    item: {
      id: "forget",
      label: t("device:strip.action.forget"),
      danger: true,
      onSelect: () => void forget(),
      confirm: {
        text: t(question, { name }),
        confirmLabel: t("device:strip.action.forget"),
        cancelLabel: t("device:strip.firmware.cancel"),
        testId: "strip-forget-confirm",
        confirmTestId: "strip-forget-confirm-yes",
      },
    },
    note: (
      <Reveal open={failed}>
        {failed ? (
          <RowNote tone="error" testId="strip-forget-failed">
            {t(failure)}
          </RowNote>
        ) : null}
      </Reveal>
    ),
  };
}
