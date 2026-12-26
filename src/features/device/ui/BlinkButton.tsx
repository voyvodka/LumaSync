import { useState } from "react";
import { useTranslation } from "react-i18next";

import type { LightId } from "@/shared/contracts/lights";
import { RowButton } from "@/shared/ui/SettingRow/SettingRow";
import { StateSwap } from "@/shared/ui/StateSwap/StateSwap";

import { flashStrip, type FlashOutcome } from "../state/stripFlash";

interface BlinkButtonProps {
  light: LightId;
  /** One that could not reach the light; `null` clears it. */
  onProblem: (outcome: Exclude<FlashOutcome, "lit"> | null) => void;
}

/** Blinks a light to show which one it is. A strip's own button asks whether it lit; a light that answers need not. */
export function BlinkButton({ light, onProblem }: BlinkButtonProps) {
  const { t } = useTranslation();
  const [isBlinking, setIsBlinking] = useState(false);
  const blink = async () => {
    onProblem(null);
    setIsBlinking(true);
    const outcome = await flashStrip(light);
    setIsBlinking(false);
    if (outcome !== "lit") onProblem(outcome);
  };
  return (
    <RowButton disabled={isBlinking} aria-busy={isBlinking || undefined} onClick={() => void blink()} data-testid="light-blink">
      <StateSwap fit state={isBlinking ? "busy" : "idle"} faces={{ idle: t("device:strip.action.flash"), busy: t("device:strip.action.flashing") }} />
    </RowButton>
  );
}
