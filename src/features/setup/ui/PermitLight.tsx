import { useState } from "react";
import { useTranslation } from "react-i18next";

import { RowButton } from "@/shared/ui/SettingRow/SettingRow";
import { StateSwap } from "@/shared/ui/StateSwap/StateSwap";

import type { BrandWish } from "../model/brandCatalogue";
import { StepPage } from "./StepPage";

interface PermitLightProps {
  wish: Pick<BrandWish, "picture" | "says" | "why">;
  isBusy: boolean;
  /** Opens the page where it is allowed, for one on this computer. */
  onOpen?: () => Promise<void>;
  onTry: () => void;
}

/** A light that is there and takes no orders until its maker's app, or this computer, says so. */
export function PermitLight({ wish, isBusy, onOpen, onTry }: PermitLightProps) {
  const { t } = useTranslation();
  const [hasTried, setHasTried] = useState(false);
  const [isAsked, setIsAsked] = useState(false);
  return (
    <StepPage
      picture={wish.picture}
      look={hasTried && !isBusy ? "over" : "waits"}
      says={t(hasTried && !isBusy ? "setup:wish.notYet" : wish.says)}
      why={wish.why && t(wish.why)}
      // That the page was asked for is all that is known: a policy can keep it shut.
      or={isAsked ? t("setup:wish.findFirewall") : null}
    >
      {onOpen ? (
        <RowButton primary={!isAsked} onClick={() => void onOpen().then(() => setIsAsked(true))} data-testid="permit-open">
          {t("setup:wish.openSettings")}
        </RowButton>
      ) : null}
      <RowButton
        primary={!onOpen || isAsked}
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
