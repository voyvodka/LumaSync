import { useState } from "react";
import { useTranslation } from "react-i18next";

import { RowButton } from "@/shared/ui/SettingRow/SettingRow";
import { StateSwap } from "@/shared/ui/StateSwap/StateSwap";

import type { BrandWish } from "../model/brandCatalogue";
import { StepPage } from "./StepPage";

interface PermitLightProps {
  wish: Pick<BrandWish, "picture" | "says" | "why">;
  isBusy: boolean;
  onTry: () => void;
}

/** A light that is there and takes no orders until its maker's app says so. Nothing tells when that was done. */
export function PermitLight({ wish, isBusy, onTry }: PermitLightProps) {
  const { t } = useTranslation();
  const [hasTried, setHasTried] = useState(false);
  return (
    <StepPage
      picture={wish.picture}
      look={hasTried && !isBusy ? "over" : "waits"}
      says={t(hasTried && !isBusy ? "setup:wish.notYet" : wish.says)}
      why={wish.why && t(wish.why)}
    >
      <RowButton
        primary
        aria-disabled={isBusy || undefined}
        aria-busy={isBusy || undefined}
        onClick={() => {
          if (isBusy) return;
          setHasTried(true);
          onTry();
        }}
        data-testid="permit-try"
      >
        <StateSwap fit state={isBusy ? "busy" : hasTried ? "again" : "idle"} faces={{ idle: t("setup:light"), busy: t("setup:opening"), again: t("device:strip.action.retry") }} />
      </RowButton>
    </StepPage>
  );
}
