import { useTranslation } from "react-i18next";

import type { TranslationKey } from "@/features/i18n/catalogue";
import { PAIR_LIGHT_STATUS, type LightId } from "@/shared/contracts/lights";
import { RowButton } from "@/shared/ui/SettingRow/SettingRow";

import { useLightPairing } from "../state/useLightPairing";
import { SearchDots } from "./SearchDots";
import { StepPage } from "./StepPage";

/** What to do about each end that is not a key. A minute without a press is over, and so is one the window ended. */
const WHY: Partial<Record<string, TranslationKey>> = {
  [PAIR_LIGHT_STATUS.REFUSED]: "setup:pair.refused",
  [PAIR_LIGHT_STATUS.NO_ANSWER]: "lights:why.noAnswer",
  [PAIR_LIGHT_STATUS.GONE]: "device:strip.add.gone",
  [PAIR_LIGHT_STATUS.SECRET_NOT_SAVED]: "device:strip.add.keyNotSaved",
};
const TIMED_OUT: readonly string[] = [PAIR_LIGHT_STATUS.BUTTON_NOT_SEEN, PAIR_LIGHT_STATUS.STOPPED];

interface PairLightProps {
  of: { foundId: string } | { id: LightId };
  onPaired: () => void;
}

/** The button on a light. The app sees the press by itself, for a minute. */
export function PairLight({ of, onPaired }: PairLightProps) {
  const { t } = useTranslation();
  const { isWaiting, code, isByApp, again } = useLightPairing(of, onPaired);
  if (isWaiting || code === PAIR_LIGHT_STATUS.PAIRED) {
    return (
      <StepPage picture="button" look={isWaiting ? "waits" : "done"} says={t(isWaiting ? "setup:pair.hold" : "setup:pair.done")} why={isWaiting ? t("setup:pair.seconds") : null}>
        {isWaiting ? <SearchDots isMoving /> : null}
      </StepPage>
    );
  }
  const isTimedOut = TIMED_OUT.includes(code ?? "");
  return (
    <StepPage
      picture="button"
      look="over"
      says={t(isTimedOut ? "hue:state.pairingTimedOut" : "hue:state.pairingFailed")}
      why={isByApp ? t("setup:pair.byApp") : isTimedOut ? null : t(WHY[code ?? ""] ?? "device:strip.add.failed")}
    >
      <RowButton primary onClick={again} data-testid="pair-again">
        {t("hue:pair.tryAgain")}
      </RowButton>
    </StepPage>
  );
}
