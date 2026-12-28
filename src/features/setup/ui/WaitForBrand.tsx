import { useEffect, useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { useLateFlag } from "@/shared/lib/useHeldFlag";
import { RowButton } from "@/shared/ui/SettingRow/SettingRow";

import { tileName, wishOf, type BrandTile } from "../model/brandCatalogue";
import styles from "./AddLight.module.css";
import { SearchDots } from "./SearchDots";
import { StepPage } from "./StepPage";

/** The first rounds of a search in the network. It goes on after that. */
const LATE_AFTER_MS = 12_000;
/** A second one of the brand may be on its heels, and then the user picks. */
const TAKEN_AFTER_MS = 1_500;

interface WaitForBrandProps {
  tile: BrandTile;
  /** The one light that came while the page looked on, which needs no press: `null` for none, or for several. */
  came: string | null;
  /** Several are there, so the page asks which, and not for one more. */
  isAsked: boolean;
  /** One is there and has its button. */
  hasRow: boolean;
  /** This computer was looked through. */
  hasLooked: boolean;
  onCame: (key: string) => void;
  /** To the brand that may have it. */
  onOther?: (tile: BrandTile) => void;
  /** To its address, for a brand that has one. */
  onAddress?: () => void;
  /** What is there of this brand, each with its button. */
  children: ReactNode;
}

/** What a brand wants before it shows up. The search goes on, and what comes is lit by itself. */
export function WaitForBrand({ tile, came, isAsked, hasRow, hasLooked, onCame, onOther, onAddress, children }: WaitForBrandProps) {
  const { t } = useTranslation();
  const wish = wishOf(tile);
  const hasWaited = useLateFlag(came === null, LATE_AFTER_MS);
  const isNone = wish.isLocal ? hasLooked : hasWaited;
  const take = useRef(onCame);
  take.current = onCame;
  useEffect(() => {
    if (came === null) return;
    const timer = setTimeout(() => take.current(came), TAKEN_AFTER_MS);
    return () => clearTimeout(timer);
  }, [came]);
  const isDone = came !== null;
  if (!isDone && (isAsked || (hasRow && isNone))) return children;
  const { through } = wish;
  const other = isNone && !isDone && through !== undefined && onOther !== undefined ? through : null;
  return (
    <>
      {children}
      <StepPage
        picture={wish.picture}
        look={isDone ? "done" : isNone ? "over" : "waits"}
        says={t(isDone ? "setup:wish.came" : isNone ? (wish.isLocal ? "setup:wish.none" : "setup:wish.stillNot") : wish.says)}
        why={isDone ? null : isNone && !wish.staysSaid ? t(wish.late) : wish.why && t(wish.why)}
        or={isDone || !isNone ? null : other !== null ? t("setup:wish.viaOpenrgb") : wish.staysSaid ? t(wish.late) : null}
      >
        {isDone || isNone ? null : (
          <span className={styles.searching}>
            {t("setup:searching")} <SearchDots isMoving />
          </span>
        )}
        {other !== null ? (
          <RowButton onClick={() => onOther?.(other)} data-testid="wait-other">
            {tileName(other, t)} <span aria-hidden="true">›</span>
          </RowButton>
        ) : null}
        {isNone && onAddress ? (
          <RowButton onClick={onAddress} data-testid="wait-address">
            {t("setup:address.type")}
          </RowButton>
        ) : null}
      </StepPage>
    </>
  );
}
