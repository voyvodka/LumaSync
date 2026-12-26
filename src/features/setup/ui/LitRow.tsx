import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";

import { lightViewOf, needsPlace } from "@/features/lights/model/lightState";
import { LIGHT_BRAND, type LightRow } from "@/shared/contracts/lights";
import { IconCheck } from "@/shared/ui/icons";
import { RowButton } from "@/shared/ui/SettingRow/SettingRow";

import { infoOf } from "../model/brandCatalogue";
import styles from "./AddLight.module.css";
import { BrandMark } from "./drawings";

interface LitRowProps {
  light: LightRow;
  name: string;
  /** The next thing to do: the last one that was added. */
  isNext: boolean;
  /** To the room, where its place is. */
  onShowPlace?: () => void;
}

/** A light that was just added: it stays in the list, lit in one colour, with the way to its place. */
export function LitRow({ light, name, isNext, onShowPlace }: LitRowProps) {
  const { t } = useTranslation();
  const placeRef = useRef<HTMLButtonElement | null>(null);
  // The row whose button was pressed went as this one came, and focus with it.
  useEffect(() => {
    if (document.activeElement === document.body) placeRef.current?.focus();
  }, []);
  const { word, tone } = lightViewOf({ ...light, device: null });
  const isWell = tone === "lit" || tone === "rest";
  const hasNoPlace = needsPlace(light);
  const brand = light.brand ?? LIGHT_BRAND.WLED;
  const part = infoOf(brand).parts ? (light.device?.partKind ?? "other") : null;
  return (
    <li className={styles.row} data-testid="lit-row" data-light={light.id}>
      <span className={styles.mark}>
        <BrandMark brand={brand} part={part} />
      </span>
      <span className={styles.text}>
        <span className={styles.name}>
          {name}
          {light.name === null && light.deviceName !== null && light.deviceName !== light.device?.called ? <span className={styles.own}>{light.deviceName}</span> : null}
        </span>
        <span className={styles.litPlace} data-tone={isWell ? undefined : "fault"}>
          {isWell ? <IconCheck /> : null}
          {t(isWell && hasNoPlace ? "setup:added.oneColour" : word)}
        </span>
      </span>
      {hasNoPlace && onShowPlace ? (
        <RowButton ref={placeRef} primary={isNext} onClick={onShowPlace} data-testid="lit-show-place">
          {t("device:light.place.show")} <span aria-hidden="true">›</span>
        </RowButton>
      ) : null}
    </li>
  );
}
