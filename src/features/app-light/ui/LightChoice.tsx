import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";

import { modeKind } from "@/features/mode/model/modeKinds";
import { isSceneAvailable, sceneName, sceneSwatch } from "@/features/scenes/model/sceneLibrary";
import { useScenes } from "@/features/scenes/state/scenesStore";
import type { AppLight } from "@/shared/contracts/appLight";
import { LIGHTING_MODE_KIND, type LightingModeKind } from "@/shared/contracts/mode";
import type { StoredScene } from "@/shared/contracts/scenes";
import { ValueList } from "@/shared/ui/ValueList/ValueList";

import { findLight } from "../model/appRules";
import styles from "./AppLights.module.css";

/** About eight of them; a longer list scrolls. */
const LIST_MAX_PX = 280;

interface Choice {
  key: string;
  /** `null` changes nothing: offered on the row for other full-screen apps. */
  light: AppLight | null;
  name: string;
  face?: ReactNode;
  /** It is a newer build's, and can be shown but not picked. */
  unavailable?: boolean;
}

const NO_CHANGE = "none";

function modeChoice(kind: LightingModeKind, t: TFunction): Choice {
  const { Icon, labelKey } = modeKind(kind);
  const off = kind === LIGHTING_MODE_KIND.OFF;
  return {
    key: `kind-${kind}`,
    light: { kind },
    name: off ? t("settings:apps.off") : t(labelKey),
    face: (
      <span className={styles.icon} aria-hidden>
        <Icon />
      </span>
    ),
  };
}

function sceneChoice(scene: StoredScene, t: TFunction): Choice {
  return {
    key: `scene-${scene.id}`,
    light: { sceneId: scene.id },
    name: sceneName(scene, t),
    face: <span className={styles.swatch} style={{ background: sceneSwatch(scene) }} aria-hidden />,
    unavailable: !isSceneAvailable(scene),
  };
}

/** Ambilight as it was last set, the user's scenes, and no light at all. */
function choicesOf(scenes: readonly StoredScene[], chosen: Choice | null, t: TFunction): Choice[] {
  const choices = [
    modeChoice(LIGHTING_MODE_KIND.AMBILIGHT, t),
    ...scenes.map((scene) => sceneChoice(scene, t)),
    modeChoice(LIGHTING_MODE_KIND.OFF, t),
  ];
  // Solid and Effect are kinds an entry may have, though only their scenes are offered.
  const listed = chosen === null || choices.some(({ key }) => key === chosen.key);
  return listed ? choices : [chosen, ...choices];
}

interface LightChoiceProps {
  /** The app's name, or the row's. */
  name: string;
  light: AppLight | null;
  /** The row can also have no light: such an app changes nothing. */
  optional?: boolean;
  onPick: (light: AppLight | null) => void;
  testId: string;
}

/** The light of one row and the list it is picked from. */
export function LightChoice({ name, light, optional = false, onPick, testId }: LightChoiceProps) {
  const { t } = useTranslation();
  const scenes = useScenes();
  const noChange: Choice = { key: NO_CHANGE, light: null, name: t("settings:apps.othersNone") };

  const found = findLight(light, scenes);
  let value: Choice | null = null;
  if (light === null && optional) value = noChange;
  else if (found.is === "mode") value = modeChoice(found.kind, t);
  else if (found.is !== "gone" && found.scene) value = sceneChoice(found.scene, t);

  const choices = choicesOf(scenes, value === noChange ? null : value, t);
  const label = t("settings:apps.light", { name });
  return (
    <ValueList
      label={label}
      valueLabel={t("settings:apps.lightIs", { name, light: value?.name ?? t("settings:apps.pick") })}
      value={value}
      items={optional ? [noChange, ...choices] : choices}
      itemKey={({ key }) => key}
      render={(choice) => (
        <span className={styles.choice} data-none={choice.key === NO_CHANGE || undefined}>
          {choice.face}
          <span className={styles.choiceName}>{choice.name}</span>
          {choice.unavailable ? <span className={styles.choiceNote}>{t("lights:scenes.unavailableShort")}</span> : null}
        </span>
      )}
      placeholder={<span className={styles.unset}>{t("settings:apps.pick")}</span>}
      isDisabled={({ unavailable }) => unavailable === true}
      maxHeight={LIST_MAX_PX}
      className={styles.light}
      onPick={(choice) => onPick(choice.light)}
      testId={testId}
    />
  );
}
