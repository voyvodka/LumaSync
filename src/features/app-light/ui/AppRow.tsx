import type { ReactNode } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";

import { useOptionalLightingState } from "@/features/mode/state/lightingControl";
import type { LocalSink } from "@/features/device/localSink";
import { choiceFailureReason } from "@/features/shell/notices/choiceFailureMessage";
import { useScenes } from "@/features/scenes/state/scenesStore";
import { APP_LIGHT_NO_OUTPUT_ON, type AppLight, type RefusedAppLight } from "@/shared/contracts/appLight";
import { IconButton } from "@/shared/ui/IconButton/IconButton";
import { IconClose } from "@/shared/ui/icons";
import { Reveal } from "@/shared/ui/Reveal/Reveal";
import { RowNote, SettingRow } from "@/shared/ui/SettingRow/SettingRow";
import { StateWord } from "@/shared/ui/StateWord/StateWord";

import { findLight } from "../model/appRules";
import { useRowIsOn, useRowRefusal } from "../state/appLightsStore";
import styles from "./AppLights.module.css";
import { LightChoice } from "./LightChoice";

interface AppRowProps {
  /** Its id in what Rust says of the rows. */
  row: string;
  name: string;
  hint?: string;
  light: AppLight | null;
  /** May have no light; see `LightChoice`. */
  optional?: boolean;
  onPick: (light: AppLight | null) => void;
  /** Absent for the row that stays. */
  onRemove?: () => void;
}

/** In the words of a choice by hand, and in the row's own where a choice has none. */
function refusalReason(why: RefusedAppLight["why"], t: TFunction, transport: LocalSink["transport"] | null): string {
  if (why.status.details === APP_LIGHT_NO_OUTPUT_ON) return t("settings:apps.noOutputOn");
  return choiceFailureReason(why, t, transport) ?? t("settings:apps.notStarted");
}

/** One row: the app, how its light is, and which light it is. */
export function AppRow({ row, name, hint, light, optional = false, onPick, onRemove }: AppRowProps) {
  const { t } = useTranslation();
  const scenes = useScenes();
  const on = useRowIsOn(row);
  const refusal = useRowRefusal(row);
  const transport = useOptionalLightingState((state) => state?.localSink?.transport ?? null);

  const found = optional && light === null ? null : findLight(light, scenes);
  let word: ReactNode = null;
  if (found?.is === "gone") word = <StateWord tone="warn">{t("settings:apps.sceneGone")}</StateWord>;
  else if (found?.is === "newer") word = <StateWord tone="warn">{t("lights:state.needsUpdate")}</StateWord>;
  else if (on) word = <StateWord tone="live">{t("settings:apps.on")}</StateWord>;
  // The row says it in its own word where the light itself is what is wrong.
  const says = found !== null && (found.is === "mode" || found.is === "scene");
  const reason = refusal && says ? refusalReason(refusal.why, t, transport) : null;

  return (
    <div className={styles.app} data-testid={`app-${row}`}>
      <SettingRow
        label={name}
        hint={hint}
        value={word ?? undefined}
        control={
          <>
            {onRemove ? (
              <IconButton
                className={styles.remove}
                label={t("settings:apps.remove", { name })}
                icon={<IconClose />}
                onClick={onRemove}
                data-testid={`app-remove-${row}`}
              />
            ) : null}
            <LightChoice name={name} light={light} optional={optional} onPick={onPick} testId={`app-light-${row}`} />
          </>
        }
      >
        <Reveal open={reason !== null}>
          {reason !== null ? (
            <RowNote tone="error" testId={`app-refused-${row}`}>
              {reason}
            </RowNote>
          ) : null}
        </Reveal>
      </SettingRow>
    </div>
  );
}
