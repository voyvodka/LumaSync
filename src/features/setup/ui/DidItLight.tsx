import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { blinkOneLight } from "@/features/lights/state/lightCommands";
import type { LightId } from "@/shared/contracts/lights";
import { RowButton } from "@/shared/ui/SettingRow/SettingRow";

import type { StepPicture } from "../model/brandCatalogue";
import { SearchDots } from "./SearchDots";
import { StepPage } from "./StepPage";

/** A light that never answers is shown to the user, who is the only one to see it. Asked once. `onAnswer` comes back
 *  with a line when the answer could not be kept. */
export function DidItLight({ id, picture, onAnswer }: { id: LightId; picture: StepPicture; onAnswer: (lit: boolean) => Promise<string | null> }) {
  const { t } = useTranslation();
  const [isShowing, setIsShowing] = useState(true);
  const [isAnswering, setIsAnswering] = useState(false);
  const [says, setSays] = useState<string | null>(null);
  const answer = async (isLit: boolean) => {
    if (isAnswering) return;
    setIsAnswering(true);
    setSays(await onAnswer(isLit));
    setIsAnswering(false);
  };
  const yes = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    let isLeft = false;
    blinkOneLight(id)
      .catch((error: unknown) => console.error("[LumaSync] blinking the new light failed:", error))
      .finally(() => {
        if (!isLeft) setIsShowing(false);
      });
    return () => {
      isLeft = true;
    };
  }, [id]);
  useEffect(() => {
    if (!isShowing) yes.current?.focus();
  }, [isShowing]);
  return (
    <StepPage
      picture={picture}
      look="waits"
      says={t(isShowing ? "device:strip.action.flashing" : "setup:seen.question")}
      why={isShowing ? null : (says ?? t("setup:seen.why"))}
    >
      {isShowing ? (
        <SearchDots isMoving />
      ) : (
        <>
          <RowButton aria-disabled={isAnswering || undefined} onClick={() => void answer(false)} data-testid="seen-no">
            {t("setup:seen.no")}
          </RowButton>
          <RowButton ref={yes} primary aria-disabled={isAnswering || undefined} onClick={() => void answer(true)} data-testid="seen-yes">
            {t("setup:same.yes")}
          </RowButton>
        </>
      )}
    </StepPage>
  );
}
