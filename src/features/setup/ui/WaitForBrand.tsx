import { useEffect, useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { useLateFlag } from "@/shared/lib/useHeldFlag";
import { RowButton } from "@/shared/ui/SettingRow/SettingRow";

import { wishOf, type BrandTile } from "../model/brandCatalogue";
import { SearchDots } from "./SearchDots";
import { StepPage } from "./StepPage";

const LATE_AFTER_MS = 60_000;
/** A second one of the brand may be on its heels, and then the user picks. */
const TAKEN_AFTER_MS = 1_500;

interface WaitForBrandProps {
  tile: BrandTile;
  /** The one light that came while the page looked on, which needs no press: `null` for none, or for several. */
  came: string | null;
  /** Several are there, so the page asks which, and not for one more. */
  isAsked: boolean;
  onCame: (key: string) => void;
  /** To its address, for a brand that has one. */
  onAddress?: () => void;
  /** What is there of this brand, each with its button. */
  children: ReactNode;
}

/** What a brand wants before it shows up. The search goes on, and what comes is lit by itself. */
export function WaitForBrand({ tile, came, isAsked, onCame, onAddress, children }: WaitForBrandProps) {
  const { t } = useTranslation();
  const wish = wishOf(tile);
  const isLate = useLateFlag(came === null, LATE_AFTER_MS);
  const take = useRef(onCame);
  take.current = onCame;
  useEffect(() => {
    if (came === null) return;
    const timer = setTimeout(() => take.current(came), TAKEN_AFTER_MS);
    return () => clearTimeout(timer);
  }, [came]);
  const isDone = came !== null;
  if (isAsked && !isDone) return children;
  return (
    <>
      {children}
      <StepPage
        picture={wish.picture}
        look={isDone ? "done" : isLate ? "over" : "waits"}
        says={t(isDone ? "setup:wish.came" : isLate ? "setup:wish.stillNot" : wish.says)}
        why={isDone ? null : isLate ? t(wish.late) : wish.why && t(wish.why)}
      >
        {isDone ? null : <SearchDots isMoving />}
        {isLate && onAddress ? (
          <RowButton onClick={onAddress} data-testid="wait-address">
            {t("setup:address.type")}
          </RowButton>
        ) : null}
      </StepPage>
    </>
  );
}
