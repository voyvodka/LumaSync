import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";

import { lightViewOf, needsPlace } from "@/features/lights/model/lightState";
import { LightLook, LookQuestion } from "@/features/looks/ui/LookPicker";
import type { LightRow } from "@/shared/contracts/lights";
import { IconCheck } from "@/shared/ui/icons";
import { RowButton } from "@/shared/ui/SettingRow/SettingRow";

import styles from "./AddLight.module.css";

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
  return (
    <li className={styles.row} data-testid="lit-row" data-light={light.id}>
      <span className={styles.mark}>
        <LightLook light={light} name={name} />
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
        <LookQuestion light={light} name={name} />
      </span>
      {hasNoPlace && onShowPlace ? (
        <RowButton ref={placeRef} primary={isNext} onClick={onShowPlace} data-testid="lit-show-place">
          {t("device:light.place.show")} <span aria-hidden="true">›</span>
        </RowButton>
      ) : null}
    </li>
  );
}
